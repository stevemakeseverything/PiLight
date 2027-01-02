//! Marlin firmware (3D printers with a laser head, Snapmaker), on USB or the network. Written from Marlin's own
//! documentation (marlinfw.org) and checked on a stand-in (`grbl_sim::marlin`); not yet on a real laser (2026-12-23).
//!
//! What makes it different from GRBL:
//! - it reads whole lines only: there's no one-byte Stop, Pause or status question. So one line is sent at a time, and the
//!   next only once it's answered: as little as possible is on its way when Stop or Pause is pressed;
//! - **Pause** can't hold the head in the middle of a move. PiLight stops sending, and turns the beam off when the moves
//!   the laser already has are done; nothing leaves the beam on with the head still;
//! - **Stop** is `M410` (drop the moves), then the beam off. Built with EMERGENCY_PARSER (the laser says so in its answer
//!   to `M115`) it's taken the moment it arrives; otherwise after the line Marlin is busy with;
//!   A Snapmaker Artisan isn't sent M410, which its maker says not to use: its moves are short (`Switch::Move`), so the
//!   beam is off about a second later;
//! - it doesn't report where the head is while it moves, so PiLight works it out from what it sent.

use super::*;
use pilight_core::marlin::{from_grbl, words, Marlin, Switch};

pub struct MarlinConnect;
pub static MARLIN_CONNECT: MarlinConnect = MarlinConnect;

impl crate::connect::Connect for MarlinConnect {
    fn id(&self) -> &'static str {
        "marlin"
    }
    fn opens(&self, kind: &str, _m: &Machine) -> Result<bool, String> {
        Ok(matches!(kind, "serial" | "tcp"))
    }
    fn open(&self, cx: &crate::connect::Cx, kind: &str, address: &str, machine: Machine) -> Result<(), String> {
        let link = crate::connect::open_link(kind, address, &machine)?;
        cx.start(move |app, rx| run_marlin(app, link, machine, rx));
        Ok(())
    }
}

/// Boards restart when the port opens and take a few seconds: asked what it is this often until it answers…
const ASK_EVERY: Duration = Duration::from_secs(3);
/// …and this long before PiLight says it doesn't.
const NO_ANSWER: Duration = Duration::from_secs(20);
/// No answer, and nothing else said, this long after the moves sent should be over: the answer isn't coming.
const LOST: Duration = Duration::from_secs(10);
/// The same for lines whose time PiLight can't work out (homing, the user's own). Marlin says "busy" every 2 s meanwhile.
const LOST_OTHER: Duration = Duration::from_secs(120);
/// The laser is never given more than this much of the job ahead of what it's doing: what it has, it can't pause.
const AHEAD: Duration = Duration::from_millis(1500);
/// The same for a laser that can't drop its moves (`Switch::Move`).
const AHEAD_SHORT: Duration = Duration::from_millis(600);
/// What PiLight has the laser say back, to know that everything before it is done.
const MARK: &str = "PiLight mark";

pub fn run_marlin<R: Runtime>(app: AppHandle<R>, link: Box<dyn Link>, machine: Machine, rx: Receiver<Cmd>) {
    crate::session::emit(&app, "laser-console", ConsoleMsg { dir: "info", text: format!("Connected via {} (Marlin)", link.describe()) });
    let now = Instant::now();
    let mut s = MarlinSession {
        how: Switch::of(&machine),
        link,
        machine,
        ready: false,
        emergency: None,
        asked: None,
        opened: now,
        told: false,
        manual: VecDeque::new(),
        job: Vec::new(),
        job_idx: 0,
        framing: false,
        prog: Progress::default(),
        job_started: now,
        last_prog: now,
        inflight: None,
        stray_ok: false,
        heard: now,
        mark: 0,
        waiting: None,
        pause: Pause::No,
        beam_on: None,
        linebuf: Vec::new(),
        pos: None,
        planned: [0.0; 3],
        feed: 0.0,
        relative: false,
        moves: VecDeque::new(),
        ends: now,
        homing: false,
        halted: false,
        last_status: now,
    };
    super::run(&app, &rx, &mut s);
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Pause {
    No,
    /// asked for: the beam goes off once the moves the laser has are done
    Asked,
    /// asked for, and to carry on again, before it got there
    Undone,
    /// the beam is off and the head stands still
    Held,
}

/// Who a line is for: what its answer means.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum For {
    /// this line of the job
    Job(usize),
    /// the Console, a jog, homing
    User,
    /// PiLight's own (what are you, where are you): not shown
    Quiet,
}

