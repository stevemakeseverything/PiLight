//! TopWisdom controllers over their USB cable. A first version from one owner's recording of another program
//! (2026-12-23, PiLight#152); PiLight has never run on a real one. Tried against a stand-in that answers as the recorded
//! laser did (`topwisdom/tests.rs`).
//!
//! What the recordings didn't show isn't guessed at: pausing, and how a job is doing. So:
//! - progress is by time, and nothing but Stop is sent or asked while a job should be running. Once it should be over, or
//!   was told to stop, the head's position is read until it has rested.
//! - after Stop the controller leaves USB for a moment and comes back: PiLight waits for it and connects again.
//! - frames and moves go one move at a time, each after the laser says the last one is done, so Stop ends them there.

use std::collections::VecDeque;

use super::*;
use crate::connect::{Connect, Cx};
use crate::topwisdom_link::Link as Usb;
use pilight_core::topwisdom::{laser_off, move_to, HEAD, START, STOP};

/// Frames and moves run at this speed, mm/s, at most.
const FRAME_SPEED: f64 = 50.0;
/// A job goes in pieces of this size, a whole number of USB packets, so the laser sees one unbroken stream.
const PIECE: usize = 64 * 64;
/// How long the laser may take over a piece (it may be busy storing it).
const PIECE_WAIT: Duration = Duration::from_secs(10);
/// The head's position is read this often.
const EVERY: Duration = Duration::from_millis(if cfg!(test) { 40 } else { 1000 });
/// It has rested once it's read the same this many times more.
const RESTED: u32 = 3;
/// Two readings this far apart say whether the head is moving, before anything new is sent.
const STILL: Duration = Duration::from_millis(if cfg!(test) { 40 } else { 300 });
/// After Stop the laser may leave USB (4 s, recorded); it has this long to come back.
const BACK: Duration = Duration::from_secs(if cfg!(test) { 2 } else { 30 });
/// No answer for this long after Stop: it has left.
const SILENT: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 3 });
/// No answer for this long while idle: it's gone.
const GONE: Duration = Duration::from_secs(10);

pub struct TopwisdomConnect;
pub static TOPWISDOM_CONNECT: TopwisdomConnect = TopwisdomConnect;

impl Connect for TopwisdomConnect {
    fn id(&self) -> &'static str {
        "topwisdom"
    }
    fn opens(&self, kind: &str, _m: &Machine) -> Result<bool, String> {
        Ok(kind == "topwisdom")
    }
    fn open(&self, cx: &Cx, _kind: &str, _address: &str, machine: Machine) -> Result<(), String> {
        let (link, bed) = Usb::open()?;
        cx.start(move |app, rx| run_topwisdom(app, rx, link, bed, machine, Box::new(Usb::open)));
        Ok(())
    }
}

/// How the laser is found again after it left USB.
type Open = Box<dyn FnMut() -> Result<(Usb, (f64, f64)), String> + Send>;

struct Moving {
    /// µm, the next place first
    to: VecDeque<(i64, i64)>,
    /// the move under way: when it was sent, and how long it may take
    sent: Option<(Instant, Duration)>,
    /// where the head is once the moves sent so far are done
    at: (i64, i64),
    frame: bool,
}

struct Job {
    since: Instant,
    est_s: f64,
    /// the job should be over: how often the head was read in the same place, and where
    check: Option<(u32, Option<(i64, i64)>)>,
    /// it was told to stop
    stopped: bool,
    shown: Instant,
}

struct Topwisdom {
    link: Usb,
    m: Box<Machine>,
    moving: Option<Moving>,
    job: Option<Job>,
    /// µm
    pos: Option<(i64, i64)>,
    heard: Instant,
    asked: Instant,
    open: Open,
    /// Stop was sent: until then, a laser that leaves USB is waited for
    back_by: Option<Instant>,
    /// it has left USB after Stop: when it was last looked for
    away: Option<Instant>,
}

