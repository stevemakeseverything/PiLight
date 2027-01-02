//! Ruida controllers over the network (UDP) or their USB cable. PROTOTYPE, 2026-12-14: written from public descriptions of the protocol
//! (sources in `pilight_core::ruida_job`) and tried only against a stand-in (`crates/core/examples/virtual-ruida`),
//! never a real Ruida here. Owners have jogged and run jobs over the network and USB (2026-12-17).
//!
//! PiLight sends packets to the laser's port 50200 and listens on this computer's 40200, where a Ruida always answers
//! (so one program at a time can talk to one, RDWorks or LightBurn included). Every packet is acknowledged with one
//! byte; questions (`DA 00`) then get a second packet with the value.
//!
//! Over USB the controller is an FTDI serial port (0403:6001). The same scrambled commands go down it with no checksum
//! and no acknowledgements (the port's hardware flow control holds PiLight back), and a question's answer comes back as
//! 9 bytes. The key can't be found there: a question scrambled with the wrong key can read as the start of a command
//! that acts, so PiLight uses the key chosen in Device Settings, else 88 (most controllers), as other Ruida programs do.
//!
//! How a job starts is the laser's `jobStart` option: "panel" (default) stores it on the controller and the user starts
//! it at the laser's panel; "run" sends it to run at once.
//!
//! Safe by design: head moves use only the laser-off kinds (`D9` options 00 and 02), nothing writes the controller's
//! settings (`DA 01`), and packets of a job are never sent twice unless the laser asks (a repeated packet would
//! repeat its relative moves).

use std::io::{Read, Write};
use std::net::{SocketAddr, ToSocketAddrs, UdpSocket};

use super::*;
use crate::connect::{Connect, Cx};
use pilight_core::ruida::{self, Reply};
use pilight_core::ruida_job::{num5, read5, split};

/// How long a packet may wait for its acknowledgement while a job is sent (the laser may be busy storing it).
const ACK_WAIT: Duration = Duration::from_secs(4);
/// The same for a question or an order.
const QUICK: Duration = Duration::from_millis(600);
/// Frames run at this speed, mm/s.
const FRAME_SPEED: f64 = 100.0;
/// The head is at a corner of the frame when this near it, µm.
const FRAME_NEAR: i64 = 100;
/// A frame's move is over, wherever it ended, once the head hasn't moved for this long.
const FRAME_REST: Duration = Duration::from_millis(1500);
/// One press of the Z buttons goes no further than this, mm.
const Z_JOG_MM: f64 = 10.0;
/// Focusing is done when nothing has moved this long, and never sooner than the other after it was asked for.
const FOCUS_REST: Duration = Duration::from_secs(2);
const FOCUS_LEAST: Duration = Duration::from_secs(3);
/// A Stop the laser didn't answer is followed up for this long: a controller can be silent for a few seconds while it
/// stops and takes the head back (a KT332N or alike over USB, PiLight#214).
const FOLLOW_STOP: Duration = Duration::from_secs(15);

pub struct RuidaConnect;
pub static RUIDA_CONNECT: RuidaConnect = RuidaConnect;

impl Connect for RuidaConnect {
    fn id(&self) -> &'static str {
        "ruida"
    }
    fn opens(&self, kind: &str, _m: &Machine) -> Result<bool, String> {
        match kind {
            "ruida" | "serial" => Ok(true),
            _ => Ok(false),
        }
    }
    fn open(&self, cx: &Cx, kind: &str, address: &str, machine: Machine) -> Result<(), String> {
        let (link, about) = if kind == "serial" { open_usb(address, ruida::key_of(&machine))? } else { open(address, ruida::UDP_TO_LASER, ruida::UDP_FROM_LASER, ruida::key_of(&machine))? };
        cx.start(move |app, rx| run_ruida(app, rx, link, about, machine));
        Ok(())
    }
}

/// What a Ruida at this address says it is (Test link, the Add Laser wizard). Nothing moves.
pub fn identify(address: &str, m: &Machine) -> Result<String, String> {
    let (_, a) = open(address, ruida::UDP_TO_LASER, ruida::UDP_FROM_LASER, ruida::key_of(m))?;
    Ok(a.name())
}

/// What a Ruida on this USB port says it is (Test link). Nothing moves.
pub fn identify_usb(port: &str, m: &Machine) -> Result<String, String> {
    let (_, a) = open_usb(port, ruida::key_of(m))?;
    Ok(a.name())
}

/// What a Ruida on this USB port says it is, if there is one (Find my Laser, which doesn't know what's on the port).
/// One question, with the usual key; nothing moves. No flow control here: the question is 4 bytes, and a board that
/// isn't a Ruida and never says it's ready would hold PiLight up for good.
pub fn on_usb(port: &str) -> Option<String> {
    let p = serialport::new(port, 115_200).flow_control(serialport::FlowControl::None).timeout(Duration::from_millis(50)).open().ok()?;
    usb_link(Box::new(p), port, None).ok().map(|(_, a)| a.name())
}

/// What the controller said on connecting.
struct About {
    /// the controller's card number (its high half names the model)
    card: i64,
    key: u8,
    /// its work area, mm
    bed: Option<(f64, f64)>,
}

impl About {
    fn name(&self) -> String {
        let bed = self.bed.map(|(w, h)| format!(", {w:.0} × {h:.0} mm")).unwrap_or_default();
        format!("Ruida controller (card {:04X}{bed})", (self.card >> 16) & 0xFFFF)
    }
}

/// Every Ruida among these addresses and what it says it is (Find my Laser): each is asked "are you there?", then
/// the ones that answer, what they are. Nothing moves. An error if another program holds the port Ruidas answer to:
/// then none can be found.
pub fn scan(hosts: &[std::net::Ipv4Addr]) -> std::io::Result<Vec<(String, String)>> {
    scan_on(hosts, ruida::UDP_TO_LASER, ruida::UDP_FROM_LASER)
}

fn scan_on(hosts: &[std::net::Ipv4Addr], to_port: u16, from_port: u16) -> std::io::Result<Vec<(String, String)>> {
    let mut seen: Vec<std::net::IpAddr> = Vec::new();
    {
        let sock = UdpSocket::bind(("0.0.0.0", from_port))?;
        let _ = sock.set_read_timeout(Some(Duration::from_millis(100)));
        let p = ruida::udp_packet(&[ruida::ENQ], ruida::MAGICS[0]);
        for h in hosts {
            let _ = sock.send_to(&p, (*h, to_port));
        }
        let end = Instant::now() + Duration::from_millis(1500);
        let mut b = [0u8; 64];
        while Instant::now() < end {
            if let Ok((1, from)) = sock.recv_from(&mut b) {
                if ruida::key_from_ack(b[0]).is_some() && !seen.contains(&from.ip()) {
                    seen.push(from.ip());
                }
            }
        }
    }
    Ok(seen
        .into_iter()
        .filter_map(|ip| open(&ip.to_string(), to_port, from_port, None).ok().map(|(_, a)| (ip.to_string(), a.name())))
        .collect())
}

// ------------------------------------------------------------------ the link

/// What a Ruida's USB cable looks like to PiLight: a port to write to and read from (a real serial port, or the
/// stand-in's in the tests).
trait UsbPort: Send {
    fn write_all(&mut self, b: &[u8]) -> std::io::Result<()>;
    /// What came, waiting up to `wait` for anything (0: nothing came).
    fn read(&mut self, buf: &mut [u8], wait: Duration) -> std::io::Result<usize>;
    /// Forget what came and hasn't been read.
    fn clear_input(&mut self);
}