struct Sent {
    line: String,
    whose: For,
    at: Instant,
    moves: bool,
}

struct Move {
    from: [f64; 3],
    to: [f64; 3],
    start: Instant,
    end: Instant,
}

/// What `waiting` is waiting for: the laser saying a mark back.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum After {
    /// the job's last move is done
    Job,
    /// Stop is done
    Stop,
    /// the beam is off for Pause
    Pause,
    /// it has said what it is: any answers left over from asking are in
    Hello,
}

struct MarlinSession {
    how: Switch,
    link: Box<dyn Link>,
    machine: Machine,
    /// it has said what it is
    ready: bool,
    /// it takes M410 the moment it arrives (`None`: it didn't say)
    emergency: Option<bool>,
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
    inflight: Option<Sent>,
    /// the next `ok` answers something PiLight didn't send
    stray_ok: bool,
    /// when it last said anything
    heard: Instant,
    mark: u32,
    waiting: Option<(After, String, Instant)>,
    pause: Pause,
    /// the last line that turned the beam on, while it's on (sent again after a pause)
    beam_on: Option<String>,
    linebuf: Vec<u8>,
    /// where the head is, once the laser has said (machine mm)
    pos: Option<[f64; 3]>,
    planned: [f64; 3],
    feed: f64,
    relative: bool,
    /// moves it has, with the time they should take
    moves: VecDeque<Move>,
    ends: Instant,
    homing: bool,
    halted: bool,
    last_status: Instant,
}

impl MarlinSession {
    fn begin<R: Runtime>(&mut self, h: &Host<R>, lines: Vec<String>, framing: bool) {
        let refuse = if self.halted {
            "The laser has halted and has to be restarted: switch it off and on, then connect again."
        } else if !self.ready {
            "The laser hasn't answered yet. Try again in a moment."
        } else if self.prog.running || self.waiting.is_some() {
            "The laser is still busy; stop it or wait for it to finish."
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
        self.how = Switch::of(&self.machine);
        self.job = Marlin::all(&self.machine, lines.iter().map(|l| l.as_str())).into_iter().map(|l| strip(&l)).filter(|l| !l.is_empty()).collect();
        self.job_idx = 0;
        self.framing = framing;
        self.pause = Pause::No;
        self.beam_on = None;
        self.prog = Progress { running: true, total: self.job.len(), ..Default::default() };
        self.job_started = Instant::now();
        h.console("info", format!("{}: {} lines", if framing { "Framing" } else { "Job started" }, self.job.len()));
    }

    /// The job is over, one way or another.
    fn end<R: Runtime>(&mut self, h: &Host<R>) {
        self.job.clear();
        self.job_idx = 0;
        self.pause = Pause::No;
        if self.prog.running {
            self.prog.running = false;
            self.prog.elapsed_s = self.job_started.elapsed().as_secs_f64();
            crate::session::emit(h.app, "laser-progress", self.prog.clone());
        }
    }

    /// The lines that stop it with the beam off, whatever mode it's in.
    fn stop_lines(&self) -> String {
        match self.how {
            Switch::Inline => "M410\nM5\nM5 I\n",
            // the moves it has are short
            Switch::Move => "M5\n",
            Switch::OnOff => "M410\nM5\n",
            Switch::Fan => "M410\nM107\n",
        }
        .into()
    }

    fn halt<R: Runtime>(&mut self, h: &Host<R>, why: String) {
        <Self as Session<R>>::stop(self, h);
        h.alert(why);
    }

    fn send<R: Runtime>(&mut self, h: &Host<R>, line: String, whose: For) -> Next {
        if let Err(e) = self.link.write_all(format!("{line}\n").as_bytes()) {
            h.console("error", format!("Connection lost: {e}"));
            return Next::Quit;
        }
        if whose == For::User {
            h.console("tx", line.clone());
        }
        let moves = self.follow(&line);
        self.inflight = Some(Sent { line, whose, at: Instant::now(), moves });
        Next::Go
    }

    /// Keep up with a line sent: the beam, and where the head goes and when it's there. Whether it's a move.
    fn follow(&mut self, line: &str) -> bool {
        let w = words(line);
        let val = |l: char| w.iter().find(|x| x.0 == l).and_then(|x| x.1);
        let first = w.first().map(|(l, n)| (*l, n.unwrap_or(-1.0) as i32));
        match first {
            Some(('M', 3 | 4)) => self.beam_on = Some(line.into()),
            Some(('M', 106)) if self.how == Switch::Fan => self.beam_on = Some(line.into()),
            Some(('M', 5)) => self.beam_on = None,
            Some(('M', 107)) if self.how == Switch::Fan => self.beam_on = None,
            Some(('G', 90)) => self.relative = false,
            Some(('G', 91)) => self.relative = true,
            Some(('G', 28)) => self.homing = true,
            Some(('G', 92)) => {
                for (i, l) in ['X', 'Y', 'Z'].into_iter().enumerate() {
                    if let Some(v) = val(l) {
                        self.planned[i] = v;
                    }
                }
            }
            Some(('G', 0..=3)) => {
                let from = self.planned;
                for (i, l) in ['X', 'Y', 'Z'].into_iter().enumerate() {
                    if let Some(v) = val(l) {
                        self.planned[i] = if self.relative { from[i] + v } else { v };
                    }
                }
                self.feed = val('F').unwrap_or(self.feed);
                let d = (0..3).map(|i| (self.planned[i] - from[i]).powi(2)).sum::<f64>().sqrt();
                // never faster than the laser goes
                let v = self.feed.min(self.machine.max_rate).max(1.0) / 60.0;
                let start = self.ends.max(Instant::now());
                let end = start + Duration::from_secs_f64((d / v).min(86400.0));
                self.moves.push_back(Move { from, to: self.planned, start, end });
                self.ends = end;
                return true;
            }
            _ => {}
        }
        false
    }

    /// Where the head should be now.
    fn head(&mut self) -> Option<[f64; 3]> {
        let now = Instant::now();
        while self.moves.front().is_some_and(|m| m.end <= now) {
            let m = self.moves.pop_front().unwrap();
            if self.pos.is_some() {
                self.pos = Some(m.to);
            }
        }
        self.pos?;
        if let Some(m) = self.moves.front().filter(|m| m.start <= now) {
            let k = (now - m.start).as_secs_f64() / (m.end - m.start).as_secs_f64().max(1e-9);
            return Some(std::array::from_fn(|i| m.from[i] + (m.to[i] - m.from[i]) * k));
        }
        self.pos
    }

    fn state(&self) -> &'static str {
        if self.halted {
            "Alarm"
        } else if self.pause == Pause::Held {
            "Hold"
        } else if self.prog.running {
            "Run"
        } else if self.homing {
            "Home"
        } else if !self.moves.is_empty() {
            "Jog"
        } else {
            "Idle"
        }
    }

