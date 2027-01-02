//! WeCreat's Lumos lasers over Wi-Fi, as WeCreat's own app talks to them (from recordings of it with a Lumos Fiber 50W,
//! 2026-12-24): commands over HTTP on port 8080, job and frame files over FTP. Nothing is encrypted.
//!
//! A job starts with the laser's own button. Not known: taking back a job that hasn't started, and jogging. Never guess
//! these: other numbers may do something else on the laser.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;

use md5::{Digest, Md5};
use serde_json::{json, Value};

const HTTP: u16 = pilight_core::plugin::WECREAT_PORT;
const FTP: u16 = 21;
/// what WeCreat's app logs in with; taken to be the same on each laser (seen on one)
const FTP_LOGIN: (&str, &str) = ("mbtc", "mbtc");
const WAIT: Duration = Duration::from_secs(8);

/// What `status` says.
pub const HELD: i64 = 0;
pub const RUNNING: i64 = 2;
pub const FINISHED: i64 = 3;
pub const IDLE: i64 = 4;
pub const FRAMING: i64 = 6;

#[derive(Clone, Debug)]
pub struct Wecreat {
    pub host: String,
    ports: (u16, u16),
}

#[derive(Clone, Debug, Default)]
pub struct Info {
    pub name: String,
    pub model: String,
    pub firmware: String,
}

/// The MD5 the laser checks a file by.
pub fn md5_hex(b: &[u8]) -> String {
    Md5::digest(b).iter().map(|x| format!("{x:02X}")).collect()
}

impl Wecreat {
    pub fn new(address: &str) -> Wecreat {
        let host = address.trim();
        // a port typed or kept from another connection: its own two are fixed
        let host = host.rsplit_once(':').filter(|(_, p)| p.chars().all(|c| c.is_ascii_digit())).map_or(host, |(h, _)| h);
        Wecreat { host: host.into(), ports: (HTTP, FTP) }
    }

    #[cfg(test)]
    pub fn at(ports: (u16, u16)) -> Wecreat {
        Wecreat { host: "127.0.0.1".into(), ports }
    }

    fn ask(&self, method: &str, path: &str, body: Option<Value>, quiet: bool) -> Result<Value, String> {
        let text = body.map(|b| b.to_string()).unwrap_or_default();
        let kind = (!text.is_empty()).then_some("application/json");
        let addr = format!("{}:{}", self.host, self.ports.0);
        let send = if quiet { xtool::http::request_quiet } else { xtool::http::request };
        let r = send(&addr, method, path, kind, text.as_bytes(), WAIT).map_err(|e| e.to_string())?;
        if r.status != 200 {
            return Err(format!("the laser answered HTTP {}", r.status));
        }
        let v: Value = serde_json::from_str(&r.body).map_err(|_| "the laser's answer wasn't understood".to_string())?;
        match v["code"].as_i64() {
            None | Some(0) => Ok(v),
            Some(c) => Err(format!("the laser refused (code {c})")),
        }
    }

    pub fn info(&self) -> Result<Info, String> {
        let v = self.ask("GET", "/device/info", None, false)?;
        let s = |k: &str| v[k].as_str().unwrap_or("").trim().to_string();
        let i = Info { name: s("name"), model: s("dev_type"), firmware: s("app_version") };
        if i.model.is_empty() { Err("it isn't a WeCreat laser".into()) } else { Ok(i) }
    }

    pub fn status(&self) -> Result<i64, String> {
        self.ask("POST", "/process/status", None, true)?["status"].as_i64().ok_or_else(|| "the laser didn't say its state".into())
    }

    /// The laser's own error number, 0 when all is well.
    pub fn error(&self) -> Result<i64, String> {
        Ok(self.ask("POST", "/error/get_error_status", None, false)?["status"].as_i64().unwrap_or(0))
    }

    pub fn pause(&self) -> Result<(), String> {
        self.ask("POST", "/process/control?action=0", None, false).map(drop)
    }

    /// Ends the job, running or paused (both recorded); the laser is idle after it.
    pub fn cancel(&self) -> Result<(), String> {
        self.ask("POST", "/process/control?action=2", None, false).map(drop)
    }

    pub fn carry_on(&self) -> Result<(), String> {
        self.ask("POST", "/process/control?action=3", None, false).map(drop)
    }

