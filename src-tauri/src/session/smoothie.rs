//! Smoothieware boards (K40 upgrades), on USB or the network. Written from Smoothieware's own documentation
//! (smoothieware.org) and checked on a stand-in (`grbl_sim::smoothie`); not yet on a real laser (2026-12-25).
//!
//! What makes it different from GRBL:
//! - one line at a time, the next once it's answered: its documentation asks for that, and it drops what doesn't fit;
//! - the status question (`?`) and Stop (Ctrl-X) are taken the moment they arrive. After Stop it's locked, until `$X`;
//! - **Pause**: GRBL's `!` only works on some builds, and on the others spoils the line it lands in. PiLight stops sending
//!   instead, never having given it much more than a second of moves. The laser only fires during a cut, so it's off once
//!   the head stands still;
//! - after an error in a move it locks itself, and refuses the rest.

use super::*;
use super::grbl::parse_status;
use pilight_core::marlin::words;
use pilight_core::smoothie::{from_grbl, ready, Smoothie};

pub struct SmoothieConnect;
pub static SMOOTHIE_CONNECT: SmoothieConnect = SmoothieConnect;

impl crate::connect::Connect for SmoothieConnect {
    fn id(&self) -> &'static str {
        "smoothie"
    }
    fn opens(&self, kind: &str, _m: &Machine) -> Result<bool, String> {
        Ok(matches!(kind, "serial" | "tcp"))
    }
    fn open(&self, cx: &crate::connect::Cx, kind: &str, address: &str, machine: Machine) -> Result<(), String> {
        let link = crate::connect::open_link(kind, address, &machine)?;
        cx.start(move |app, rx| run_smoothie(app, link, machine, rx));
        Ok(())
    }
}

const POLL: Duration = Duration::from_millis(150);
/// Asked what it is this often until it answers…
const ASK_EVERY: Duration = Duration::from_secs(2);
/// …and this long before PiLight says it doesn't.
const NO_ANSWER: Duration = Duration::from_secs(12);
/// Standing still this long with a line of the job unanswered: the answer isn't coming.
const LOST: Duration = Duration::from_secs(10);
/// The same for the Console's lines: some commands never answer (`$I`).
const LOST_TYPED: Duration = Duration::from_secs(3);
/// Nothing at all from it for this long during a job, though it's asked how it is all the time.
const SILENT: Duration = Duration::from_secs(8);
/// The laser is never given more than this much of the job ahead of what it's doing: that part can't be paused.
const AHEAD: Duration = Duration::from_millis(1200);
/// After Stop: Ctrl-X, or the unlock, is sent again this often until the laser says it stopped, and this many times.
const STOP_AGAIN: Duration = Duration::from_millis(500);
const STOP_TRIES: u32 = 8;