fn run_topwisdom<R: Runtime>(app: AppHandle<R>, rx: Receiver<Cmd>, link: Usb, bed: (f64, f64), m: Machine, open: Open) {
    let h = Host { app: &app, rx: &rx };
    h.console("info", format!("Connected to a TopWisdom controller on USB (work area {:.0} × {:.0} mm).", bed.0, bed.1));
    h.console("info", "PiLight's TopWisdom support is new and untested. It can't pause a job, and Stop has only been seen to work from another program. Stay at the laser with a hand near its own stop button, frame first, and try a small job at low power on scrap.".into());
    if (bed.0 - m.bed_w).abs() > 1.0 || (bed.1 - m.bed_h).abs() > 1.0 {
        h.console("error", format!("The laser says its work area is {:.0} × {:.0} mm, but PiLight has {:.0} × {:.0} mm. Change it in Device Settings ▸ Machine & Work Area, or jobs will land in the wrong place.", bed.0, bed.1, m.bed_w, m.bed_h));
    }
    let now = Instant::now();
    let mut s = Topwisdom { link, m: Box::new(m), moving: None, job: None, pos: None, heard: now, asked: now.checked_sub(EVERY).unwrap_or(now), open, back_by: None, away: None };
    super::run(&app, &rx, &mut s);
}

fn progress<R: Runtime>(h: &Host<R>, running: bool, est_s: f64, elapsed_s: f64, whole: bool) {
    let total = (est_s * 1000.0).max(1.0) as usize;
    let acked = if whole { total } else { ((elapsed_s * 1000.0) as usize).min(total * 99 / 100) };
    super::emit(h.app, "laser-progress", Progress { running, by_time: true, estimate_s: est_s, sent: total, acked, total, elapsed_s, ..Default::default() });
}

impl Topwisdom {
    /// Read where the head is; `false` if the laser didn't say.
    fn look(&mut self) -> Result<bool, String> {
        self.link.quiet = true;
        let r = self.link.get(&HEAD);
        self.link.quiet = false;
        self.asked = Instant::now();
        let Some(v) = r? else { return Ok(false) };
        self.pos = Some((v[0], v[1]));
        self.heard = Instant::now();
        Ok(true)
    }

    fn status<R: Runtime>(&self, h: &Host<R>) {
        let state = match (&self.job, &self.moving) {
            (Some(_), _) => "Run",
            (_, Some(m)) if m.frame => "Run",
            (_, Some(_)) => "Jog",
            _ => "Idle",
        };
        let (x, y) = self.pos.map_or((0.0, 0.0), |(x, y)| (x as f64 / 1000.0, y as f64 / 1000.0));
        let (dx, dy) = self.m.to_design(x, y);
        super::emit(h.app, "laser-status", Status { state: state.into(), x: dx, y: dy, mx: x, my: y, has_pos: self.pos.is_some(), ..Default::default() });
    }

    /// Why nothing new can be sent now. The laser doesn't say it's busy, so its head is read twice: another program's
    /// job, or one started at its panel, moves it.
    fn not_ready(&mut self) -> Option<String> {
        if self.away.is_some() || self.job.as_ref().is_some_and(|j| j.stopped) {
            return Some("The laser is still stopping. Wait until PiLight says it's done.".into());
        }
        if self.job.is_some() {
            return Some("The laser is running a job, as far as PiLight can tell. Wait for it to finish, or press Stop.".into());
        }
        if self.moving.is_some() {
            return Some("The laser is moving. Wait until it's done, or press Stop.".into());
        }
        let silent = "The laser didn't say where its head is, so PiLight sent nothing. Try again, or disconnect and switch the laser off and on.";
        let mut seen = Vec::new();
        for i in 0..2 {
            if i > 0 {
                std::thread::sleep(STILL);
            }
            match self.look() {
                Ok(true) => seen.push(self.pos),
                Ok(false) => return Some(silent.into()),
                Err(e) => return Some(format!("Couldn't reach the laser: {e}.")),
            }
        }
        (seen[0] != seen[1]).then(|| "The laser's head is moving. Wait until it's done and try again.".into())
    }

    fn on_bed(&self, x: i64, y: i64) -> bool {
        let near = |v: i64, len: f64| v >= -10 && v <= (len * 1000.0) as i64 + 10;
        near(x, self.m.bed_w) && near(y, self.m.bed_h)
    }

    /// Start a row of moves with the laser off.
    fn begin<R: Runtime>(&mut self, h: &Host<R>, to: VecDeque<(i64, i64)>, speed: f64, frame: bool) {
        let Some(at) = self.pos else { return };
        self.link.forget_moves();
        if let Err(e) = self.link.say(&laser_off((speed * 1000.0) as i64)) {
            return h.alert(format!("The laser didn't move: {e}."));
        }
        self.moving = Some(Moving { to, sent: None, at, frame });
        self.follow_moves(h);
        self.status(h);
    }