    /// Ends a frame. WeCreat's app sends it before every job and frame too; after a finished job it makes the laser idle.
    pub fn stop_frame(&self) -> Result<(), String> {
        self.ask("GET", "/lumos/dev/framing_preview_stop", None, false).map(drop)
    }

    /// The work light: off for a frame, so the red light shows.
    pub fn light(&self, on: bool) -> Result<(), String> {
        self.ask("POST", "/device/light/status", Some(json!({ "led": 0, "status": on as i32 })), false).map(drop)
    }

    /// The laser takes the uploaded job from here on.
    pub fn take_job(&self, md5: &str) -> Result<(), String> {
        self.ask("POST", "/process/fileupload_via_ftp", Some(json!({ "md5": md5, "filepath": "/mnt/SDCARD/data/printing/gcode.gc", "action_type": 1 })), false).map(drop)
    }

    pub fn start_frame(&self, md5: &str) -> Result<(), String> {
        self.ask("POST", "/lumos/dev/framing_preview_start", Some(json!({ "framing_file": "/mnt/SDCARD/data/framing/gcode.gc", "md5": md5 })), false).map(drop)
    }

    /// Put a file on the laser, in `folder` ("printing" or "framing"); its MD5. Nothing runs until the laser is told.
    pub fn upload(&self, folder: &str, file: &[u8], sent: &mut dyn FnMut(usize)) -> Result<String, String> {
        crate::connlog::line("→", &format!("FTP data/{folder}/gcode.gc ({} bytes)", file.len()));
        let r = self.store(folder, file, sent);
        crate::connlog::line("←", &format!("FTP {}", r.as_ref().map_or_else(|e| e.clone(), |_| "stored".into())));
        r.map(|_| md5_hex(file))
    }

    fn store(&self, folder: &str, file: &[u8], sent: &mut dyn FnMut(usize)) -> Result<(), String> {
        let mut f = Ftp::open(&self.host, self.ports.1)?;
        f.expect(220)?;
        if f.say(&format!("USER {}", FTP_LOGIN.0))? == 331 && f.say(&format!("PASS {}", FTP_LOGIN.1))? != 230 {
            return Err("the laser didn't let PiLight store the file".into());
        }
        f.ok("TYPE I")?;
        for dir in ["data", folder] {
            // refused when it's there already
            f.say(&format!("MKD {dir}"))?;
            f.ok(&format!("CWD {dir}"))?;
        }
        f.ok("EPSV")?;
        let port = f.last.split('|').rev().nth(1).and_then(|p| p.parse().ok()).ok_or("the laser named no port for the file")?;
        let mut data = dial(&self.host, port)?;
        f.ok("STOR gcode.gc")?;
        xtool::http::write_telling(&mut data, file, sent).map_err(|e| format!("sending the file broke off: {e}"))?;
        // closing it says the file is whole
        data.shutdown(std::net::Shutdown::Write).map_err(|e| e.to_string())?;
        f.expect(226)?;
        let _ = f.say("QUIT");
        Ok(())
    }
}

fn dial(host: &str, port: u16) -> Result<TcpStream, String> {
    let sa = (host, port).to_socket_addrs().map_err(|e| e.to_string())?.next().ok_or("bad address")?;
    let s = TcpStream::connect_timeout(&sa, WAIT).map_err(|e| format!("the laser didn't open port {port}: {e}"))?;
    s.set_read_timeout(Some(WAIT)).ok();
    s.set_write_timeout(Some(WAIT)).ok();
    Ok(s)
}

/// Just enough FTP to store one file.
struct Ftp {
    s: BufReader<TcpStream>,
    last: String,
}

impl Ftp {
    fn open(host: &str, port: u16) -> Result<Ftp, String> {
        Ok(Ftp { s: BufReader::new(dial(host, port)?), last: String::new() })
    }