    fn mark(&mut self, after: After) -> std::io::Result<()> {
        self.mark += 1;
        let text = format!("{MARK} {}", self.mark);
        self.waiting = Some((after, text.clone(), Instant::now()));
        self.link.write_all(format!("M118 {text}\n").as_bytes())
    }

    fn answered<R: Runtime>(&mut self, h: &Host<R>) -> std::io::Result<()> {
        let Some(s) = self.inflight.take() else { return Ok(()) };
        match s.whose {
            For::Job(_) => self.prog.acked += 1,
            _ => {}
        }
        if s.line.starts_with("G28") {
            // where that is, the laser says
            self.homing = false;
            self.moves.clear();
            self.manual.push_front(("M114".into(), For::Quiet));
        }
        if s.line == "M115" {
            self.ready = true;
            self.mark(After::Hello)?;
            if self.emergency != Some(true) {
                h.console("info", if self.how == Switch::Move { "Stop and Pause on this laser work once it has made the moves it already has, about a second later. Keep its own emergency stop within reach.".into() } else { "This laser's firmware can't stop in the middle of a move (it's built without EMERGENCY_PARSER): Stop works once the move it's making is done. Keep its own power switch within reach.".into() });
            }
        }
        Ok(())
    }

    /// One line from the laser.
    fn heard<R: Runtime>(&mut self, h: &Host<R>, line: String) -> Next {
        self.heard = Instant::now();
        if let Some((after, text, _)) = self.waiting.clone() {
            // the laser says the mark, or that it doesn't know M118 and quotes it
            if line.contains(&text) {
                self.waiting = None;
                // the answer to the mark itself
                self.stray_ok = true;
                self.inflight = None;
                match after {
                    After::Job => self.complete(h),
                    After::Pause => self.held(h),
                    After::Stop | After::Hello => {
                        self.moves.clear();
                        self.ends = Instant::now();
                        for l in ["M114", "G21", "G90"] {
                            self.manual.push_front((l.into(), For::Quiet));
                        }
                        // a board that didn't restart when the port opened may still have the beam on from a job whose
                        // connection was lost, and would home with it (PiLight#230)
                        let off: &[&str] = match self.how {
                            Switch::Inline => &["M5 I", "M5"],
                            Switch::OnOff | Switch::Move => &["M5"],
                            Switch::Fan => &["M107"],
                        };
                        for l in off {
                            self.manual.push_front(((*l).into(), For::Quiet));
                        }
                    }
                }
                return Next::Go;
            }
        }
        let ok = line == "ok" || line.starts_with("ok ");
        if ok {
            // the `ok` of something PiLight didn't send, or (stopping, ending a job) of lines it no longer counts
            if !std::mem::take(&mut self.stray_ok) && self.waiting.is_none() {
                if let Err(e) = self.answered(h) {
                    h.console("error", format!("Connection lost: {e}"));
                    return Next::Quit;
                }
            }
            return Next::Go;
        }
        // its status line comes by itself, each with an `ok` of its own (a Snapmaker Artisan, PiLight#143)
        if line.starts_with("sys_staus") || line.starts_with("sys_status") {
            self.stray_ok = true;
            return Next::Go;
        }
        if line.contains("busy: ") {
            return Next::Go;
        }
        let quiet = self.inflight.as_ref().is_some_and(|s| s.whose == For::Quiet);
        if let Some(p) = position(&line) {
            self.pos = Some(p);
            self.planned = p;
            self.moves.clear();
            if quiet {
                return Next::Go;
            }
        }
        if let Some(v) = line.strip_prefix("Cap:EMERGENCY_PARSER:") {
            self.emergency = Some(v.trim() == "1");
        }
        if !self.ready && (line.starts_with("Grbl ") || line.starts_with("[VER:") || line.starts_with("error:")) {
            h.alert("This laser runs GRBL, not Marlin. Choose GRBL as its controller in Device Settings ▸ Machine, then connect again.".into());
            return Next::Quit;
        }
        if line.starts_with("Error:") {
            h.console("error", line.clone());
            if line.contains("halted") || line.contains("kill()") {
                self.halted = true;
                self.inflight = None;
                self.waiting = None;
                self.manual.clear();
                self.end(h);
                h.alert(format!("The laser has halted ({line}). Switch it off and on, then connect again."));
            } else if self.prog.running {
                self.prog.errors += 1;
            }
            return Next::Go;
        }
        if line == "start" && self.ready {
            // it restarted by itself: nothing sent before will be answered
            let ran = self.prog.running;
            self.end(h);
            (self.inflight, self.waiting) = (None, None);
            self.manual.clear();
            (self.ready, self.asked, self.pos, self.halted) = (false, None, None, false);
            self.opened = Instant::now();
            self.moves.clear();
            h.console("error", if ran { "The laser restarted, so the job stopped." } else { "The laser restarted." }.into());
            return Next::Go;
        }
        let of_job = self.inflight.as_ref().filter(|s| matches!(s.whose, For::Job(_)) && self.prog.running).map(|s| s.line.clone());
        // it won't move before it has been homed: the job would go by with nothing engraved
        if line.contains("Home ") && line.contains(" First") {
            if of_job.is_some() {
                self.halt(h, format!("The laser wants to be homed first ({}), so PiLight stopped the job. Press Home, then Start again.", line.trim_start_matches("echo:")));
            } else {
                h.console("error", format!("{} — press Home.", line.trim_start_matches("echo:")));
            }
            return Next::Go;
        }
        if line.contains("Unknown command") {
            if let Some(l) = of_job {
                self.prog.errors += 1;
                let code = l.split_whitespace().next().unwrap_or("").to_string();
                if matches!(code.as_str(), "M3" | "M5" | "M106" | "M107" | "G0" | "G1" | "G90" | "G91") {
                    self.halt(h, format!("The laser doesn't know {code}, so PiLight stopped the job. Try another setting for How the laser is switched, in Device Settings ▸ Machine."));
                    return Next::Go;
                }
            } else if quiet {
                return Next::Go;
            }
        }
        h.console("rx", line);
        Next::Go
    }