impl UsbPort for Box<dyn serialport::SerialPort> {
    fn write_all(&mut self, b: &[u8]) -> std::io::Result<()> {
        // the laser may hold PiLight back while it's busy (storing a job): as long as a packet may wait on the network
        let _ = self.set_timeout(ACK_WAIT);
        Write::write_all(self, b)?;
        self.flush()
    }
    fn read(&mut self, buf: &mut [u8], wait: Duration) -> std::io::Result<usize> {
        let _ = self.set_timeout(wait.max(Duration::from_millis(1)));
        match Read::read(self, buf) {
            Err(e) if e.kind() == std::io::ErrorKind::TimedOut => Ok(0),
            r => r,
        }
    }
    fn clear_input(&mut self) {
        let _ = self.clear(serialport::ClearBuffer::Input);
    }
}

enum Wire {
    Udp { sock: UdpSocket, to: SocketAddr },
    Usb { port: Box<dyn UsbPort>, name: String },
}

struct Link_ {
    wire: Wire,
    key: u8,
    /// answers that came while waiting for an acknowledgement
    early: Vec<Vec<u8>>,
}

#[derive(Debug, PartialEq)]
enum Fail {
    /// nothing came back in time
    Silent,
    /// the laser refused the packet
    Refused,
    Net(String),
}

impl Fail {
    fn text(&self) -> String {
        match self {
            Fail::Silent => "the laser didn't answer".into(),
            Fail::Refused => "the laser refused it".into(),
            Fail::Net(e) => e.clone(),
        }
    }
}

fn open(address: &str, to_port: u16, from_port: u16, key: Option<u8>) -> Result<(Link_, About), String> {
    let host = address.trim().split(':').next().unwrap_or("");
    if host.is_empty() {
        return Err("Enter the laser's IP address first (it's on the laser's panel, in its network settings).".into());
    }
    let to = (host, to_port)
        .to_socket_addrs()
        .map_err(|e| format!("{host} isn't an address PiLight can reach: {e}"))?
        .find(|a| a.is_ipv4())
        .ok_or_else(|| format!("{host} has no IPv4 address."))?;
    let sock = UdpSocket::bind(("0.0.0.0", from_port))
        .map_err(|e| format!("Another program is already listening for a Ruida on this computer (UDP port {from_port}: {e}). Close RDWorks, LightBurn or the other laser's connection, then try again."))?;
    let mut l = Link_ { wire: Wire::Udp { sock, to }, key: key.unwrap_or(ruida::MAGICS[0]), early: Vec::new() };
    if key.is_none() {
        l.find_key().map_err(|e| format!("{e} ({host})"))?;
    }
    let card = l
        .get(ruida::MEM_CARD)
        .map_err(|e| format!("No Ruida answered at {host}: {}. Check the address on the laser's panel, and that the laser is on this network.", e.text()))?;
    let about = l.about(card);
    Ok((l, about))
}

/// No USB port chosen. On Windows the usual reason is the driver (#121, 2026-12-21): PiLight reaches a Ruida through a
/// COM port, which FTDI's serial (VCP) driver makes, but RDWorks installs FTDI's other driver, which makes none, so a
/// laptop that runs the laser from RDWorks can still show no port here.
fn no_usb_port() -> &'static str {
    if cfg!(windows) {
        "PiLight can't find the laser's USB port. Plug the laser in, switch it on, and choose its port (COM…). \
         If there's no COM port for it, Windows is using RDWorks' USB driver, which PiLight can't use yet. Either \
         install FTDI's free serial driver (VCP) from ftdichip.com and plug the laser in again, or connect PiLight to \
         the laser over its network cable instead."
    } else {
        "Choose the laser's USB port first (plug the laser in and switch it on)."
    }
}

/// A Ruida on its USB cable, at this serial port.
fn open_usb(port: &str, key: Option<u8>) -> Result<(Link_, About), String> {
    let name = port.trim();
    if name.is_empty() {
        return Err(no_usb_port().into());
    }
    // the controller's USB chip is a FIFO, so the speed is only nominal; flow control is what paces PiLight
    let p = serialport::new(name, 115_200)
        .flow_control(serialport::FlowControl::Hardware)
        .timeout(Duration::from_millis(50))
        .open()
        .map_err(|e| format!("Couldn't open {name}: {}", laserlink::serialports::why_not(name, e)))?;
    usb_link(Box::new(p), name, key)
}

fn usb_link(port: Box<dyn UsbPort>, name: &str, key: Option<u8>) -> Result<(Link_, About), String> {
    let mut l = Link_ { wire: Wire::Usb { port, name: name.into() }, key: key.unwrap_or(ruida::MAGICS[0]), early: Vec::new() };
    let card = l.get(ruida::MEM_CARD).map_err(|e| {
        let k = if key.is_some() { "the controller key chosen in Device Settings" } else { "key 88, which most controllers use" };
        format!("No Ruida answered on {name}: {}. Check that the laser is on and this is its port. PiLight asked with {k}: if the laser's controller uses another, choose it in Device Settings ▸ Machine & Work Area ▸ Controller key.", e.text())
    })?;
    let about = l.about(card);
    Ok((l, about))
}

impl Link_ {
    /// Where the laser is: its address, or its USB port.
    fn place(&self) -> String {
        match &self.wire {
            Wire::Udp { to, .. } => to.ip().to_string(),
            Wire::Usb { name, .. } => name.clone(),
        }
    }

    /// The rest of what it says about itself, after its card number.
    fn about(&mut self, card: i64) -> About {
        let bed = match (self.get(ruida::MEM_BED_X), self.get(ruida::MEM_BED_Y)) {
            (Ok(x), Ok(y)) if x > 0 && y > 0 => Some((x as f64 / 1000.0, y as f64 / 1000.0)),
            _ => None,
        };
        About { card, key: self.key, bed }
    }