    /// Send the next move once the last one is done.
    fn follow_moves<R: Runtime>(&mut self, h: &Host<R>) {
        let Some(mut m) = self.moving.take() else { return };
        if let Some((since, limit)) = m.sent {
            match self.link.moved(Duration::from_millis(20)) {
                Ok(true) => {
                    self.heard = Instant::now();
                    self.pos = Some(m.at);
                }
                Ok(false) if since.elapsed() < limit => {
                    self.moving = Some(m);
                    return;
                }
                Ok(false) => return h.alert("The laser didn't say it had finished its move, so PiLight stopped there. Check its panel for a message, and that nothing is in the way.".into()),
                Err(e) => return h.alert(format!("The laser stopped answering during a move: {e}.")),
            }
        }
        let Some((x, y)) = m.to.pop_front() else {
            if m.frame {
                h.console("info", "Framing done.".into());
            }
            return self.status(h);
        };
        let far = ((x - m.at.0) as f64).hypot((y - m.at.1) as f64) / 1000.0;
        if let Err(e) = self.link.say(&move_to(x, y)) {
            return h.alert(format!("The laser didn't take a move: {e}."));
        }
        m.at = (x, y);
        // plenty: the laser may run slower than it was asked to
        m.sent = Some((Instant::now(), Duration::from_secs_f64(5.0 + far / 5.0)));
        self.moving = Some(m);
    }

    fn follow_job<R: Runtime>(&mut self, h: &Host<R>) -> Result<(), String> {
        let Some(mut j) = self.job.take() else { return Ok(()) };
        let t = j.since.elapsed().as_secs_f64();
        if j.shown.elapsed() > Duration::from_millis(500) {
            j.shown = Instant::now();
            progress(h, true, j.est_s, t, false);
        }
        if j.check.is_none() && t > j.est_s + 1.0 {
            j.check = Some((0, None));
        }
        if let Some((same, last)) = &mut j.check {
            if self.asked.elapsed() >= EVERY {
                let said = match self.look() {
                    Ok(s) => s,
                    Err(e) => {
                        self.job = Some(j);
                        return Err(e);
                    }
                };
                if !said && j.stopped && self.heard.elapsed() > SILENT {
                    self.job = Some(j);
                    return Err("it doesn't answer".into());
                }
                if said && *last == self.pos {
                    *same += 1;
                } else {
                    (*same, *last) = (0, self.pos.filter(|_| said));
                }
                self.status(h);
                if *same >= RESTED {
                    if j.stopped {
                        h.console("info", "The laser's head is at rest: the job was stopped.".into());
                    } else {
                        h.console("info", format!("The laser's head is at rest, so the job looks done ({t:.0} s). This laser doesn't say so itself: check before you open the lid."));
                    }
                    progress(h, false, j.est_s, t, !j.stopped);
                    self.status(h);
                    return Ok(());
                }
            }
        }
        self.job = Some(j);
        Ok(())
    }

    fn lost<R: Runtime>(&mut self, h: &Host<R>, why: &str) -> Next {
        h.console("error", format!("Lost the laser: {why}"));
        self.moving = None;
        if let Some(j) = self.job.take() {
            progress(h, false, j.est_s, j.since.elapsed().as_secs_f64(), false);
            h.alert(if j.stopped {
                "The laser was told to stop, but PiLight can't reach it any more. Make sure it has stopped, and use its own stop button if it hasn't. Then connect again.".into()
            } else {
                "PiLight lost the connection while a job was running. The laser carries on by itself: watch it, and stop it at the laser if you need to.".into()
            });
        }
        Next::Quit
    }

    /// The laser can't be reached: after Stop it's waited for, else it's lost.
    fn trouble<R: Runtime>(&mut self, h: &Host<R>, why: &str) -> Next {
        if !self.back_by.is_some_and(|t| Instant::now() < t) {
            return self.lost(h, why);
        }
        h.console("info", "The laser left USB after Stop. PiLight waits for it to come back…".into());
        self.link = Usb::gone();
        self.away = Some(Instant::now());
        Next::Go
    }

