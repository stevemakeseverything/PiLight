//! Find my Laser: look at every USB serial port, ask whatever answers what it
//! is (GRBL `$I`) and for its settings (`$$`). Read-only: nothing is moved or
//! fired, and settings are only read. A port on an FTDI chip may be a Ruida's,
//! which reads GRBL's questions as scrambled commands: it's asked as a Ruida first.

use std::io::Write;
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::serialports::PortInfo;

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub port: String,
    /// "grbl", "marlin", "smoothie" or "ruida"
    pub controller: &'static str,
    /// USB maker / product, when the port says
    pub desc: String,
    pub baud: u32,
    /// e.g. "Grbl 1.1h" or "[VER:1.1h.20190825:]"; what a Ruida says it is
    pub firmware: String,
    /// everything it said, for `$$` parsing in the UI
    pub lines: Vec<String>,
}

/// Speeds lasers commonly use, most common first.
/// USB speeds GRBL lasers use, most common first (921600: the Longer Nano; 57600 and 9600: older boards;
/// 1000000: the Monport Mega's older firmware, WeCreat Lumos)
pub const BAUDS: [u32; 9] = [115200, 57600, 230400, 250000, 921600, 460800, 500000, 9600, 1000000];

/// Speeds Marlin boards use, most common first.
const MARLIN_BAUDS: [u32; 5] = [115200, 250000, 500000, 230400, 57600];

/// How long to listen for an answer; a Marlin board restarts when the port opens, and takes longer to say so.
const LISTEN: Duration = Duration::from_millis(1800);
const LISTEN_MARLIN: Duration = Duration::from_millis(5000);

/// The speed a laser on this port answers at: `first` (the laser's setting), then the usual ones. `marlin`: it's set up
/// as a Marlin laser.
pub fn find_baud(port: &str, first: u32, marlin: bool) -> Option<(u32, Vec<String>)> {
    let (bauds, listen): (&[u32], _) = if marlin { (&MARLIN_BAUDS, LISTEN_MARLIN) } else { (&BAUDS, LISTEN) };
    std::iter::once(first).chain(bauds.iter().copied().filter(|&b| b != first)).find_map(|b| ask_for(port, b, listen).map(|l| (b, l)))
}

/// It's Marlin: its welcome says so, or it doesn't know GRBL's questions and says that in its own way.
pub fn is_marlin(lines: &[String]) -> bool {
    lines.iter().any(|l| l.starts_with("echo:Unknown command") || l.starts_with("echo:Marlin") || l.contains("FIRMWARE_NAME:Marlin") || l.starts_with("Marlin "))
}

/// It's Smoothieware (K40 upgrade boards): it says so when asked, and greets with its name when it's plugged in.
pub fn is_smoothie(lines: &[String]) -> bool {
    lines.iter().any(|l| l.contains("FIRMWARE_NAME:Smoothie") || l == "Smoothie")
}

/// What runs the laser, by what it said: a protocol family of PiLight's ("" for GRBL), and its name.
pub fn firmware(lines: &[String]) -> (&'static str, &'static str) {
    if is_smoothie(lines) {
        ("smoothie", "Smoothieware")
    } else if is_marlin(lines) {
        ("marlin", "Marlin")
    } else {
        ("", "GRBL")
    }
}

/// Talk to one port at one speed; Some(lines) if a laser controller answered.
pub fn ask(port: &str, baud: u32) -> Option<Vec<String>> {
    ask_for(port, baud, LISTEN)
}

fn ask_for(port: &str, baud: u32, listen: Duration) -> Option<Vec<String>> {
    let mut sp = serialport::new(port, baud).timeout(Duration::from_millis(20)).open().ok()?;
    // many boards reset when the port opens; give them a moment to boot
    std::thread::sleep(Duration::from_millis(600));
    let _ = sp.write_all(b"\r\n\r\n");
    std::thread::sleep(Duration::from_millis(80));
    let _ = sp.write_all(b"$I\n$$\n");
    let text = listen_to(sp.as_mut(), listen);
    // gibberish at the wrong speed: mostly non-text bytes
    let printable = text.iter().filter(|b| b.is_ascii_graphic() || b.is_ascii_whitespace()).count();
    if text.is_empty() || printable * 10 < text.len() * 9 {
        return None;
    }
    let mut lines = lines_of(&text);
    let laserish = lines.iter().any(|l| {
        let low = l.to_lowercase();
        low.starts_with("grbl") || low.starts_with("[ver:") || low.starts_with("$13") || low.starts_with("$30=") || low.contains("grblhal") || low.contains("fluidnc")
    });
    if laserish || is_marlin(&lines) {
        return Some(lines);
    }
    // it answers, but not as GRBL does: Smoothieware only says its name when asked this way
    let _ = sp.write_all(b"M115\n");
    lines.extend(lines_of(&listen_to(sp.as_mut(), LISTEN)));
    (is_smoothie(&lines) || is_marlin(&lines)).then_some(lines)
}