    /// The next packet from the laser, within `wait`.
    fn hear(&mut self, wait: Duration) -> Result<Option<Vec<u8>>, Fail> {
        let end = Instant::now() + wait;
        let mut b = [0u8; 2048];
        let (sock, to) = match &mut self.wire {
            Wire::Udp { sock, to } => (sock, *to),
            // USB: whatever has come (it's a stream, not packets)
            Wire::Usb { port, .. } => loop {
                let left = end.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    return Ok(None);
                }
                match port.read(&mut b, left) {
                    Ok(0) => {}
                    Ok(n) => return Ok(Some(b[..n].to_vec())),
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
                    Err(e) => return Err(Fail::Net(format!("the laser's USB connection failed: {e}"))),
                }
            },
        };
        loop {
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(None);
            }
            sock.set_read_timeout(Some(left.max(Duration::from_millis(1)))).map_err(|e| Fail::Net(e.to_string()))?;
            match sock.recv_from(&mut b) {
                // only this laser (a second Ruida answers to the same port)
                Ok((n, from)) if n > 0 && from.ip() == to.ip() => return Ok(Some(b[..n].to_vec())),
                Ok(_) => {}
                // Windows reports a closed port at the other end as a reset: the laser may still be starting
                Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut | std::io::ErrorKind::ConnectionReset | std::io::ErrorKind::Interrupted) => {}
                Err(e) => return Err(Fail::Net(e.to_string())),
            }
        }
    }

    /// Forget anything that came late.
    fn hush(&mut self) {
        self.early.clear();
        match &mut self.wire {
            Wire::Udp { sock, .. } => {
                let mut b = [0u8; 2048];
                if sock.set_nonblocking(true).is_ok() {
                    while sock.recv_from(&mut b).is_ok() {}
                }
                let _ = sock.set_nonblocking(false);
            }
            Wire::Usb { port, .. } => port.clear_input(),
        }
    }

    /// Send a packet of commands and wait for its acknowledgement. Sent again only when the laser asks.
    fn send(&mut self, commands: &[u8], wait: Duration) -> Result<(), Fail> {
        let to = match &mut self.wire {
            Wire::Udp { to, .. } => *to,
            // USB: no checksum and no acknowledgement; the port's flow control holds PiLight back while the laser is busy
            Wire::Usb { port, .. } => {
                let b: Vec<u8> = commands.iter().map(|&c| ruida::scramble(c, self.key)).collect();
                return port.write_all(&b).map_err(|e| Fail::Net(format!("couldn't send to the laser over USB: {e}")));
            }
        };
        let p = ruida::udp_packet(commands, self.key);
        for _ in 0..4 {
            let Wire::Udp { sock, .. } = &self.wire else { unreachable!() };
            sock.send_to(&p, to).map_err(|e| Fail::Net(format!("couldn't send to the laser: {e}")))?;
            let end = Instant::now() + wait;
            loop {
                let Some(d) = self.hear(end.saturating_duration_since(Instant::now()))? else { return Err(Fail::Silent) };
                if d.len() > 1 {
                    self.early.push(d);
                    continue;
                }
                match ruida::reply(d[0], self.key) {
                    Some(Reply::Got) => return Ok(()),
                    Some(Reply::Again) => break,
                    Some(Reply::Error) => return Err(Fail::Refused),
                    _ => {}
                }
            }
        }
        Err(Fail::Refused)
    }

    /// Send an order (Stop, Pause, a move…) and make sure the laser heard it. On the network its acknowledgement says
    /// so; USB has none, so the laser is asked its status straight after: no answer, not heard.
    fn order(&mut self, commands: &[u8]) -> Result<(), Fail> {
        self.send(commands, QUICK)?;
        if matches!(self.wire, Wire::Usb { .. }) {
            self.get(ruida::MEM_STATUS)?;
        }
        Ok(())
    }

    /// Ask for a value.
    fn get(&mut self, mem: u16) -> Result<i64, Fail> {
        self.hush();
        let q = ruida::ask(mem);
        self.send(&q, QUICK)?;
        let end = Instant::now() + QUICK;
        let usb = matches!(self.wire, Wire::Usb { .. });
        let a = [q[0], 0x01, q[2], q[3]];
        // USB brings a stream: the answer's 9 bytes may come in pieces
        let mut got = Vec::new();
        loop {
            let d = match self.early.pop() {
                Some(d) => d,
                None => self.hear(end.saturating_duration_since(Instant::now()))?.ok_or(Fail::Silent)?,
            };
            if usb {
                got.extend(d);
                let un = ruida::unscramble_all(&got, self.key);
                if let Some(at) = un.windows(4).position(|w| w == a) {
                    if un.len() >= at + 9 {
                        return Ok(read5(&un[at + 4..]));
                    }
                }
                continue;
            }
            let un = ruida::unscramble_all(&d, self.key);
            // the answer alone, or after a checksum
            for at in [0, 2] {
                if un.len() >= at + 9 && un[at..at + 4] == a {
                    return Ok(read5(&un[at + 4..]));
                }
            }
        }
    }

    /// Ask for stored file `index`'s name (`E8 01 00 <index>` → `E8 01 00 <index> <ASCII>\0`).
    fn get_file_name(&mut self, index: u8) -> Result<String, Fail> {
        self.hush();
        let q = ruida::cmd_file_name(index);
        self.send(&q, QUICK)?;
        let end = Instant::now() + QUICK;
        let usb = matches!(self.wire, Wire::Usb { .. });
        let mut got = Vec::new();
        loop {
            let d = match self.early.pop() {
                Some(d) => d,
                None => self.hear(end.saturating_duration_since(Instant::now()))?.ok_or(Fail::Silent)?,
            };
            if usb {
                got.extend(d);
                let un = ruida::unscramble_all(&got, self.key);
                if let Some(at) = un.windows(4).position(|w| w == q) {
                    let rest = &un[at + 4..];
                    if let Some(nul) = rest.iter().position(|&b| b == 0) {
                        return Ok(String::from_utf8_lossy(&rest[..nul]).to_string());
                    }
                }
                continue;
            }
            let un = ruida::unscramble_all(&d, self.key);
            for at in [0, 2] {
                if un.len() >= at + 5 && un[at..at + 4] == q {
                    let rest = &un[at + 4..];
                    let end_idx = rest.iter().position(|&b| b == 0).unwrap_or(rest.len());
                    return Ok(String::from_utf8_lossy(&rest[..end_idx]).to_string());
                }
            }
        }
    }

    /// Which key this controller scrambles with: its acknowledgement of "are you there?" shows it.
    fn find_key(&mut self) -> Result<(), String> {
        let mut odd = None;
        for _ in 0..3 {
            self.hush();
            // only on the network: over USB the controller doesn't answer it (see the top of this file)
            let Wire::Udp { sock, to } = &self.wire else { return Ok(()) };
            sock.send_to(&ruida::udp_packet(&[ruida::ENQ], ruida::MAGICS[0]), *to).map_err(|e| format!("Couldn't send to the laser: {e}"))?;
            while let Some(d) = self.hear(Duration::from_secs(1)).map_err(|e| e.text())? {
                if d.len() != 1 {
                    continue;
                }
                match ruida::key_from_ack(d[0]) {
                    Some(k) => {
                        self.key = k;
                        return Ok(());
                    }
                    None => {
                        odd = Some(d[0]);
                        break;
                    }
                }
            }
        }
        Err(match odd {
            Some(b) => format!("Something answered ({b:02x}), but not the way PiLight knows a Ruida to. Please report it, with the controller's model"),
            None => "No Ruida answered. Check the address on the laser's panel, and that the laser is switched on and on this network".into(),
        })
    }
}

// ------------------------------------------------------------------ the session

enum Job {
    None,
    /// on the controller, waiting for Start on its panel
    Stored { name: String, est_s: f64 },
    /// sent to run at once; the laser hasn't said it's running yet
    Sent { since: Instant, est_s: f64 },
    Running { since: Instant, est_s: f64, quiet: u32 },
}

struct Frame {
    /// µm, the next corner first
    to: std::collections::VecDeque<(i64, i64)>,
    speed: f64,
    /// the move under way: where it ends, and when it was sent
    sent: Option<((i64, i64), Instant)>,
    /// the move under way is the two-axis one
    slanted: bool,
    /// this laser didn't take the two-axis move
    one_axis: bool,
    /// where the head was last, and since when
    at: ((i64, i64), Instant),
}

/// The controller's own auto focus moves the bed (or head) until its switch says stop.
struct Focusing {
    since: Instant,
    /// Z as last read, µm, and since when it's been there
    z: (i64, Instant),
}

pub(super) struct RuidaSession {
    link: Link_,
    job: Job,
    frame: Option<Frame>,
    paused: bool,
    busy: bool,
    moving: bool,
    /// µm
    pos: Option<(i64, i64)>,
    /// the laser's settings: which corner its positions count from, its work area
    m: Box<Machine>,
    heard: Instant,
    asked: Instant,
    /// homing: the controller may not answer until it's done
    homing: Option<Instant>,
    /// auto focus is under way
    focus: Option<Focusing>,
    /// a Stop wasn't answered (since when), and how many times running the laser has said it's idle after it
    unheard: Option<(Instant, u8)>,
}