    /// The next answer's number: "226 …", or "211-…" up to its "211 …".
    fn answer(&mut self) -> Result<u32, String> {
        let mut first: Option<String> = None;
        loop {
            let mut l = String::new();
            // a line is short: never read on without end
            let n = (&mut self.s).take(4096).read_line(&mut l).map_err(|e| format!("the laser stopped answering: {e}"))?;
            if n == 0 {
                return Err("the laser hung up".into());
            }
            let code = l.get(..3).filter(|c| c.bytes().all(|b| b.is_ascii_digit())).map(str::to_string);
            let more = l.as_bytes().get(3) == Some(&b'-');
            match (&first, code) {
                (None, Some(c)) if more => first = Some(c),
                (None, None) => return Err("the laser's answer wasn't understood".into()),
                (None, Some(c)) => return Ok(self.keep(&l, &c)),
                (Some(f), Some(c)) if *f == c && !more => return Ok(self.keep(&l, &c)),
                _ => {}
            }
        }
    }

    fn keep(&mut self, l: &str, code: &str) -> u32 {
        self.last = l.trim().into();
        code.parse().unwrap_or(0)
    }

    fn say(&mut self, l: &str) -> Result<u32, String> {
        self.s.get_mut().write_all(format!("{l}\r\n").as_bytes()).map_err(|e| e.to_string())?;
        self.answer()
    }

    fn ok(&mut self, l: &str) -> Result<(), String> {
        let c = self.say(l)?;
        if (100..400).contains(&c) { Ok(()) } else { Err(format!("the laser refused {}: {}", l.split(' ').next().unwrap_or(l), self.last)) }
    }