    /// The beam is off and the head stands still.
    fn held<R: Runtime>(&mut self, h: &Host<R>) {
        let undone = self.pause == Pause::Undone;
        self.pause = Pause::Held;
        if undone {
            self.carry_on(h);
        } else {
            h.console("info", "Paused, with the laser off.".into());
        }
    }

    fn carry_on<R: Runtime>(&mut self, h: &Host<R>) {
        self.pause = Pause::No;
        // the beam as it was; with a power on each move this only gets it ready
        if let Some(l) = self.beam_on.clone() {
            self.manual.push_front((l, For::Quiet));
        }
        h.console("info", "Carrying on.".into());
    }

    fn complete<R: Runtime>(&mut self, h: &Host<R>) {
        self.moves.clear();
        self.pos = self.pos.map(|_| self.planned);
        self.ends = Instant::now();
        self.prog.acked = self.prog.total;
        let (n, s) = (self.prog.errors, self.job_started.elapsed().as_secs_f64());
        h.console("info", format!("{} complete in {s:.1} s ({n} errors)", if self.framing { "Frame" } else { "Job" }));
        self.end(h);
    }
}

/// "X:10.00 Y:5.00 Z:0.00 E:0.00 Count X:800 …": where the head is, machine mm.
fn position(line: &str) -> Option<[f64; 3]> {
    let l = line.split("Count").next()?;
    let v = |c: &str| l.split(c).nth(1)?.trim_start().split(|c: char| !(c.is_ascii_digit() || matches!(c, '.' | '-'))).next()?.parse::<f64>().ok();
    l.starts_with("X:").then(|| Some([v("X:")?, v("Y:")?, v("Z:").unwrap_or(0.0)]))?
}

