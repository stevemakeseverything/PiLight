//! The USB cable to a TopWisdom controller: one bulk endpoint each way (`pilight_core::topwisdom`). Every transfer has
//! a timeout, so a laser that stops taking data can't hang PiLight.

use std::task::{Context, Poll, Waker};
use std::time::{Duration, Instant};

use nusb::transfer::{Queue, RequestBuffer};
use pilight_core::topwisdom::{answers, ask, wire, Answer, BED, EP_IN, EP_OUT};

use crate::bsl_link::{linux_usb_denied, short_hex, wait};

/// How long the laser has to take a few bytes.
const QUICK: Duration = Duration::from_secs(2);
/// How long a question may wait for its answer.
const ANSWER: Duration = Duration::from_secs(1);

pub trait Cable: Send {
    fn write(&mut self, b: &[u8], timeout: Duration) -> Result<(), String>;
    /// What came, waiting up to `wait` for it. Nothing that comes later is lost.
    fn read(&mut self, wait: Duration) -> Result<Option<Vec<u8>>, String>;
}

struct Usb {
    iface: nusb::Interface,
    /// one read is always waiting: cancelling it could lose what came just then
    reads: Queue<RequestBuffer>,
}

impl Cable for Usb {
    fn write(&mut self, b: &[u8], timeout: Duration) -> Result<(), String> {
        match wait(self.iface.bulk_out(EP_OUT, b.to_vec()), timeout) {
            None => Err("the laser didn't take the data (timed out)".into()),
            Some(c) => c.into_result().map(|_| ()).map_err(|e| format!("USB send failed: {e}")),
        }
    }
    fn read(&mut self, wait: Duration) -> Result<Option<Vec<u8>>, String> {
        let end = Instant::now() + wait;
        loop {
            if self.reads.pending() == 0 {
                self.reads.submit(RequestBuffer::new(512));
            }
            if let Poll::Ready(c) = self.reads.poll_next(&mut Context::from_waker(Waker::noop())) {
                self.reads.submit(RequestBuffer::new(512));
                c.status.map_err(|e| format!("USB read failed: {e}"))?;
                return Ok(Some(c.data));
            }
            if Instant::now() >= end {
                return Ok(None);
            }
            std::thread::sleep(Duration::from_millis(1));
        }
    }
}

pub struct Link {
    cable: Box<dyn Cable>,
    got: Vec<u8>,
    values: Vec<(u16, i64)>,
    /// moves the laser says it has made, not yet asked about (`moved`)
    done: usize,
    /// keep this out of the connection log (the head's position, asked every second)
    pub quiet: bool,
}

impl Link {
    /// Open the controller, and its work area in mm. Nothing moves.
    pub fn open() -> Result<(Link, (f64, f64)), String> {
        let info = nusb::list_devices()
            .map_err(|e| format!("Couldn't list USB devices: {e}"))?
            .find(|d| crate::usbscan::identify(d.vendor_id(), d.product_id(), d.product_string().unwrap_or("")).map(|c| c.0) == Some("topwisdom"))
            .ok_or("PiLight can't see a TopWisdom controller on USB. Is the laser switched on, and is its USB cable plugged in to this computer?")?;
        let dev = info.open().map_err(|e| cant_use(&e.to_string()))?;
        let iface = dev.detach_and_claim_interface(0).or_else(|_| dev.claim_interface(0)).map_err(|e| cant_use(&e.to_string()))?;
        // its USB numbers are a chip maker's, so look before writing to it
        let mut ends: Vec<u8> = iface.descriptors().flat_map(|d| d.endpoints().map(|e| e.address()).collect::<Vec<_>>()).collect();
        ends.retain(|e| [EP_OUT, EP_IN].contains(e));
        if ends.len() < 2 {
            return Err("The device on USB has a TopWisdom controller's numbers but isn't built like one, so PiLight left it alone.".into());
        }
        let reads = iface.bulk_in_queue(EP_IN);
        Link::on(Box::new(Usb { iface, reads }))
    }

    pub fn on(cable: Box<dyn Cable>) -> Result<(Link, (f64, f64)), String> {
        let mut l = Link { cable, got: Vec::new(), values: Vec::new(), done: 0, quiet: false };
        // left over from a program that was connected before
        while l.hear(Duration::from_millis(20))? {}
        let bed = l.get(&BED)?.ok_or("The laser is on USB but didn't answer. Close AutoLaser, LightBurn or any other program that uses it, then switch the laser off and on and try again.")?;
        Ok((l, (bed[0] as f64 / 1000.0, bed[1] as f64 / 1000.0)))
    }

    pub fn say(&mut self, plain: &[u8]) -> Result<(), String> {
        self.log("→", plain);
        self.cable.write(&wire(plain), QUICK)
    }

    /// Bytes that are ready for the wire (part of a job).
    pub fn send(&mut self, wired: &[u8], timeout: Duration) -> Result<(), String> {
        self.cable.write(wired, timeout)
    }

    fn log(&self, dir: &str, b: &[u8]) {
        if !self.quiet {
            crate::connlog::line(dir, &short_hex(b));
        }
    }

    /// Take in what the laser says, waiting up to `wait` for something.
    fn hear(&mut self, wait: Duration) -> Result<bool, String> {
        let Some(b) = self.cable.read(wait)? else { return Ok(false) };
        self.log("←", &b);
        self.got.extend(b);
        for a in answers(&mut self.got) {
            match a {
                Answer::Value(w, v) => self.values.push((w, v)),
                Answer::Moved => self.done += 1,
            }
        }
        Ok(true)
    }

    /// Ask for values; `None`: it didn't answer in time.
    pub fn get(&mut self, what: &[u16]) -> Result<Option<Vec<i64>>, String> {
        self.values.clear();
        self.say(&ask(what))?;
        let end = Instant::now() + ANSWER;
        loop {
            let found: Vec<i64> = what.iter().filter_map(|w| self.values.iter().find(|v| v.0 == *w).map(|v| v.1)).collect();
            if found.len() == what.len() {
                return Ok(Some(found));
            }
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(None);
            }
            self.hear(left)?;
        }
    }

    /// Forget moves that finished late.
    pub fn forget_moves(&mut self) {
        self.done = 0;
    }

    /// Whether a move has finished since this was last asked, waiting up to `wait` for it.
    pub fn moved(&mut self, wait: Duration) -> Result<bool, String> {
        if self.done == 0 {
            self.hear(wait)?;
        }
        let any = self.done > 0;
        self.done = self.done.saturating_sub(1);
        Ok(any)
    }
}

/// What a TopWisdom on USB says it is (Test link). Nothing moves.
pub fn identify() -> Result<String, String> {
    let (_, (w, h)) = Link::open()?;
    Ok(format!("A TopWisdom controller answered on USB (work area {w:.0} × {h:.0} mm)."))
}

fn cant_use(e: &str) -> String {
    if e.contains("not WinUSB") {
        let driver = e.split('"').nth(1).unwrap_or("another");
        return format!("This laser's controller uses the {driver} driver on this computer, and PiLight can only reach it through the WinUSB driver, so it can't connect here yet. Please tell us the driver's name with Help ▸ Report a Problem…. Until then, save the job as a file and take it to the laser on a USB stick.");
    }
    if cfg!(target_os = "linux") && e.to_lowercase().contains("permission denied") {
        return linux_usb_denied("Couldn't open", e);
    }
    format!("Couldn't open the laser's controller on USB: {e}. Close AutoLaser or LightBurn and try again.")
}