fn run_ruida<R: Runtime>(app: AppHandle<R>, rx: Receiver<Cmd>, link: Link_, about: About, m: Machine) {
    let h = Host { app: &app, rx: &rx };
    h.console("info", format!("Connected to a {} at {} (key {:02X}).", about.name(), link.place(), about.key));
    h.console("info", "PiLight's Ruida support is new. Stay at the laser, and try a small job at low power first.".into());
    if let Some((w, d)) = about.bed.filter(|(w, d)| (w - m.bed_w).abs() > 1.0 || (d - m.bed_h).abs() > 1.0) {
        h.console("error", format!("The laser says its work area is {w:.0} × {d:.0} mm, but PiLight has {:.0} × {:.0} mm. Change it in Device Settings ▸ Machine & Work Area, or jobs will land in the wrong place.", m.bed_w, m.bed_h));
    }
    let now = Instant::now();
    let mut s = RuidaSession { link, job: Job::None, frame: None, paused: false, busy: false, moving: false, pos: None, m: Box::new(m), heard: now, asked: now - Duration::from_secs(1), homing: None, focus: None, unheard: None };
    super::run(&app, &rx, &mut s);
}

fn progress<R: Runtime>(h: &Host<R>, running: bool, est_s: f64, elapsed_s: f64, whole: bool) {
    let total = (est_s * 1000.0).max(1.0) as usize;
    // the laser doesn't say how far it is: by time, and not finished until it says so
    let acked = if whole { total } else { ((elapsed_s * 1000.0) as usize).min(total * 99 / 100) };
    super::emit(h.app, "laser-progress", Progress { running, by_time: true, estimate_s: est_s, sent: total, acked, total, elapsed_s, ..Default::default() });
}

impl RuidaSession {
    fn order<R: Runtime>(&mut self, h: &Host<R>, c: &[u8], what: &str) -> bool {
        self.link.hush();
        match self.link.order(c) {
            Ok(()) => {
                self.heard = Instant::now();
                true
            }
            Err(e) => {
                h.console("error", format!("{what}: {}.", e.text()));
                false
            }
        }
    }

    /// Why the laser can't take a job, frame or move now.
    fn not_ready(&self) -> Option<String> {
        if self.homing.is_some() {
            Some("The laser is homing. Wait until it's done.".into())
        } else if self.focus.is_some() {
            Some("The laser is focusing. Wait until it's done, or press Stop.".into())
        } else if self.frame.is_some() {
            Some("The laser is framing. Wait until it's done, or press Stop.".into())
        } else if self.busy || self.paused {
            Some("The laser is running a job. Stop it or wait for it to finish.".into())
        } else if self.moving {
            Some("The laser is moving. Wait a moment and try again.".into())
        } else {
            None
        }
    }

    fn status<R: Runtime>(&self, h: &Host<R>) {
        let state = match () {
            _ if self.paused => "Hold",
            _ if self.homing.is_some() => "Home",
            _ if self.focus.is_some() => "Run",
            _ if self.busy || self.frame.is_some() => "Run",
            _ if self.moving => "Jog",
            _ => "Idle",
        };
        let (x, y) = self.pos.map_or((0.0, 0.0), |(x, y)| (x as f64 / 1000.0, y as f64 / 1000.0));
        // the laser counts from the corner it homes to; the design from its top left
        let (dx, dy) = self.m.to_design(x, y);
        super::emit(h.app, "laser-status", Status { state: state.into(), x: dx, y: dy, mx: x, my: y, has_pos: self.pos.is_some(), ..Default::default() });
    }

    fn ask(&mut self) -> Result<(), Fail> {
        let st = self.link.get(ruida::MEM_STATUS)?;
        let x = self.link.get(ruida::MEM_X)?;
        let y = self.link.get(ruida::MEM_Y)?;
        self.busy = st & ruida::STATUS_JOB != 0;
        self.moving = st & ruida::STATUS_MOVING != 0;
        self.pos = Some((x, y));
        self.heard = Instant::now();
        Ok(())
    }

    /// What the laser's "running a job" means for the job PiLight sent.
    fn follow_job<R: Runtime>(&mut self, h: &Host<R>) {
        self.job = match std::mem::replace(&mut self.job, Job::None) {
            Job::Stored { est_s, .. } | Job::Sent { est_s, .. } if self.busy => {
                h.console("info", "The job is running.".into());
                progress(h, true, est_s, 0.0, false);
                Job::Running { since: Instant::now(), est_s, quiet: 0 }
            }
            Job::Sent { since, est_s } if since.elapsed() > Duration::from_secs(20) => {
                h.console("error", "The laser took the job but hasn't said it's running. Look at its panel: it may be showing a message.".into());
                progress(h, false, est_s, 0.0, false);
                Job::None
            }
            Job::Running { since, est_s, .. } if self.busy || self.paused => {
                progress(h, true, est_s, since.elapsed().as_secs_f64(), false);
                Job::Running { since, est_s, quiet: 0 }
            }
            // idle twice running, so one odd answer doesn't end it
            Job::Running { since, est_s, quiet } if quiet < 1 => Job::Running { since, est_s, quiet: quiet + 1 },
            Job::Running { since, est_s, .. } => {
                let t = since.elapsed().as_secs_f64();
                h.console("info", format!("The job ended after {t:.1} s."));
                progress(h, false, est_s, t, true);
                Job::None
            }
            j => j,
        };
    }

    /// Moves a frame on, one move at a time. Sides along X or Y go with the move the jog buttons use, from where the
    /// head is: the one seen working on real lasers. Diagonal moves (to the first corner, slanted outline sides, and
    /// returning to the start) try the two-axis move, and fall back to one axis at a time if the head doesn't end up
    /// where it should.
    fn follow_frame<R: Runtime>(&mut self, h: &Host<R>) {
        let (Some(f), Some(p)) = (&mut self.frame, self.pos) else { return };
        let near = |a: i64, b: i64| (a - b).abs() <= FRAME_NEAR;
        if f.at.0 != p {
            f.at = (p, Instant::now());
        }
        if let Some((to, sent)) = f.sent {
            if !(near(p.0, to.0) && near(p.1, to.1)) {
                // resting somewhere else: the move was ignored, or meant something else to this controller
                if sent.elapsed() < FRAME_REST || f.at.1.elapsed() < FRAME_REST {
                    return;
                }
                if !f.slanted {
                    let mm = |v: i64| v as f64 / 1000.0;
                    let text = format!("The laser didn't make the frame's move, so framing stopped: its head is at X {:.1}, Y {:.1} mm from its own zero, and should be at X {:.1}, Y {:.1}. Check its panel for a message, and that nothing is in the way.", mm(p.0), mm(p.1), mm(to.0), mm(to.1));
                    self.frame = None;
                    self.halt(h);
                    return h.alert(text);
                }
                f.one_axis = true;
                h.console("info", "This laser didn't take a slanted move: framing one axis at a time.".into());
            }
            f.sent = None;
        }
        while f.to.front().is_some_and(|c| near(p.0, c.0) && near(p.1, c.1)) {
            f.to.pop_front();
        }
        let Some(&(x, y)) = f.to.front() else {
            self.frame = None;
            return h.console("info", "Framing done.".into());
        };
        let mut c = vec![0xC9, 0x02];
        c.extend(num5((f.speed * 1000.0) as i64));
        f.slanted = !f.one_axis && !near(p.0, x) && !near(p.1, y);
        let to = if f.slanted {
            // 00: laser off, to a position on the work area
            c.extend([0xD9, 0x10, 0x00]);
            c.extend(num5(x));
            c.extend(num5(y));
            (x, y)
        } else {
            // 02: laser off, from where the head is
            let (axis, d, to) = if near(p.0, x) { (0x01, y - p.1, (p.0, y)) } else { (0x00, x - p.0, (x, p.1)) };
            c.extend([0xD9, axis, 0x02]);
            c.extend(num5(d));
            to
        };
        f.sent = Some((to, Instant::now()));
        if !self.order(h, &c, "Framing stopped") {
            self.frame = None;
            self.halt(h);
        }
    }