fn lines_of(text: &[u8]) -> Vec<String> {
    String::from_utf8_lossy(text).lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect()
}

/// What it says, until it's quiet again.
fn listen_to(sp: &mut dyn serialport::SerialPort, listen: Duration) -> Vec<u8> {
    let mut text = Vec::new();
    let start = Instant::now();
    let mut last = Instant::now();
    let mut buf = [0u8; 512];
    while start.elapsed() < listen {
        match sp.read(&mut buf) {
            Ok(n) if n > 0 => {
                text.extend_from_slice(&buf[..n]);
                last = Instant::now();
            }
            _ => {
                // a quiet spell after the settings list means it's done
                if !text.is_empty() && last.elapsed() > Duration::from_millis(350) {
                    break;
                }
            }
        }
    }
    text
}

/// FTDI's USB vendor id: the chip Ruida controllers have on their USB socket.
const FTDI: u16 = 0x0403;

/// `ruida`: what a Ruida on this port says it is, if one answers.
pub fn find(ruida: &dyn Fn(&str) -> Option<String>) -> Vec<Found> {
    find_on(crate::serialports::list(), ruida, &ask)
}

fn find_on(ports: Vec<PortInfo>, ruida: &dyn Fn(&str) -> Option<String>, ask: &dyn Fn(&str, u32) -> Option<Vec<String>>) -> Vec<Found> {
    let mut out = Vec::new();
    for PortInfo { name: port, desc, vid, .. } in ports {
        if vid == Some(FTDI) {
            if let Some(firmware) = ruida(&port) {
                out.push(Found { port, controller: "ruida", desc, baud: 115_200, firmware, lines: Vec::new() });
                continue;
            }
        }
        for baud in BAUDS {
            if let Some(lines) = ask(&port, baud) {
                let firmware = lines
                    .iter()
                    .find(|l| l.to_lowercase().starts_with("grbl") || l.starts_with("[VER:"))
                    .cloned();
                let family = if firmware.is_none() { self::firmware(&lines).0 } else { "" };
                let firmware = firmware.unwrap_or_else(|| match family { "marlin" => "Marlin firmware", "smoothie" => "Smoothieware", _ => "GRBL-compatible" }.into());
                out.push(Found { port: port.clone(), controller: if family.is_empty() { "grbl" } else { family }, desc: desc.clone(), baud, firmware, lines });
                break;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    fn port(name: &str, vid: u16) -> PortInfo {
        PortInfo { name: name.into(), desc: "USB serial".into(), vid: Some(vid), pid: None }
    }

    #[test]
    fn a_ruida_on_usb_is_found_and_never_asked_as_grbl() {
        let said = RefCell::new(Vec::new());
        let ruida = |p: &str| {
            said.borrow_mut().push(format!("ruida {p}"));
            (p == "ruida").then(|| "Ruida controller (card 6510)".to_string())
        };
        let grbl = |p: &str, b: u32| {
            said.borrow_mut().push(format!("grbl {p}"));
            (p != "ruida" && b == 115_200).then(|| vec!["Grbl 1.1h".to_string()])
        };
        let f = find_on(vec![port("ruida", FTDI), port("grbl-ftdi", FTDI), port("grbl-ch340", 0x1a86)], &ruida, &grbl);
        let got: Vec<_> = f.iter().map(|x| (x.port.as_str(), x.controller, x.firmware.as_str())).collect();
        assert_eq!(got, [("ruida", "ruida", "Ruida controller (card 6510)"), ("grbl-ftdi", "grbl", "Grbl 1.1h"), ("grbl-ch340", "grbl", "Grbl 1.1h")]);
        // the Ruida heard no GRBL, and a chip no Ruida has wasn't asked as one
        assert_eq!(*said.borrow(), ["ruida ruida", "ruida grbl-ftdi", "grbl grbl-ftdi", "grbl grbl-ch340"]);
    }

    #[test]
    fn a_marlin_laser_is_found_as_one() {
        // a 3D printer's board, or a Snapmaker, asked GRBL's questions
        let marlin = |_: &str, b: u32| (b == 250_000).then(|| vec!["echo:Unknown command: \"$I\"".to_string(), "ok".into()]);
        let f = find_on(vec![port("snap", 0x1a86)], &|_| None, &marlin);
        assert_eq!((f[0].controller, f[0].baud), ("marlin", 250_000));
        assert!(!is_marlin(&["Grbl 1.1h".into(), "ok".into()]));
        // a K40 with a Smoothieware board: it doesn't know $$, and says what it is when asked
        let smoothie = |_: &str, _: u32| Some(vec!["error:Invalid statement".to_string(), "FIRMWARE_NAME:Smoothieware, FIRMWARE_VERSION:edge".into(), "ok".into()]);
        let f = find_on(vec![port("k40", 0x1d50)], &|_| None, &smoothie);
        assert_eq!((f[0].controller, f[0].firmware.as_str()), ("smoothie", "Smoothieware"));
    }
}