pub fn run_smoothie<R: Runtime>(app: AppHandle<R>, link: Box<dyn Link>, machine: Machine, rx: Receiver<Cmd>) {
    crate::session::emit(&app, "laser-console", ConsoleMsg { dir: "info", text: format!("Connected via {} (Smoothieware)", link.describe()) });
    let now = Instant::now();
    let mut s = SmoothieSession {
        link, machine, is: Is::Unknown, asked: None, opened: now, told: false, manual: VecDeque::new(), job: Vec::new(), job_idx: 0, framing: false,
        prog: Progress::default(), job_started: now, last_prog: now, inflight: None, heard: now, paused: false, told_paused: false, power_set: false, linebuf: Vec::new(),
        status: None, idle_since: None, planned: [0.0; 3], feed: [0.0; 2], relative: false, ends: now, last_poll: now, stopping: None, why: None,
    };
    super::run(&app, &rx, &mut s);
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Is {
    Unknown,
    /// it said it's Smoothieware; its `ok` comes next
    Said,
    Ready,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum For {
    Job,
    /// the Console, a jog, homing
    User,
    /// PiLight's own: not shown
    Quiet,
}

struct SmoothieSession {
    link: Box<dyn Link>,
    machine: Machine,
    is: Is,
    asked: Option<Instant>,
    opened: Instant,
    told: bool,
    manual: VecDeque<(String, For)>,
    job: Vec<String>,
    job_idx: usize,
    framing: bool,
    prog: Progress,
    job_started: Instant,
    last_prog: Instant,
    /// the one line it hasn't answered
    inflight: Option<(String, For, Instant)>,
    /// when it last said anything
    heard: Instant,
    paused: bool,
    told_paused: bool,
    /// a power has been stated on this connection: before that, a cut without one goes at the board's own (0.8)
    power_set: bool,
    linebuf: Vec<u8>,
    status: Option<Status>,
    /// it has said it stands still since then
    idle_since: Option<Instant>,
    /// where the moves sent end, the speed of G0 and G1, and when they should be done
    planned: [f64; 3],
    feed: [f64; 2],
    relative: bool,
    ends: Instant,
    last_poll: Instant,
    /// Stop was pressed: when it (or the unlock) was last sent, how often, and whether the laser has said it's locked
    stopping: Option<(Instant, u32, bool)>,
    /// the last error it gave, for the message when it locks itself
    why: Option<String>,
}

impl SmoothieSession {
    fn locked(&self) -> bool {
        self.status.as_ref().is_some_and(|s| s.state == "Alarm")
    }

    fn begin<R: Runtime>(&mut self, h: &Host<R>, lines: Vec<String>, framing: bool) {
        let refuse = if self.is != Is::Ready {
            "The laser hasn't answered yet. Try again in a moment."
        } else if self.prog.running || self.stopping.is_some() {
            "The laser is still busy; stop it or wait for it to finish."
        } else if self.locked() {
            "The laser is locked. Press Unlock or Home first."
        } else {
            ""
        };
        if !refuse.is_empty() {
            h.console("error", refuse.into());
            // the app counts it as running until told otherwise
            if !self.prog.running {
                crate::session::emit(h.app, "laser-progress", Progress::default());
            }
            return;
        }
        // power on GRBL's scale would be full power here: only what's marked as written for this board goes as it is
        let lines = if ready(lines.iter().map(|l| l.as_str())) { lines } else { Smoothie::all(&self.machine, lines.iter().map(|l| l.as_str())) };
        self.job = lines.iter().map(|l| strip(l)).filter(|l| !l.is_empty()).collect();
        // its answer comes once the moves are done
        self.job.push("M400".into());
        self.job_idx = 0;
        self.framing = framing;
        (self.paused, self.told_paused) = (false, false);
        self.why = None;
        self.prog = Progress { running: true, total: self.job.len(), ..Default::default() };
        self.job_started = Instant::now();
        h.console("info", format!("{}: {} lines", if framing { "Framing" } else { "Job started" }, self.job.len()));
    }

    /// The job is over, one way or another.
    fn end<R: Runtime>(&mut self, h: &Host<R>) {
        self.job.clear();
        self.job_idx = 0;
        self.paused = false;
        if self.prog.running {
            self.prog.running = false;
            self.prog.elapsed_s = self.job_started.elapsed().as_secs_f64();
            crate::session::emit(h.app, "laser-progress", self.prog.clone());
        }
    }

    fn give_up<R: Runtime>(&mut self, h: &Host<R>, why: String) {
        <Self as Session<R>>::stop(self, h);
        h.alert(why);
    }

    /// It locked itself: everything it had is gone, and it refuses the rest.
    fn it_halted<R: Runtime>(&mut self, h: &Host<R>) {
        if self.stopping.is_some() {
            return;
        }
        let ran = self.prog.running;
        self.manual.clear();
        self.inflight = None;
        self.ends = Instant::now();
        self.end(h);
        if ran {
            let why = self.why.take().map(|w| format!(" It said: {w}")).unwrap_or_default();
            h.alert(format!("The laser locked itself, so the job stopped.{why} Look at the laser, then press Home, or Unlock if it has no home switches."));
        }
    }

    fn send<R: Runtime>(&mut self, h: &Host<R>, line: String, whose: For) -> Next {
        if let Err(e) = self.link.write_all(format!("{line}\n").as_bytes()) {
            h.console("error", format!("Connection lost: {e}"));
            return Next::Quit;
        }
        if whose == For::User {
            h.console("tx", line.clone());
        }
        self.follow(&line);
        self.idle_since = None;
        self.inflight = Some((line, whose, Instant::now()));
        Next::Go
    }

    /// Keep up with a line sent: where the head goes, and when it should be there.
    fn follow(&mut self, line: &str) {
        let w = words(line);
        let val = |l: char| w.iter().find(|x| x.0 == l).and_then(|x| x.1);
        match w.first().map(|(l, n)| (*l, n.unwrap_or(-1.0) as i32)) {
            Some(('G', 90)) => self.relative = false,
            Some(('G', 91)) => self.relative = true,
            Some(('G', g @ 0..=3)) => {
                self.power_set |= val('S').is_some();
                let from = self.planned;
                for (i, l) in ['X', 'Y', 'Z'].into_iter().enumerate() {
                    if let Some(v) = val(l) {
                        self.planned[i] = if self.relative { from[i] + v } else { v };
                    }
                }
                let k = usize::from(g > 0);
                self.feed[k] = val('F').unwrap_or(self.feed[k]);
                let d = (0..3).map(|i| (self.planned[i] - from[i]).powi(2)).sum::<f64>().sqrt();
                // never faster than the laser goes
                let v = self.feed[k].min(self.machine.max_rate).max(1.0) / 60.0;
                self.ends = self.ends.max(Instant::now()) + Duration::from_secs_f64((d / v).min(86400.0));
            }
            _ => {}
        }
    }

    fn answered<R: Runtime>(&mut self, h: &Host<R>) {
        let Some((_, whose, _)) = self.inflight.take() else { return };
        if whose == For::Job && self.prog.running {
            self.prog.acked += 1;
            if self.prog.acked >= self.prog.total {
                let (n, s) = (self.prog.errors, self.job_started.elapsed().as_secs_f64());
                h.console("info", format!("{} complete in {s:.1} s ({n} errors)", if self.framing { "Frame" } else { "Job" }));
                self.ends = Instant::now();
                self.end(h);
            }
        }
    }

    fn on_status<R: Runtime>(&mut self, h: &Host<R>, line: &str) {
        let Some(mut st) = parse_status(line, &self.machine) else { return };
        for p in line.trim_matches(|c| c == '<' || c == '>').split('|') {
            let first = |v: &str| v.split(',').next().and_then(|x| x.parse().ok()).unwrap_or(0.0);
            if let Some(v) = p.strip_prefix("F:") {
                st.feed = if st.state == "Idle" { 0.0 } else { first(v) };
            }
        }
        let idle = st.state == "Idle";
        let locked = st.state == "Alarm";
        self.idle_since = if idle { self.idle_since.or(Some(Instant::now())) } else { None };
        // nothing of PiLight's on its way: this is where the next move starts
        if idle && self.inflight.is_none() && !self.prog.running {
            self.planned = [st.mx, st.my, st.mz];
        }
        let was = self.status.as_ref().is_some_and(|s| s.state == "Alarm");
        // for the app: a paused job is held, and one waiting for its next line still runs
        if idle && self.prog.running {
            st.state = if self.paused { "Hold" } else { "Run" }.into();
            if self.paused && !self.told_paused && self.inflight.is_none() {
                self.told_paused = true;
                h.console("info", "Paused, with the laser off.".into());
            }
        }
        crate::session::emit(h.app, "laser-status", st.clone());
        self.status = Some(st);
        if let Some(s) = &mut self.stopping {
            s.2 |= locked;
            // unlocked again, or it never moved and has nothing to lock for
            if !locked && s.1 > 0 && (s.2 || idle) && s.0.elapsed() > Duration::from_millis(100) {
                self.stopping = None;
                self.inflight = None;
            }
        } else if locked && (!was || self.prog.running) {
            self.it_halted(h);
        }
    }

    /// One line from the laser.
    fn heard<R: Runtime>(&mut self, h: &Host<R>, line: String) -> Next {
        self.heard = Instant::now();
        // on the network it answers behind a prompt
        let line = line.trim_start_matches("> ").to_string();
        if line.starts_with('<') {
            self.on_status(h, &line);
            return Next::Go;
        }
        if self.is != Is::Ready {
            if let Some(name) = line.split("FIRMWARE_NAME:").nth(1) {
                if !name.trim_start().to_lowercase().starts_with("smoothie") {
                    let name = name.split([',', ' ']).next().unwrap_or("").to_string();
                    h.alert(format!("This laser runs {name}, not Smoothieware. Choose its own controller in Device Settings ▸ Machine, then connect again."));
                    return Next::Quit;
                }
                self.is = Is::Said;
                h.console("rx", line);
                return Next::Go;
            }
            if line.starts_with("Grbl ") || line.starts_with("[VER:") || line == "error:20" {
                h.alert("This laser runs GRBL, not Smoothieware. Choose GRBL as its controller in Device Settings ▸ Machine, then connect again.".into());
                return Next::Quit;
            }
            if line == "ok" {
                if self.is == Is::Said {
                    self.is = Is::Ready;
                    self.inflight = None;
                }
                return Next::Go;
            }
        }
        if line == "ok" || line.starts_with("ok ") {
            self.answered(h);
            return Next::Go;
        }
        // refused, because it's locked
        if line == "!!" || line.starts_with("error:Alarm lock") {
            if self.stopping.is_none() {
                let typed = self.inflight.as_ref().is_some_and(|i| i.1 == For::User);
                self.it_halted(h);
                if typed {
                    h.console("error", "The laser is locked. Press Unlock or Home first.".into());
                }
            }
            return Next::Go;
        }
        let low = line.to_lowercase();
        let halted = low.starts_with("alarm") || low.starts_with("halted") || low.contains("entering alarm/halt");
        if self.stopping.is_some() && (halted || line.starts_with("[Caution: Unlocked")) {
            return Next::Go;
        }
        if halted {
            if low.starts_with("alarm") {
                self.why = Some(line.clone());
            }
            h.console("error", line);
            self.it_halted(h);
            return Next::Go;
        }
        if low.starts_with("error") {
            h.console("error", line.clone());
            self.why = Some(line.clone());
            // "Soft Endstop X was exceeded - entire move ignored": the rest would be engraved from the wrong place
            if low.contains("move ignored") && self.prog.running {
                self.give_up(h, format!("The laser left out a move that goes past its limits, so PiLight stopped the job. It said: {line}"));
                return Next::Go;
            }
            if self.prog.running {
                self.prog.errors += 1;
            } else if self.inflight.as_ref().is_some_and(|i| i.1 == For::User) {
                self.inflight = None;
            }
            return Next::Go;
        }
        h.console("rx", line);
        Next::Go
    }
}

impl<R: Runtime> Session<R> for SmoothieSession {
    fn line(&mut self, h: &Host<R>, line: String) {
        let l = line.trim();
        // anything between the lines of a job would move the head from under it
        if self.prog.running {
            h.console("error", "The laser is running a job. Stop it, or wait for it to finish, first.".into());
            return;
        }
        // PiLight's Move buttons speak GRBL; the rest goes as it was typed
        if let Some(ls) = from_grbl(l) {
            self.manual.extend(ls.into_iter().map(|l| (l, For::User)));
        } else if l == "$X" && !self.locked() {
            // it wouldn't answer
            h.console("info", "The laser isn't locked.".into());
        } else if l == "$$" || (l.starts_with('$') && l.contains('=')) {
            h.console("error", format!("{l} is a GRBL command, which Smoothieware doesn't have. Its settings are in the config file on the board's memory card."));
        } else if !l.is_empty() {
            let w = words(l);
            let cut = matches!(w.first(), Some(('G', Some(g))) if (1.0..=3.0).contains(g));
            // left out, it would be the board's own power, most of full
            let l = if cut && !self.power_set && !w.iter().any(|x| x.0 == 'S') { format!("{l} S0") } else { l.to_string() };
            self.manual.push_back((l, For::User));
        }
    }

    fn realtime(&mut self, h: &Host<R>, byte: u8) {
        match byte {
            b'!' if self.prog.running && !self.paused => {
                if self.job_idx >= self.job.len() {
                    h.console("info", "Too late to pause: the laser is making the last moves of the job. Stop still works.".into());
                } else {
                    (self.paused, self.told_paused) = (true, false);
                    h.console("info", "Pausing: the laser finishes the moves it already has.".into());
                }
            }
            b'~' if self.paused => {
                self.paused = false;
                h.console("info", "Carrying on.".into());
            }
            0x18 => <Self as Session<R>>::stop(self, h),
            _ => {}
        }
    }

    fn job(&mut self, h: &Host<R>, lines: Vec<String>) {
        self.begin(h, lines, false);
    }

    fn frame(&mut self, h: &Host<R>, lines: Vec<String>) {
        self.begin(h, lines, true);
    }

    fn stop(&mut self, h: &Host<R>) {
        self.manual.clear();
        self.inflight = None;
        self.ends = Instant::now();
        let sent = self.link.write_all(&[0x18]);
        self.stopping = Some((Instant::now(), 0, false));
        self.end(h);
        match sent {
            Ok(()) => h.console("info", "Stopped.".into()),
            Err(e) => h.alert(format!("Stop didn't reach the laser ({e}). Stop it at the laser.")),
        }
    }

    /// Left alone, it would carry out the moves it has.
    fn close(&mut self, h: &Host<R>) {
        if self.prog.running || self.stopping.is_some() || self.ends > Instant::now() {
            let _ = self.link.write_all(&[0x18]);
            h.console("info", "Stopped the laser.".into());
            // let it stop before it's unlocked, and that leave before the port closes
            std::thread::sleep(Duration::from_millis(250));
            let _ = self.link.write_all(b"$X\n");
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    fn poll(&mut self, h: &Host<R>) -> Next {
        // ---- what is it?
        if self.is == Is::Unknown {
            let first = self.asked.is_none() && self.opened.elapsed() > Duration::from_millis(300);
            if first || self.asked.is_some_and(|t| t.elapsed() > ASK_EVERY) {
                // the empty line ends whatever was left half sent
                self.asked = Some(Instant::now());
                if self.send(h, "\nM115".into(), For::Quiet) == Next::Quit {
                    return Next::Quit;
                }
            }
            if !self.told && self.opened.elapsed() > NO_ANSWER {
                self.told = true;
                h.alert("The laser doesn't answer. Check that it's switched on, and that no other program is connected to it.".into());
            }
        }

        // ---- how is it?
        if self.is == Is::Ready && self.last_poll.elapsed() > POLL {
            self.last_poll = Instant::now();
            if let Err(e) = self.link.write_all(b"?") {
                h.console("error", format!("Connection lost: {e}"));
                return Next::Quit;
            }
        }

        // ---- Stop: until it says it has, then unlock it
        if let Some((at, tries, locked)) = self.stopping {
            if at.elapsed() > if tries == 0 { Duration::from_millis(250) } else { STOP_AGAIN } {
                if tries >= STOP_TRIES {
                    self.stopping = None;
                    h.alert(if locked {
                        "The laser stopped, but it's still locked. Press Unlock."
                    } else {
                        "The laser didn't confirm that it stopped. Look at it, and switch it off there if it's still running."
                    }.into());
                } else {
                    self.stopping = Some((Instant::now(), tries + 1, locked));
                    let _ = self.link.write_all(if locked { b"$X\n" } else { &[0x18] });
                }
            }
        }

        // ---- send the next line, once the last is answered
        if self.is == Is::Ready && self.inflight.is_none() && self.stopping.is_none() {
            let next = if let Some(l) = self.manual.pop_front() {
                Some(l)
            } else if self.prog.running && !self.paused && self.job_idx < self.job.len() && self.ends <= Instant::now() + AHEAD {
                self.job_idx += 1;
                self.prog.sent = self.job_idx;
                Some((self.job[self.job_idx - 1].clone(), For::Job))
            } else {
                None
            };
            if let Some((l, whose)) = next {
                if self.send(h, l, whose) == Next::Quit {
                    return Next::Quit;
                }
            }
        }

        // ---- receive
        let mut buf = [0u8; 4096];
        match self.link.read(&mut buf) {
            Ok(n) => self.linebuf.extend_from_slice(&buf[..n]),
            Err(e) => {
                h.console("error", format!("Connection lost: {e}"));
                return Next::Quit;
            }
        }
        while let Some(pos) = self.linebuf.iter().position(|&b| b == b'\n') {
            let raw: Vec<u8> = self.linebuf.drain(..=pos).collect();
            let line = String::from_utf8_lossy(&raw).trim().to_string();
            if !line.is_empty() && self.heard(h, line) == Next::Quit {
                return Next::Quit;
            }
        }

        // ---- an answer that isn't coming
        if self.is == Is::Ready && self.stopping.is_none() {
            if self.prog.running && self.heard.elapsed() > SILENT {
                self.give_up(h, "The laser stopped answering, so PiLight stopped the job. Look at the laser, and switch it off there if it's still running. Then check the USB cable.".into());
                return Next::Go;
            }
            if let (Some((l, whose, at)), Some(idle)) = (&self.inflight, self.idle_since) {
                let limit = if *whose == For::Job { LOST } else { LOST_TYPED };
                if at.elapsed() > limit && idle.elapsed() > limit && self.ends < Instant::now() {
                    if *whose == For::Job {
                        let l = l.clone();
                        self.give_up(h, format!("The laser didn't answer a line of the job ({l}), so PiLight stopped it. Check the USB cable, and the result before you move the material."));
                    } else {
                        self.inflight = None;
                    }
                }
            }
        }

        if self.prog.running && self.last_prog.elapsed() > Duration::from_millis(120) {
            self.last_prog = Instant::now();
            self.prog.elapsed_s = self.job_started.elapsed().as_secs_f64();
            crate::session::emit(h.app, "laser-progress", self.prog.clone());
        }
        Next::Go
    }
}

#[cfg(test)]
#[path = "smoothie_tests.rs"]
mod tests;