    /// Stop, sent until the laser takes it. Says so at once when it doesn't.
    fn halt<R: Runtime>(&mut self, h: &Host<R>) -> bool {
        for _ in 0..4 {
            self.link.hush();
            if self.link.order(&[0xD8, 0x01]).is_ok() {
                self.heard = Instant::now();
                return true;
            }
        }
        h.alert("The laser didn't answer Stop. Stop it at the laser now: its Stop button, or the emergency stop.".into());
        false
    }

    /// Send a job's commands, packet by packet. `Ok(false)`: Stop was pressed on the way. `quit`: Disconnect was.
    fn upload<R: Runtime>(&mut self, h: &Host<R>, commands: &[u8], runs: bool, quit: &mut bool, sent: &mut dyn FnMut(usize)) -> Result<bool, String> {
        // answers still under way would be taken for this job's acknowledgements
        self.link.get(ruida::MEM_STATUS).map_err(|e| e.text())?;
        self.link.hush();
        let mut heard = Heard::Nothing;
        let mut packet: Vec<u8> = Vec::with_capacity(ruida::MAX_PACKET);
        let mut gone = 0;
        let cmds = split(commands);
        for (i, c) in cmds.iter().enumerate() {
            packet.extend_from_slice(c);
            if cmds.get(i + 1).is_some_and(|n| packet.len() + n.len() <= ruida::MAX_PACKET) {
                continue;
            }
            self.link.send(&packet, ACK_WAIT).map_err(|e| e.text())?;
            self.heard = Instant::now();
            gone += packet.len();
            sent(gone);
            packet.clear();
            heard.listen(h, "The job is still on its way to the laser.");
            *quit = heard == Heard::Quit;
            // a job that runs as it arrives stops at once; one being stored is finished (it runs only from the
            // panel), so the controller isn't left in the middle of a file
            if heard != Heard::Nothing && runs {
                self.halt(h);
                return Ok(false);
            }
        }
        Ok(heard == Heard::Nothing)
    }
}

impl<R: Runtime> Session<R> for RuidaSession {
    fn place(&mut self, m: &Machine) {
        super::take_place(&mut self.m, m);
    }
    fn line(&mut self, h: &Host<R>, l: String) {
        let l = l.trim().to_uppercase();
        if l == "$H" {
            if let Some(why) = self.not_ready() {
                return h.console("error", why);
            }
            if self.order(h, &[0xD8, 0x2A], "Home") {
                h.console("info", "Homing…".into());
                self.homing = Some(Instant::now());
                self.status(h);
            }
            return;
        }
        let Some(j) = l.strip_prefix("$J=") else {
            return h.console("error", "A Ruida doesn't take G-code. The Move buttons, Home, Frame and Start work.".into());
        };
        if let Some(why) = self.not_ready() {
            return h.console("error", why);
        }
        let Some(pos) = self.pos else { return h.console("error", "The laser hasn't said where its head is yet.".into()) };
        let word = |k: char| j.split_whitespace().find_map(|w| w.strip_prefix(k).and_then(|v| v.parse::<f64>().ok())).filter(|v| v.is_finite());
        if !j.split_whitespace().any(|w| w == "G91") || word('A').is_some() {
            return h.console("error", "PiLight can only move a Ruida's head in X, Y and Z.".into());
        }
        let speed = (word('F').unwrap_or(3000.0) / 60.0).clamp(1.0, 500.0);
        let mut c = vec![0xC9, 0x02];
        c.extend(num5((speed * 1000.0) as i64));
        let mut any = false;
        // the Move pane's Z buttons: the same move on the third axis (named in the public lists)
        if let Some(d) = word('Z').map(|d| (d.clamp(-Z_JOG_MM, Z_JOG_MM) * 1000.0).round() as i64).filter(|d| *d != 0) {
            c.extend([0xD9, 0x02, 0x02]);
            c.extend(num5(d));
            any = true;
        }
        for (axis, d, at, len) in [(0x00, word('X'), pos.0, self.m.bed_w), (0x01, word('Y'), pos.1, self.m.bed_h)] {
            // no further than the edge of the work area (a head already past it may come back)
            let Some(d) = d.map(|d| (d * 1000.0).round() as i64) else { continue };
            let max = (len * 1000.0) as i64;
            let d = if d > 0 { d.min((max - at).max(0)) } else { d.max(-at.max(0)) };
            if d != 0 {
                // 02: laser off, from where the head is
                c.extend([0xD9, axis, 0x02]);
                c.extend(num5(d));
                any = true;
            }
        }
        if !any {
            return h.console("info", "The head is at the edge of the work area.".into());
        }
        if self.order(h, &c, "Move") {
            self.moving = true;
        }
    }

    fn realtime(&mut self, h: &Host<R>, b: u8) {
        match b {
            b'!' if self.busy => {
                if self.order(h, &[0xD8, 0x02], "Pause") {
                    self.paused = true;
                }
            }
            b'~' if self.paused => {
                if self.order(h, &[0xD8, 0x03], "Resume") {
                    self.paused = false;
                }
            }
            0x18 => Session::<R>::stop(self, h),
            _ => {}
        }
        self.status(h);
    }

    fn planned_frame(&mut self, h: &Host<R>, path: Vec<(f64, f64)>, m: Box<Machine>, _thickness: f64) {
        if let Some(why) = self.not_ready() {
            return h.alert(why);
        }
        let pts: Vec<(f64, f64)> = path.iter().map(|&(x, y)| m.to_machine(x, y)).collect();
        if pts.is_empty() || pts.iter().any(|&(x, y)| !(x > -0.01 && y > -0.01 && x < m.bed_w + 0.01 && y < m.bed_h + 0.01)) {
            return h.alert(format!("The frame runs off the work area, so the laser didn't move. {}.", m.how_to_move_in()));
        }
        // then back where the head started, or to the configured finish position (one past the edge is left out)
        let back = m.rest_at(pilight_core::model::Pt::new(0.0, 0.0))
            .filter(|&(x, y)| x > -0.01 && y > -0.01 && x < m.bed_w + 0.01 && y < m.bed_h + 0.01)
            .map(|(x, y)| ((x * 1000.0).round() as i64, (y * 1000.0).round() as i64))
            .or(self.pos);
        let to = pts.iter().map(|&(x, y)| ((x * 1000.0).round() as i64, (y * 1000.0).round() as i64)).chain(back).collect();
        self.frame = Some(Frame { to, speed: (if m.frame_speed > 0.0 { m.frame_speed } else { FRAME_SPEED }).min(m.max_rate / 60.0).max(1.0), sent: None, slanted: false, one_axis: false, at: ((i64::MIN, 0), Instant::now()) });
        self.m = m;
        h.console("info", "Framing (laser off)…".into());
        self.status(h);
    }