impl<R: Runtime> Session<R> for MarlinSession {
    fn place(&mut self, m: &Machine) {
        super::take_place(&mut self.machine, m);
        // how the laser is switched, too: from the next job on (`begin`)
        self.machine.options = m.options.clone();
        (self.machine.max_rate, self.machine.s_max) = (m.max_rate, m.s_max);
    }
    fn line(&mut self, h: &Host<R>, line: String) {
        let l = line.trim();
        // a job is lines one after another: anything between them would move the head or the beam from under it, and there's
        // no telling a jog from the rest of the job once it's sent
        if self.prog.running {
            h.console("error", "The laser is running a job. Stop it, or wait for it to finish, first.".into());
            return;
        }
        // PiLight's Move and Home buttons speak GRBL; the rest goes as it was typed
        match from_grbl(l) {
            Some(ls) => self.manual.extend(ls.into_iter().map(|l| (l, For::User))),
            None if l.starts_with('$') => h.console("error", format!("{l} is a GRBL command, which Marlin doesn't have.")),
            None if l.is_empty() => {}
            None => self.manual.push_back((l.to_string(), For::User)),
        }
    }

    fn realtime(&mut self, h: &Host<R>, byte: u8) {
        match byte {
            b'!' if self.prog.running && self.pause == Pause::No && self.waiting.is_none() => {
                self.pause = Pause::Asked;
                h.console("info", "Pausing: the laser finishes the moves it already has.".into());
            }
            b'!' if self.prog.running && matches!(self.waiting, Some((After::Job, ..))) => h.console("info", "Too late to pause: the laser is making the last moves of the job. Stop still works.".into()),
            b'!' if self.pause == Pause::Undone => self.pause = Pause::Asked,
            // not yet sent to the laser, or on its way
            b'~' if self.pause == Pause::Asked => self.pause = if self.waiting.is_none() { Pause::No } else { Pause::Undone },
            b'~' if self.pause == Pause::Held => self.carry_on(h),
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
        self.homing = false;
        self.beam_on = None;
        let sent = self.link.write_all(self.stop_lines().as_bytes()).and_then(|_| self.mark(After::Stop));
        self.end(h);
        match sent {
            Ok(()) => h.console("info", "Stopped.".into()),
            Err(e) => h.alert(format!("Stop didn't reach the laser ({e}). Stop it at the laser.")),
        }
    }

    /// Left moving, it would finish what it has and then stand still, with the beam as the last line left it.
    fn close(&mut self, h: &Host<R>) {
        if self.prog.running || self.waiting.is_some() || self.moves.back().is_some_and(|m| m.end > Instant::now()) {
            let _ = self.link.write_all(self.stop_lines().as_bytes());
            h.console("info", "Stopped the laser.".into());
            // let it leave before the port closes
            std::thread::sleep(Duration::from_millis(150));
        }
    }

    fn poll(&mut self, h: &Host<R>) -> Next {
        // ---- what is it? (boards restart when the port opens, and miss what's sent meanwhile)
        if !self.ready && !self.halted {
            let first = self.asked.is_none() && self.opened.elapsed() > Duration::from_millis(500);
            if first || self.asked.is_some_and(|t| t.elapsed() > ASK_EVERY) {
                self.asked = Some(Instant::now());
                if self.send(h, "M115".into(), For::Quiet) == Next::Quit {
                    return Next::Quit;
                }
            }
            if !self.told && self.opened.elapsed() > NO_ANSWER {
                self.told = true;
                h.alert("The laser doesn't answer. Check that it's switched on and that its USB speed is right (Device Settings ▸ Machine ▸ Connection): Marlin boards often use 115200 or 250000.".into());
            }
        }

        // ---- send the next line, once the last is answered
        if self.ready && !self.halted && self.inflight.is_none() && self.waiting.is_none() {
            if self.pause == Pause::Asked {
                // M107 goes with the next move, unless there are none left
                let off = if self.how == Switch::Fan { "M400\nM107\n" } else { "M5\n" };
                if let Err(e) = self.link.write_all(off.as_bytes()).and_then(|_| self.mark(After::Pause)) {
                    h.console("error", format!("Connection lost: {e}"));
                    return Next::Quit;
                }
            }
            let next = if self.waiting.is_some() {
                None
            } else if let Some(l) = self.manual.pop_front() {
                Some(l)
            } else if self.prog.running && self.pause == Pause::No && self.job_idx < self.job.len() && self.ends <= Instant::now() + if self.how == Switch::Move { AHEAD_SHORT } else { AHEAD } {
                self.job_idx += 1;
                self.prog.sent = self.job_idx;
                Some((self.job[self.job_idx - 1].clone(), For::Job(self.job_idx - 1)))
            } else {
                None
            };
            if let Some((l, whose)) = next {
                if self.send(h, l, whose) == Next::Quit {
                    return Next::Quit;
                }
            } else if self.prog.running && self.pause == Pause::No && self.waiting.is_none() && self.job_idx >= self.job.len() {
                // every line is answered; the moves aren't all done yet
                if let Err(e) = self.link.write_all(b"M400\n").and_then(|_| self.mark(After::Job)) {
                    h.console("error", format!("Connection lost: {e}"));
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
        let now = Instant::now();
        let quiet_since = self.heard.max(self.ends.min(now));
        if self.ready {
            if let Some(s) = &self.inflight {
                let limit = if s.moves || s.whose == For::Quiet { LOST } else { LOST_OTHER };
                if now - quiet_since.max(s.at) > limit {
                    let (l, whose) = (s.line.clone(), s.whose);
                    if matches!(whose, For::Job(_)) {
                        self.halt(h, format!("The laser didn't answer a line of the job ({l}), so PiLight stopped it. Check the USB cable, and the result before you move the material."));
                    } else {
                        self.inflight = None;
                        self.homing = false;
                        h.console("error", format!("No reply from the laser to {l}."));
                    }
                }
            }
        }
        if let Some((after, _, at)) = self.waiting.clone() {
            if now - quiet_since.max(at) > LOST {
                self.waiting = None;
                match after {
                    After::Job => self.complete(h),
                    After::Pause => self.held(h),
                    After::Hello => self.manual.push_front(("M114".into(), For::Quiet)),
                    // it answered, only not to that
                    After::Stop if self.heard > at => self.manual.push_front(("M114".into(), For::Quiet)),
                    After::Stop => h.alert("The laser didn't confirm that it stopped. Look at it, and switch it off there if it's still running.".into()),
                }
            }
        }

        // ---- tell the app
        if self.last_status.elapsed() > Duration::from_millis(150) {
            self.last_status = now;
            if self.ready || self.halted {
                let at = self.head();
                let [mx, my, mz] = at.unwrap_or_default();
                let (x, y) = self.machine.to_design(mx, my);
                let st = Status { state: self.state().into(), x, y, mx, my, mz, feed: if self.moves.is_empty() { 0.0 } else { self.feed }, s: 0.0, has_pos: at.is_some(), can_pause: false, overrides: None };
                crate::session::emit(h.app, "laser-status", st);
            }
        }
        if self.prog.running && self.last_prog.elapsed() > Duration::from_millis(120) {
            self.last_prog = now;
            self.prog.elapsed_s = self.job_started.elapsed().as_secs_f64();
            crate::session::emit(h.app, "laser-progress", self.prog.clone());
        }
        Next::Go
    }
}

#[cfg(test)]
#[path = "marlin_tests.rs"]
mod tests;