    fn expect(&mut self, code: u32) -> Result<(), String> {
        let c = self.answer()?;
        if c == code { Ok(()) } else { Err(format!("the laser said: {}", self.last)) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_files_md5_is_in_capitals() {
        assert_eq!(md5_hex(b""), "D41D8CD98F00B204E9800998ECF8427E");
        assert_eq!(md5_hex(b"abc"), "900150983CD24FB0D6963F7D28E17F72");
    }

    #[test]
    fn an_address_loses_its_port() {
        for a in [" 10.0.0.9 ", "10.0.0.9:23", "10.0.0.9:8080"] {
            assert_eq!(Wecreat::new(a).host, "10.0.0.9");
        }
    }

    #[test]
    fn stores_a_file_and_says_who_it_is() {
        let (ports, laser) = fake::start();
        let w = Wecreat::at(ports);
        let i = w.info().unwrap();
        assert_eq!((i.name.as_str(), i.model.as_str(), i.firmware.as_str()), ("Pretend Lumos", "PL2650", "1.0.2"));
        let big = vec![b'x'; 300_000];
        let mut said = vec![];
        assert_eq!(w.upload("framing", &big, &mut |n| said.push(n)).unwrap(), md5_hex(&big));
        assert_eq!((said[0], said.len(), said.last()), (65536, 5, Some(&300_000)));
        assert_eq!(laser.lock().unwrap().files["framing"], big);
        laser.lock().unwrap().locked = true;
        assert!(w.upload("framing", b"x", &mut |_| {}).unwrap_err().contains("didn't let PiLight"));
    }
}

/// A pretend Lumos for the tests: its HTTP and FTP on this computer. It checks a file's MD5 as the laser does.
#[cfg(test)]
pub mod fake {
    use super::*;
    use std::collections::HashMap;
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    #[derive(Default)]
    pub struct Laser {
        pub status: i64,
        pub error: i64,
        /// what it was asked, less the questions
        pub asked: Vec<String>,
        pub files: HashMap<String, Vec<u8>>,
        /// its FTP turns PiLight away
        pub locked: bool,
        /// it answers this request with a refusal
        pub refuse: Option<&'static str>,
        /// it says yes to a cancel and goes on
        pub deaf: bool,
        /// it's switched off
        pub gone: bool,
    }
    pub type Shared = Arc<Mutex<Laser>>;

    fn serve(laser: &Shared, f: impl Fn(TcpStream, &Shared) -> Option<()> + Send + Sync + 'static) -> u16 {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let (f, laser) = (Arc::new(f), laser.clone());
        std::thread::spawn(move || {
            for s in l.incoming().flatten() {
                let (f, laser) = (f.clone(), laser.clone());
                std::thread::spawn(move || f(s, &laser));
            }
        });
        port
    }

    fn line(s: &mut BufReader<TcpStream>) -> Option<String> {
        let mut l = String::new();
        (s.read_line(&mut l).ok()? > 0).then(|| l.trim_end().to_string())
    }

    fn http(s: TcpStream, laser: &Shared) -> Option<()> {
        if laser.lock().unwrap().gone {
            return None;
        }
        let mut s = BufReader::new(s);
        let ask = line(&mut s)?.trim_end_matches(" HTTP/1.1").to_string();
        let mut len = 0;
        loop {
            let l = line(&mut s)?;
            if l.is_empty() {
                break;
            }
            if let Some(n) = l.strip_prefix("Content-Length: ") {
                len = n.parse().ok()?;
            }
        }
        let mut body = vec![0; len];
        s.read_exact(&mut body).ok()?;
        let body: Value = serde_json::from_slice(&body).unwrap_or_default();
        let mut l = laser.lock().unwrap();
        let mut code = if l.refuse.is_some_and(|r| ask.contains(r)) { 7 } else { 0 };
        let path = ask.split(' ').nth(1)?.to_string();
        let mut a = json!({ "result": "ok" });
        let right = |folder: &str, l: &Laser| l.files.get(folder).is_some_and(|f| body["md5"] == md5_hex(f).as_str());
        match path.as_str() {
            "/device/info" => a = json!({ "app_version": "1.0.2", "dev_type": "PL2650", "name": "Pretend Lumos" }),
            "/process/status" => a["status"] = l.status.into(),
            "/error/get_error_status" => a["status"] = l.error.into(),
            _ => {
                l.asked.push(path.trim_start_matches('/').into());
                if code == 0 {
                    match path.as_str() {
                        "/process/control?action=0" => l.status = HELD,
                        "/process/control?action=2" if l.deaf => {}
                        "/process/control?action=2" => l.status = IDLE,
                        "/process/control?action=3" => l.status = RUNNING,
                        "/lumos/dev/framing_preview_stop" => l.status = IDLE,
                        "/lumos/dev/framing_preview_start" if right("framing", &l) => l.status = FRAMING,
                        "/process/fileupload_via_ftp" if right("printing", &l) => {}
                        "/device/light/status" => {}
                        _ => code = 9,
                    }
                }
            }
        }
        a["code"] = code.into();
        drop(l);
        let a = a.to_string();
        s.get_mut().write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{a}", a.len()).as_bytes()).ok()
    }

    fn ftp(s: TcpStream, laser: &Shared) -> Option<()> {
        let mut s = BufReader::new(s);
        let say = |s: &mut BufReader<TcpStream>, l: &str| s.get_mut().write_all(format!("{l}\r\n").as_bytes()).ok();
        say(&mut s, "220-Hello\r\n220 (vsFTPd 3.0.5)")?;
        let (mut dir, mut data) = (Vec::new(), None);
        loop {
            let l = line(&mut s)?;
            let (cmd, arg) = l.split_once(' ').unwrap_or((&l, ""));
            match cmd {
                "USER" => say(&mut s, "331 Please specify the password.")?,
                "PASS" => say(&mut s, if laser.lock().unwrap().locked { "530 Login incorrect." } else { "230 Login successful." })?,
                "TYPE" => say(&mut s, "200 Switching to Binary mode.")?,
                "MKD" => say(&mut s, "550 Create directory operation failed.")?,
                "CWD" => {
                    dir.push(arg.to_string());
                    say(&mut s, "250 Directory successfully changed.")?
                }
                "EPSV" => {
                    let d = TcpListener::bind("127.0.0.1:0").ok()?;
                    say(&mut s, &format!("229 Entering Extended Passive Mode (|||{}|)", d.local_addr().ok()?.port()))?;
                    data = Some(d);
                }
                "STOR" => {
                    say(&mut s, "150 Ok to send data.")?;
                    let mut b = Vec::new();
                    data.take()?.accept().ok()?.0.read_to_end(&mut b).ok()?;
                    assert_eq!((dir[0].as_str(), arg), ("data", "gcode.gc"));
                    laser.lock().unwrap().files.insert(dir[1].clone(), b);
                    say(&mut s, "226 Transfer complete.")?
                }
                "QUIT" => return say(&mut s, "221 Goodbye."),
                _ => say(&mut s, "500 Unknown command.")?,
            }
        }
    }

    pub fn start() -> ((u16, u16), Shared) {
        let laser: Shared = Arc::new(Mutex::new(Laser { status: IDLE, ..Default::default() }));
        ((serve(&laser, http), serve(&laser, ftp)), laser)
    }
}