    fn planned_job(&mut self, h: &Host<R>, job: Box<pilight_core::plan::Job>, m: Box<Machine>, thickness: f64, _task: String) -> Next {
        self.upload_planned_job(h, job, m, thickness, None, false)
    }

    fn store_named(&mut self, h: &Host<R>, job: Box<pilight_core::plan::Job>, m: Box<Machine>, thickness: f64, name: String, overwrite: bool) -> Next {
        self.upload_planned_job(h, job, m, thickness, Some(name), overwrite)
    }

    fn list_files(&mut self, h: &Host<R>) {
        if let Some(why) = self.not_ready() {
            h.console("error", why.clone());
            return super::emit(h.app, "ruida-files", RuidaFilesMsg { files: None, error: Some(why) });
        }
        self.emit_files(h);
    }

    fn file_calc_time(&mut self, h: &Host<R>, index: u8) {
        if let Some(why) = self.not_ready() {
            h.console("error", why.clone());
            return super::emit(h.app, "ruida-files", RuidaFilesMsg { files: None, error: Some(why) });
        }
        let Some(time_addr) = ruida::mem_file_time(index) else {
            if index > ruida::MAX_FILE_TIME_INDEX {
                let msg = format!("Estimated run time is only available for files #1–#{}.", ruida::MAX_FILE_TIME_INDEX);
                h.console("info", msg);
                self.emit_files(h);
            }
            return;
        };
        self.link.hush();
        if let Err(e) = self.link.order(&ruida::cmd_file_calc_time(index)) {
            let msg = format!("Couldn't calculate time: {}.", e.text());
            h.console("error", msg.clone());
            return super::emit(h.app, "ruida-files", RuidaFilesMsg { files: None, error: Some(msg) });
        }
        self.heard = Instant::now();
        // Wait briefly for the controller to compute the estimate (measured ~360–500 ms on real hardware)
        let mut ms = 0i64;
        for wait_ms in [500u64, 1000] {
            std::thread::sleep(Duration::from_millis(wait_ms));
            if let Ok(v) = self.link.get(time_addr) {
                ms = v;
                if v > 0 {
                    break;
                }
            }
        }
        if ms > 0 {
            h.console("info", format!("Calculated run time for file #{index}: {:.3} s.", ms as f64 / 1000.0));
        }
        self.emit_files(h);
    }

    fn file_start(&mut self, h: &Host<R>, index: u8, expected: String) {
        if let Some(why) = self.not_ready() {
            return h.alert(why);
        }
        if index == 0 {
            return;
        }
        let name = match self.verify_file_name(index, &expected) {
            Ok(name) => name,
            Err(msg) => {
                h.alert(msg.clone());
                self.emit_files_with_error(h, msg);
                return;
            }
        };
        let est_s = ruida::mem_file_time(index)
            .and_then(|addr| self.link.get(addr).ok())
            .filter(|&v| v > 0)
            .map_or(0.0, |v| v as f64 / 1000.0);
        self.link.hush();
        if let Err(e) = self.link.order(&ruida::cmd_file_start(index)) {
            return h.alert(format!("Couldn't start {name}: {}.", e.text()));
        }
        self.heard = Instant::now();
        h.console("info", format!("Started stored file {name} (#{index})."));
        self.job = Job::Sent { since: Instant::now(), est_s };
        self.status(h);
    }

    fn file_delete(&mut self, h: &Host<R>, index: u8, expected: String) {
        if let Some(why) = self.not_ready() {
            h.console("error", why.clone());
            return super::emit(h.app, "ruida-files", RuidaFilesMsg { files: None, error: Some(why) });
        }
        if index == 0 {
            return;
        }
        let name = match self.verify_file_name(index, &expected) {
            Ok(name) => name,
            Err(msg) => {
                h.console("error", msg.clone());
                return self.emit_files_with_error(h, msg);
            }
        };
        self.link.hush();
        if let Err(e) = self.link.order(&ruida::cmd_file_delete(index)) {
            let msg = format!("Couldn't delete “{name}” (#{index}): {}.", e.text());
            h.console("error", msg.clone());
            return self.emit_files_with_error(h, msg);
        }
        self.heard = Instant::now();
        h.console("info", format!("Deleted stored file “{name}” (#{index})."));
        // Controller compacts indices after Delete; give it a moment then refresh
        std::thread::sleep(Duration::from_millis(350));
        self.emit_files(h);
    }

    fn file_delete_many(&mut self, h: &Host<R>, mut files: Vec<(u8, String)>) {
        if let Some(why) = self.not_ready() {
            h.console("error", why.clone());
            return super::emit(h.app, "ruida-files", RuidaFilesMsg { files: None, error: Some(why) });
        }
        // Delete from highest index down so earlier deletions never shift remaining indices
        files.retain(|(i, _)| *i > 0);
        files.sort_unstable_by(|a, b| b.0.cmp(&a.0));
        files.dedup_by_key(|(i, _)| *i);
        if files.is_empty() {
            return;
        }
        let mut deleted = 0usize;
        for (idx, expected) in files {
            let name = match self.verify_file_name(idx, &expected) {
                Ok(name) => name,
                Err(why) => {
                    let msg = if deleted > 0 { format!("Deleted {deleted} file(s), then stopped: {why}") } else { why };
                    h.console("error", msg.clone());
                    if deleted > 0 {
                        std::thread::sleep(Duration::from_millis(250));
                    }
                    return self.emit_files_with_error(h, msg);
                }
            };
            self.link.hush();
            if let Err(e) = self.link.order(&ruida::cmd_file_delete(idx)) {
                let why = format!("Couldn't delete “{name}” (#{idx}): {}.", e.text());
                let msg = if deleted > 0 { format!("Deleted {deleted} file(s), then stopped: {why}") } else { why };
                h.console("error", msg.clone());
                if deleted > 0 {
                    std::thread::sleep(Duration::from_millis(250));
                }
                return self.emit_files_with_error(h, msg);
            }
            self.heard = Instant::now();
            deleted += 1;
        }
        h.console("info", format!("Deleted {deleted} stored file(s)."));
        std::thread::sleep(Duration::from_millis(350));
        self.emit_files(h);
    }

    fn stop(&mut self, h: &Host<R>) {
        self.frame = None;
        if !self.halt(h) {
            self.unheard = Some((Instant::now(), 0));
            return;
        }
        self.stopped(h);
    }

    fn poll(&mut self, h: &Host<R>) -> Next {
        let every = Duration::from_millis(if self.frame.is_some() || self.moving { 60 } else { 250 });
        if self.asked.elapsed() < every {
            std::thread::sleep(Duration::from_millis(10));
            return Next::Go;
        }
        self.asked = Instant::now();
        match self.ask() {
            Ok(()) => {
                // homing is over once the head rests (the controller takes a moment to say it moves)
                if self.homing.is_some_and(|t| t.elapsed() > Duration::from_secs(1)) && !self.moving {
                    self.homing = None;
                    h.console("info", "Homed.".into());
                }
                self.follow_stop(h);
                self.follow_focus(h);
                self.follow_job(h);
                self.follow_frame(h);
                self.status(h);
            }
            Err(Fail::Net(e)) => {
                h.console("error", format!("Lost the laser: {e}"));
                return self.lost(h);
            }
            Err(_) => {
                let patience = if self.homing.is_some() || self.focus.is_some() { 90 } else { 10 };
                if self.heard.elapsed() > Duration::from_secs(patience) {
                    h.console("error", format!("The laser hasn't answered for {patience} s. Is it still on the network?"));
                    return self.lost(h);
                }
            }
        }
        Next::Go
    }