    /// Look for a laser that left USB after Stop.
    fn look_for<R: Runtime>(&mut self, h: &Host<R>, tried: Instant) -> Next {
        if tried.elapsed() < EVERY {
            return Next::Go;
        }
        match (self.open)() {
            Ok((link, _)) => {
                self.link = link;
                self.away = None;
                self.heard = Instant::now();
                if let Some(j) = &mut self.job {
                    j.check = Some((0, None));
                }
                h.console("info", "The laser is back.".into());
            }
            Err(e) if self.back_by.is_none_or(|t| Instant::now() >= t) => return self.lost(h, &e),
            Err(_) => self.away = Some(Instant::now()),
        }
        Next::Go
    }
}

impl<R: Runtime> Session<R> for Topwisdom {
    fn place(&mut self, m: &Machine) {
        super::take_place(&mut self.m, m);
    }
    fn line(&mut self, h: &Host<R>, l: String) {
        let l = l.trim().to_uppercase();
        if l == "$H" {
            // what the other program does for Home: the head goes to 0, 0
            if let Some(why) = self.not_ready() {
                return h.console("error", why);
            }
            h.console("info", "The head goes to the laser's zero corner (laser off).".into());
            return self.begin(h, VecDeque::from([(0, 0)]), FRAME_SPEED, false);
        }
        let Some(j) = l.strip_prefix("$J=") else {
            return h.console("error", "A TopWisdom doesn't take G-code. The arrows, Frame and Start work.".into());
        };
        let word = |k: char| j.split_whitespace().find_map(|w| w.strip_prefix(k).and_then(|v| v.parse::<f64>().ok())).filter(|v| v.is_finite());
        if !j.split_whitespace().any(|w| w == "G91") || word('A').is_some() || word('Z').is_some() {
            return h.console("error", "PiLight can only move a TopWisdom's head in X and Y.".into());
        }
        let speed = (word('F').unwrap_or(3000.0) / 60.0).clamp(1.0, FRAME_SPEED);
        // pressed again while it still moves: one more step after the last
        let steps = self.moving.as_ref().filter(|m| !m.frame).map(|m| m.to.back().copied().unwrap_or(m.at));
        if steps.is_none() {
            if let Some(why) = self.not_ready() {
                return h.console("error", why);
            }
        }
        let Some(from) = steps.or(self.pos) else { return };
        // no further than the edge of the work area (a head already past it may come back)
        let to = |at: i64, d: Option<f64>, len: f64| {
            let d = (d.unwrap_or(0.0) * 1000.0).round() as i64;
            at + if d > 0 { d.min(((len * 1000.0) as i64 - at).max(0)) } else { d.max(-at.max(0)) }
        };
        let next = (to(from.0, word('X'), self.m.bed_w), to(from.1, word('Y'), self.m.bed_h));
        if next == from {
            return h.console("info", "The head is at the edge of the work area.".into());
        }
        match &mut self.moving {
            Some(m) => m.to.push_back(next),
            None => self.begin(h, VecDeque::from([next]), speed, false),
        }
    }

    fn realtime(&mut self, h: &Host<R>, b: u8) {
        match b {
            0x18 => Session::<R>::stop(self, h),
            b'?' if self.job.is_none() && self.moving.is_none() => {
                let _ = self.look();
                self.status(h);
            }
            _ => {}
        }
    }

    fn planned_frame(&mut self, h: &Host<R>, path: Vec<(f64, f64)>, m: Box<Machine>, _thickness: f64) {
        if let Some(why) = self.not_ready() {
            return h.alert(why);
        }
        let Some(back) = self.pos else { return };
        self.m = m;
        let mut to: VecDeque<(i64, i64)> = path
            .iter()
            .map(|&(x, y)| self.m.to_machine(x, y))
            .map(|(x, y)| ((x * 1000.0).round() as i64, (y * 1000.0).round() as i64))
            .collect();
        if to.is_empty() || to.iter().any(|&(x, y)| !self.on_bed(x, y)) {
            return h.alert(format!("The frame runs off the work area, so the laser didn't move. {}.", self.m.how_to_move_in()));
        }
        // then back where the head was: a job from the current position starts there
        to.push_back(back);
        h.console("info", "Framing (laser off)…".into());
        // slower if the user likes; no faster, as nothing faster has been tried
        let speed = (if self.m.frame_speed > 0.0 { self.m.frame_speed.min(FRAME_SPEED) } else { FRAME_SPEED }).min(self.m.max_rate / 60.0).max(1.0);
        self.begin(h, to, speed, true);
    }

    fn planned_job(&mut self, h: &Host<R>, job: Box<pilight_core::plan::Job>, m: Box<Machine>, thickness: f64, _task: String) -> Next {
        let ctx = pilight_core::plugin::JobCtx { thickness, ..Default::default() };
        let built = match self.not_ready() {
            Some(why) => Err(why),
            None => pilight_core::plugin::plugin_for(&m).job_file(&job, &m, &ctx),
        };
        let file = match built {
            Ok(pilight_core::plugin::JobFile::Upload(b)) => b,
            r => {
                upload_event(h.app, "failed", 0);
                h.alert(r.err().unwrap_or_else(|| "PiLight couldn't build the job.".into()));
                return Next::Go;
            }
        };
        let est_s = pilight_core::gcode::estimate(&job, &m).time_s;
        self.m = m;
        h.console("info", format!("Sending the job ({:.1} KB)…", file.len() as f64 / 1024.0));
        let mut told = super::Sending::begin(h.app, file.len());
        // the whole job always goes, so the laser isn't left in the middle of one; it runs only when it's told to start
        let mut heard = Heard::Nothing;
        for (i, p) in file.chunks(PIECE).enumerate() {
            if let Err(e) = self.link.send(p, PIECE_WAIT) {
                upload_event(h.app, "failed", 0);
                h.alert(format!("The job didn't get through, and PiLight didn't start it: {e}. Switch the laser off and on before you connect again, so it forgets the half it has."));
                return Next::Quit;
            }
            told.sent(i * PIECE + p.len());
            heard.listen(h, "The job is still on its way to the laser.");
        }
        self.heard = Instant::now();
        if heard != Heard::Nothing {
            upload_event(h.app, "failed", 0);
            h.console("info", "Stopped: the laser wasn't told to start the job.".into());
            return if heard == Heard::Quit { Next::Quit } else { Next::Go };
        }
        if let Err(e) = self.link.say(&START) {
            upload_event(h.app, "failed", 0);
            h.alert(format!("PiLight can't tell whether the laser took the order to start: {e}. Watch the laser, and stop it at its panel if you need to."));
            return Next::Quit;
        }
        upload_event(h.app, "done", 0);
        h.console("info", "The laser has the job and was told to start it. Stop ends it; to pause it, use the laser's own button.".into());
        let now = Instant::now();
        self.job = Some(Job { since: now, est_s, check: None, stopped: false, shown: now });
        progress(h, true, est_s, 0.0, false);
        self.status(h);
        Next::Go
    }

    fn stop(&mut self, h: &Host<R>) {
        if let Some(m) = &mut self.moving {
            // the move under way can't be taken back
            m.to.clear();
            if std::mem::take(&mut m.frame) {
                h.console("info", "Framing stops at the end of this side.".into());
            }
        }
        if let Some(j) = &mut self.job {
            if j.stopped {
                return h.console("error", "The laser was told to stop already. If it hasn't, use its own stop button.".into());
            }
            if let Err(e) = self.link.say(&STOP) {
                return h.alert(format!("Stop didn't reach the laser: stop it at the laser now, with its own stop button. ({e})"));
            }
            h.console("info", "The laser was told to stop. If it doesn't, use its own stop button. The head goes back to its corner.".into());
            let now = Instant::now();
            j.stopped = true;
            j.check = Some((0, None));
            (self.heard, self.asked, self.back_by) = (now, now, Some(now + BACK));
        }
    }

    fn poll(&mut self, h: &Host<R>) -> Next {
        if self.moving.is_some() {
            self.follow_moves(h);
            return Next::Go;
        }
        std::thread::sleep(Duration::from_millis(10));
        if let Some(tried) = self.away {
            return self.look_for(h, tried);
        }
        if self.job.is_some() {
            return match self.follow_job(h) {
                Ok(()) => Next::Go,
                Err(e) => self.trouble(h, &e),
            };
        }
        if self.asked.elapsed() < EVERY {
            return Next::Go;
        }
        match self.look() {
            Ok(_) if self.heard.elapsed() > GONE => return self.lost(h, "it hasn't answered for 10 s. Is it still switched on?"),
            Ok(_) => self.status(h),
            Err(e) => return self.trouble(h, &e),
        }
        Next::Go
    }

    fn close(&mut self, h: &Host<R>) {
        if self.job.as_ref().is_some_and(|j| !j.stopped) {
            h.alert("The laser carries on with its job by itself. To stop it, use the laser's own Stop button.".into());
        }
    }
}

#[cfg(test)]
mod tests;