    /// Focus: the controller does it all (its bed goes up to the switch at the nozzle, then to its own focus height).
    fn measure(&mut self, h: &Host<R>, _x: f64, _y: f64, _bed_w: f64, _bed_h: f64, how: MeasureHow) {
        let why = if !matches!(how, MeasureHow::Own) { Some("This laser finds its focus itself: press Focus.".into()) } else { self.not_ready() };
        if let Some(why) = why {
            h.alert(why);
            return super::emit(h.app, "xtool-height", HeightMsg { height: None, ok: false });
        }
        if !self.order(h, &ruida::FOCUS, "Focus") {
            return super::emit(h.app, "xtool-height", HeightMsg { height: None, ok: false });
        }
        h.console("info", "Focusing… Press Stop if the bed or head comes too close.".into());
        let now = Instant::now();
        self.focus = Some(Focusing { since: now, z: (i64::MIN, now) });
        self.status(h);
    }

    fn close(&mut self, h: &Host<R>) {
        // a focus under way would go on with nobody to stop it
        if self.focus.take().is_some() {
            self.halt(h);
        }
        // a frame is moved corner by corner from here: don't leave the head on its way
        if self.frame.take().is_some() {
            self.halt(h);
        }
    }
}

impl RuidaSession {
    /// Re-read stored file `index`'s name right before acting on it so a panel change can't start or delete the wrong file.
    fn verify_file_name(&mut self, index: u8, expected: &str) -> Result<String, String> {
        let actual = self.link.get_file_name(index).map_err(|e| format!("Couldn't verify file #{index} (“{expected}”): {}.", e.text()))?;
        self.heard = Instant::now();
        if !actual.trim().eq_ignore_ascii_case(expected.trim()) {
            return Err(format!("File #{index} on the controller is now “{actual}”, not “{expected}”. The list has been refreshed."));
        }
        Ok(actual)
    }

    /// Read stored `(index, name)` pairs without querying run times (used for duplicate checks before storing).
    fn read_file_names(&mut self) -> Result<Vec<(u8, String)>, Fail> {
        let _ = self.link.get(ruida::MEM_CARD)?;
        let count = self.link.get(ruida::MEM_FILE_COUNT)?;
        let n = count.clamp(0, 111) as u8;
        let mut files = Vec::with_capacity(n as usize);
        for index in 1..=n {
            let name = self.link.get_file_name(index)?;
            files.push((index, name));
        }
        self.heard = Instant::now();
        Ok(files)
    }

    fn upload_planned_job<R: Runtime>(&mut self, h: &Host<R>, job: Box<pilight_core::plan::Job>, m: Box<Machine>, thickness: f64, store_name: Option<String>, overwrite: bool) -> Next {
        let ctx = pilight_core::plugin::JobCtx { thickness, ..Default::default() };
        let built = match self.not_ready() {
            Some(why) => Err(why),
            None => pilight_core::plugin::plugin_for(&m).job_file(&job, &m, &ctx),
        };
        let commands = match built {
            Ok(pilight_core::plugin::JobFile::Upload(b)) => b,
            r => {
                upload_event(h.app, "failed", 0);
                h.alert(r.err().unwrap_or_else(|| "PiLight couldn't build the job.".into()));
                return Next::Go;
            }
        };
        let est_s = pilight_core::gcode::estimate(&job, &m).time_s;
        let storing_only = store_name.is_some();
        let runs = !storing_only && m.option("jobStart") == "run";
        self.m = m;
        // Custom name (Send with a name), or a unique PLXXXXXX name (Start in panel mode, or Send with an empty field)
        let explicit = store_name.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(ruida::sanitize_file_name);
        let mut replace_before: Option<(String, Vec<(u8, String)>)> = None;
        let name = match explicit {
            Some(target) => {
                // Ruida stores a duplicate if a file with the same name already exists: check first
                let existing = match self.read_file_names() {
                    Ok(list) => list,
                    Err(e) => {
                        upload_event(h.app, "failed", 0);
                        h.alert(format!("Couldn't check existing files on the laser: {}.", e.text()));
                        return Next::Go;
                    }
                };
                let has_match = existing.iter().any(|(_, n)| n.trim().eq_ignore_ascii_case(&target));
                if has_match {
                    if !overwrite {
                        super::emit(h.app, "ruida-store", RuidaStoreMsg { state: "exists", name: target });
                        upload_event(h.app, "failed", 0);
                        return Next::Go;
                    }
                    // Keep the old copy intact until the replacement finishes uploading safely
                    replace_before = Some((target.clone(), existing));
                    h.console("info", format!("Uploading replacement for “{target}”…"));
                }
                target
            }
            None => {
                let mut secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
                if storing_only {
                    // Ensure auto-generated Send names never collide with an existing file even on rapid consecutive sends
                    if let Ok(existing) = self.read_file_names() {
                        while existing.iter().any(|(_, n)| n.trim().eq_ignore_ascii_case(&format!("PL{:06}", secs % 1_000_000))) {
                            secs += 1;
                        }
                    }
                }
                format!("PL{:06}", secs % 1_000_000)
            }
        };
        let file = if runs {
            commands
        } else {
            let mut f = ruida::cmd_file_store(&name);
            f.extend(commands);
            f
        };
        let parts = pilight_core::ruida_job::part_count(&file);
        if parts > pilight_core::ruida_job::SAFE_PARTS {
            h.console("info", format!("This job has {parts} different speed and power settings. Some Ruida controllers seem to take at most {}: if it ends at once without firing, run it in smaller pieces.", pilight_core::ruida_job::SAFE_PARTS));
        }
        h.console("info", format!("Sending the job ({:.1} KB)…", file.len() as f64 / 1024.0));
        let mut told = super::Sending::begin(h.app, file.len());
        let mut quit = false;
        let sent = self.upload(h, &file, runs, &mut quit, &mut |n| told.sent(n));
        if sent == Ok(true) && !runs {
            if let Some((target, before_files)) = replace_before {
                // Only remove the old copy now that the new file arrived intact
                std::thread::sleep(Duration::from_millis(350));
                match self.read_file_names() {
                    Ok(after_files) => match old_indices_after_store(&before_files, &after_files, &target) {
                        Some(old_indices) if !old_indices.is_empty() => {
                            let mut ok_all = true;
                            for idx in old_indices.into_iter().rev() {
                                if let Err(msg) = self.verify_file_name(idx, &target) {
                                    h.console("error", format!("Uploaded new “{target}”, but couldn't remove previous copy: {msg}"));
                                    ok_all = false;
                                    break;
                                }
                                self.link.hush();
                                if let Err(e) = self.link.order(&ruida::cmd_file_delete(idx)) {
                                    h.console("error", format!("Uploaded new “{target}”, but couldn't remove previous copy (#{idx}): {}.", e.text()));
                                    ok_all = false;
                                    break;
                                }
                                self.heard = Instant::now();
                            }
                            if ok_all {
                                h.console("info", format!("Replaced previous “{target}” on the laser."));
                                std::thread::sleep(Duration::from_millis(350));
                            }
                        }
                        Some(_) => {}
                        None => h.console("error", format!("Uploaded new “{target}”, but the file list changed unexpectedly; check Files to remove any old copy.")),
                    },
                    Err(e) => h.console("error", format!("Uploaded new “{target}”, but couldn't re-read files to remove the old copy: {}.", e.text())),
                }
            }
            super::emit(h.app, "ruida-store", RuidaStoreMsg { state: "stored", name: name.clone() });
        }
        upload_event(h.app, if sent == Ok(true) { "done" } else { "failed" }, 0);
        match sent {
            Ok(true) if runs => {
                h.console("info", "The laser has the job and starts it by itself.".into());
                self.job = Job::Sent { since: Instant::now(), est_s };
            }
            Ok(true) => {
                h.console("info", format!("The job is stored on the laser as {name} ✓ Choose it under File on the laser's panel and press Start there."));
                self.job = Job::Stored { name, est_s };
            }
            Ok(false) if runs => h.console("info", "Stopped.".into()),
            Ok(false) => h.console("info", format!("Stopped. The job was already on its way, so the laser has it as {name}; it won't run unless you start it at the panel.")),
            Err(e) => {
                h.alert(format!("The job didn't get through: {e}. Don't run it from the panel: delete it there and send it again."));
                if runs {
                    self.halt(h);
                }
            }
        }
        if quit { Next::Quit } else { Next::Go }
    }

    fn read_files(&mut self) -> Result<Vec<RuidaFile>, Fail> {
        let _ = self.link.get(ruida::MEM_CARD)?;
        let count = self.link.get(ruida::MEM_FILE_COUNT)?;
        let n = count.clamp(0, 111) as u8;
        let mut files = Vec::with_capacity(n as usize);
        for index in 1..=n {
            let name = self.link.get_file_name(index)?;
            let time_ms = ruida::mem_file_time(index)
                .and_then(|addr| self.link.get(addr).ok())
                .unwrap_or(0)
                .max(0) as u64;
            files.push(RuidaFile { index, name, time_ms });
        }
        self.heard = Instant::now();
        Ok(files)
    }

    fn emit_files<R: Runtime>(&mut self, h: &Host<R>) {
        let msg = match self.read_files() {
            Ok(files) => RuidaFilesMsg { files: Some(files), error: None },
            Err(e) => {
                let text = format!("Couldn't read the laser's files: {}.", e.text());
                h.console("error", text.clone());
                RuidaFilesMsg { files: None, error: Some(text) }
            }
        };
        super::emit(h.app, "ruida-files", msg);
    }

    fn emit_files_with_error<R: Runtime>(&mut self, h: &Host<R>, error: String) {
        let files = self.read_files().ok();
        super::emit(h.app, "ruida-files", RuidaFilesMsg { files, error: Some(error) });
    }

    /// Focusing is over once nothing moves: not the head, and not Z, which the "moving" bit may not cover.
    fn follow_focus<R: Runtime>(&mut self, h: &Host<R>) {
        if self.focus.is_none() {
            return;
        }
        let z = self.link.get(ruida::MEM_Z).ok();
        let Some(f) = &mut self.focus else { return };
        if self.moving || z.is_some_and(|z| z != f.z.0) {
            f.z = (z.unwrap_or(f.z.0), Instant::now());
        }
        if f.since.elapsed() > FOCUS_LEAST && f.z.1.elapsed() > FOCUS_REST {
            h.console("info", "The laser is at rest: focusing is done.".into());
            self.focused(h, true);
        }
    }

    /// Focusing ended: the page can let go of its Focus button.
    fn focused<R: Runtime>(&mut self, h: &Host<R>, ok: bool) {
        if self.focus.take().is_some() {
            super::emit(h.app, "xtool-height", HeightMsg { height: None, ok });
        }
    }

    /// The laser took Stop.
    fn stopped<R: Runtime>(&mut self, h: &Host<R>) {
        self.unheard = None;
        (self.paused, self.busy, self.homing) = (false, false, None);
        self.focused(h, false);
        match std::mem::replace(&mut self.job, Job::None) {
            Job::Running { since, est_s, .. } => progress(h, false, est_s, since.elapsed().as_secs_f64(), false),
            Job::Sent { est_s, .. } => progress(h, false, est_s, 0.0, false),
            // still there for the panel's Start
            Job::Stored { name, est_s } => {
                h.console("info", format!("{name} is still stored on the laser."));
                self.job = Job::Stored { name, est_s };
            }
            Job::None => {}
        }
        h.console("info", "Stopped.".into());
        self.status(h);
    }

    /// After a Stop the laser didn't answer: it's talking again. Idle twice running: it did stop, so the warning is taken
    /// back. Still at work: Stop goes out again.
    fn follow_stop<R: Runtime>(&mut self, h: &Host<R>) {
        let Some((since, idle)) = self.unheard else { return };
        if self.busy {
            self.unheard = (since.elapsed() < FOLLOW_STOP).then_some((since, 0));
            if self.unheard.is_some() {
                let _ = self.link.order(&[0xD8, 0x01]);
            }
        } else if idle < 1 {
            self.unheard = Some((since, idle + 1));
        } else {
            h.all_clear("The laser has stopped. It was only slow to answer.".into());
            self.stopped(h);
        }
    }

    fn lost<R: Runtime>(&mut self, h: &Host<R>) -> Next {
        self.frame = None;
        if let Job::Running { since, est_s, .. } = std::mem::replace(&mut self.job, Job::None) {
            progress(h, false, est_s, since.elapsed().as_secs_f64(), false);
            h.alert("PiLight lost the connection while a job was running. The laser carries on by itself: watch it, and stop it at the laser if you need to.".into());
        }
        Next::Quit
    }
}

/// Given the controller's `(index, name)` list immediately before and after storing a replacement
/// for `target`, return the 1-based indices in `after` of the previous copies to delete (excluding
/// the newly stored file). Returns `None` if the list changed unexpectedly so we never delete the wrong file.
fn old_indices_after_store(before: &[(u8, String)], after: &[(u8, String)], target: &str) -> Option<Vec<u8>> {
    let norm = |s: &str| s.trim().to_ascii_uppercase();
    let tgt = norm(target);
    let b: Vec<String> = before.iter().map(|(_, n)| norm(n)).collect();
    let a: Vec<String> = after.iter().map(|(_, n)| norm(n)).collect();
    let old_matches: Vec<u8> = before.iter().filter(|(_, n)| norm(n) == tgt).map(|(i, _)| *i).collect();
    if old_matches.is_empty() {
        return Some(Vec::new());
    }
    if a.len() == b.len() && a == b {
        return Some(Vec::new());
    }
    if a.len() != b.len() + 1 {
        return None;
    }
    // Appended at the end (standard Ruida behavior): old indices are unchanged
    if a[..b.len()] == b[..] && a.last().map(String::as_str) == Some(tgt.as_str()) {
        return Some(old_matches);
    }
    // Prepended at index 1: every old entry shifted by +1
    if a[1..] == b[..] && a.first().map(String::as_str) == Some(tgt.as_str()) {
        return Some(old_matches.into_iter().map(|i| i + 1).collect());
    }
    // Inserted at a middle position `p` (1-based `p + 1`)
    let p = b.iter().zip(a.iter()).take_while(|(x, y)| x == y).count();
    if p < a.len() && a[p] == tgt && a[p + 1..] == b[p..] {
        let new_idx = (p + 1) as u8;
        return Some(old_matches.into_iter().map(|i| if i >= new_idx { i + 1 } else { i }).collect());
    }
    None
}

#[cfg(test)]
#[path = "../../../crates/core/examples/virtual-ruida/sim.rs"]
mod sim;

#[cfg(test)]
mod tests;
