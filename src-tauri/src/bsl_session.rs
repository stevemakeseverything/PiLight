//! A session with a BSL galvo card (any laser on it): jobs, framing, Stop and status, done as ComMarker
//! Studio does in our recording of the user's COX (2026-12-02). Packets come from `pilight_core::bsl`.
//!
//! The recording has no stop command (Studio never stopped a burn), so PiLight streams a job about
//! two seconds ahead of the laser: Stop stops sending and the laser runs out within ~2 s. The
//! laser's own emergency stop is the instant stop. Framing streams the outline loop after loop
//! until Stop.

use pilight_core::silhouette::Trace;
use std::collections::VecDeque;
use std::sync::mpsc::Receiver;
use std::sync::Arc;
use std::time::{Duration, Instant};

use pilight_core::{bsl, galvo_rotary};
use tauri::{AppHandle, Runtime};

use crate::bsl_link::BslLink;

/// The BSL plug-in's connect side: its card on raw USB, which PiLight finds itself.
pub struct ConnectBsl;
pub static CONNECT: ConnectBsl = ConnectBsl;

impl crate::connect::Connect for ConnectBsl {
    fn id(&self) -> &'static str {
        "bsl"
    }
    fn opens(&self, kind: &str, _m: &pilight_core::Machine) -> Result<bool, String> {
        Ok(kind == "usb-galvo")
    }
    fn open(&self, cx: &crate::connect::Cx, _kind: &str, _address: &str, _machine: pilight_core::Machine) -> Result<(), String> {
        let link = BslLink::open()?;
        cx.start(move |app, rx| run_bsl(app, link, rx));
        Ok(())
    }
}
use crate::feed::{job_us, Feed};
use pilight_core::plan::Job;
use crate::session::{Cmd, ConsoleMsg, Heard, HeightMsg, Host, MeasureHow, Next, Progress, Session, Status};

/// How far ahead of the laser PiLight sends, µs of moves.
const LEAD_US: u64 = 2_000_000;
/// Sending ahead pauses after this long to hear Stop: very short moves can take longer to send than to burn.
const SEND_FOR: Duration = Duration::from_millis(50);
/// After Stop, this long past the end of the moves it has, a card that still doesn't say it's done is taken to be:
/// else every later Frame and Start is refused as "busy" until the laser is connected again (issues 245 and 246).
const DONE_WAIT: Duration = Duration::from_secs(5);
/// Its answers aren't those of the cards PiLight knows, so it wouldn't understand what it's sent either.
#[cfg(not(windows))]
const STRANGE: &str = "This laser's card answers in a way PiLight doesn't know yet, so PiLight can't frame or run jobs on it. If you just switched the laser on, wait until its light says it's ready and try again.";
/// On Windows PiLight can learn it from the app that runs it (`laserlink::usbpcap`).
#[cfg(windows)]
const STRANGE: &str = "This laser's card answers in a way PiLight doesn't know yet, so PiLight can't frame or run jobs on it. If you just switched the laser on, wait until its light says it's ready and try again. To help PiLight learn this laser, choose Help > Test My Laser, then Another app.";
/// A job this long past its end without a word from the card: the user is told, once.
const LATE: Duration = Duration::from_secs(10);
/// Frame loops queued at a time.
const FRAME_LOOPS: usize = 4;

struct Run {
    frame: Option<(Vec<Trace>, Box<pilight_core::machine::Machine>)>,
    /// packet bodies still to send, with the µs of moves in each (numbered as they go)
    queue: Feed,
    end: Vec<Vec<u8>>,
    started: Instant,
    /// when this strip began (a rotary job; else the job): the card may take a moment to say it's busy
    strip_started: Instant,
    sent_us: u64,
    total_us: u64,
    stopping: bool,
    /// Stop was pressed: when to give up waiting for the card to say it's done
    give_up: Option<Instant>,
    /// the user was told that the card doesn't say it's done
    late: bool,
    /// a rotary job: the strips still to burn after this one, each with its turn first
    rotary: Option<RotaryRun>,
    /// a job that steps the focus down: the stretches still to burn after this one
    z: Option<ZRun>,
    machine: Box<pilight_core::machine::Machine>,
}

struct ZRun {
    /// each with the head's motor steps below where the job began
    rest: VecDeque<(Arc<Job>, i64)>,
    /// steps down so far, counted once the card has taken the move
    down: i64,
    steps_per_mm: f64,
    stretches: usize,
}

struct RotaryRun {
    rest: VecDeque<(Arc<Job>, i64)>,
    /// steps turned since the job began (turned back at the end), counted once the card has taken the turn: it finishes
    /// it whatever happens to the wait
    turned: i64,
    /// the rotary's steps per rotation (its speed: a turn in about 1.5 s)
    per_rotation: f64,
    strips: usize,
}

pub fn run_bsl<R: Runtime>(app: AppHandle<R>, link: BslLink, rx: Receiver<Cmd>) {
    let console = |dir: &'static str, text: String| {
        crate::session::emit(&app, "laser-console", ConsoleMsg { dir, text });
    };
    let mut link = link;
    // only read at first (see `Bsl::greet`)
    if let Err(e) = link.poll() {
        console("error", format!("The laser's USB card didn't answer: {e}"));
        crate::session::closed(&app);
        return;
    }
    // another kind of card with the same USB number (PiLight#291). Only one that answers in 12 bytes is asked in its own
    // way: a BSL card still starting up isn't sent anything new
    if link.twelve && matches!(link.short_poll(), Ok(Some(_))) {
        return crate::bsl_short_session::run(app, link, rx);
    }
    console("info", "Connected ✓ (BSL galvo card)".into());
    if link.strange {
        console("error", STRANGE.into());
    }
    console("info", "Just switched on? Wait until the laser's own light says it's ready before you frame or start.".into());
    status_ev(&app, "Idle");
    let mut s = Bsl { link, greeted: false, seq: 0, screen: 0x0a, run: None, last_poll: Instant::now(), last_prog: Instant::now(), failures: 0, goes_up: None, winding_down: None };
    crate::session::run(&app, &rx, &mut s);
}

fn status_ev<R: Runtime>(app: &AppHandle<R>, state: &str) {
    crate::session::emit(&app, "laser-status", Status { state: state.into(), has_pos: false, ..Default::default() });
}

/// Queue a set of records as packet bodies, each with the µs of moves it carries.
fn queue_records(records: &[Vec<u8>], times: Option<&[u32]>, q: &mut Feed) {
    let mut body: Vec<u8> = Vec::new();
    let mut us = 0u64;
    for (i, r) in records.iter().enumerate() {
        if !body.is_empty() && body.len() + r.len() > bsl::MAX_BODY {
            q.push(std::mem::take(&mut body), us);
            us = 0;
        }
        body.extend_from_slice(r);
        us += times.and_then(|t| t.get(i)).copied().unwrap_or(0) as u64;
    }
    if !body.is_empty() {
        q.push(body, us);
    }
}

struct Bsl {
    link: BslLink,
    /// the card has had Studio's first messages (`greet`)
    greeted: bool,
    seq: u8,
    screen: u8,
    run: Option<Run>,
    last_poll: Instant,
    last_prog: Instant,
    failures: u32,
    /// the head was seen to go up when told to (the height sensor); None: not tried on this connection
    goes_up: Option<bool>,
    /// a job is over, and the laser is told so then (`wind_down`)
    winding_down: Option<(Instant, Box<pilight_core::machine::Machine>)>,
}

impl<R: Runtime> Session<R> for Bsl {
    fn planned_job(&mut self, h: &Host<R>, job: Box<pilight_core::plan::Job>, machine: Box<pilight_core::machine::Machine>, _thickness: f64, _task_id: String) -> Next {
        if self.run.is_some() {
            h.console("error", "The laser is still busy; stop it or wait for it to finish.".into());
            return Next::Go;
        }
        if let Some(why) = machine.power_unknown() {
            h.console("error", why);
            return Next::Go;
        }
        if !self.greet(h) {
            return Next::Go;
        }
        self.wind_down();
        let job: Arc<Job> = job.into();
        // a rotary: the job in strips across the field's middle, the object turned between them
        let mut rotary = None;
        let mut z = None;
        let stepped = pilight_core::galvo_z::applies(&job, &machine);
        let mut total_us = 0u64;
        let first = if stepped && galvo_rotary::applies(&machine) {
            h.alert("PiLight can't step the focus down in a rotary job on this laser: set the layers' Focus offset and Z steps to 0, or switch the rotary off.".into());
            return Next::Go;
        } else if stepped && machine.galvo.focus_output >= 0 {
            // its Z takes the material's height, not steps of the motor
            h.alert("This laser sets its head height by itself, so PiLight can't step the focus down in a job. Set the layers' Focus offset and Z steps to 0.".into());
            return Next::Go;
        } else if stepped && machine.galvo.z_steps_per_mm <= 0.0 {
            h.alert("PiLight doesn't know how far this laser's Z motor moves, so it can't step the focus down. Set Z steps per mm in Device Settings, or set the layers' Focus offset and Z steps to 0.".into());
            return Next::Go;
        } else if stepped {
            let k = machine.galvo.z_steps_per_mm;
            let mut rest = VecDeque::new();
            let built = pilight_core::galvo_z::stretches(&job).and_then(|all| {
                for s in all {
                    total_us += job_us(&s.job, &machine)?;
                    rest.push_back((Arc::new(s.job), (s.depth * k).round() as i64));
                }
                Ok(())
            });
            if let Err(e) = built {
                h.alert(e);
                return Next::Go;
            }
            let Some((_, first_down)) = rest.front() else {
                h.console("error", "Nothing to burn.".into());
                return Next::Go;
            };
            let mut run = ZRun { stretches: rest.len(), down: 0, steps_per_mm: k, rest: VecDeque::new() };
            // a focus offset: down to the first depth before anything burns
            if let Err(e) = lower(&mut self.link, &mut self.seq, machine.galvo.z_reverse, *first_down, &mut run.down, &mut |_| {}) {
                h.alert(e);
                return Next::Go;
            }
            let (first, _) = rest.pop_front().unwrap();
            run.rest = rest;
            z = Some(run);
            first
        } else if galvo_rotary::applies(&machine) {
            let mut rest = VecDeque::new();
            for st in galvo_rotary::strips(&job, &machine) {
                match job_us(&st.job, &machine) {
                    Ok(us) => {
                        total_us += us;
                        rest.push_back((Arc::new(st.job), st.turn));
                    }
                    Err(e) => {
                        h.console("error", e);
                        return Next::Go;
                    }
                }
            }
            let Some((first, _)) = rest.pop_front() else {
                h.console("error", "Nothing to burn.".into());
                return Next::Go;
            };
            rotary = Some(RotaryRun { strips: rest.len() + 1, rest, turned: 0, per_rotation: machine.rotary.steps() });
            first
        } else {
            match job_us(&job, &machine) {
                Ok(us) => {
                    total_us = us;
                    job.clone()
                }
                Err(e) => {
                    h.console("error", e);
                    return Next::Go;
                }
            }
        };
        // the laser's moves all take time: none, nothing to burn
        if total_us == 0 {
            h.console("error", "Nothing to burn.".into());
            return Next::Go;
        }
        for p in bsl::before_job(self.screen) {
            let _ = self.link.status(&p);
        }
        let queue = Feed::of(&first, &machine);
        if let Some(rot) = &rotary {
            let per = rot.per_rotation.max(1.0);
            let turns: u64 = rot.rest.iter().map(|(_, t)| (t.unsigned_abs() as f64 * 2.0 * 1.5e6 / per) as u64 + 400_000).sum();
            total_us += turns;
            h.console("info", format!("Rotary: {} splits, turning the object between them.", rot.strips));
        }
        if let Some(z) = &z {
            total_us += z.rest.len() as u64 * (pilight_core::galvo_z::STEP_S * 1e6) as u64;
            let last = z.rest.back().map_or(z.down, |r| r.1);
            h.console("info", format!("The head goes down {:.2} mm in all, in {} steps.", last as f64 / z.steps_per_mm, z.rest.len() + (z.down > 0) as usize));
        }
        let secs = total_us as f64 / 1e6;
        let about = if secs < 10.0 { format!("{secs:.1} s") } else { format!("{secs:.0} s") };
        h.console("info", format!("Burning… (about {about}). The laser's emergency stop stops it at once; PiLight's Stop within ~2 s."));
        status_ev(h.app, "Run");
        self.run = Some(Run { frame: None, queue, end: vec![], started: Instant::now(), strip_started: Instant::now(), sent_us: 0, total_us, stopping: false, give_up: None, late: false, rotary, z, machine });
        Next::Go
    }

    fn planned_frame(&mut self, h: &Host<R>, path: Vec<(f64, f64)>, machine: Box<pilight_core::machine::Machine>, thickness: f64) {
        self.planned_shapes(h, vec![path], machine, thickness)
    }

    fn planned_shapes(&mut self, h: &Host<R>, shapes: Vec<Trace>, machine: Box<pilight_core::machine::Machine>, _thickness: f64) {
        if self.run.is_some() {
            h.console("error", "The laser is busy; stop it first.".into());
            return;
        }
        if !shapes.iter().any(|s| s.len() >= 2) {
            return;
        }
        if !self.greet(h) {
            return;
        }
        self.wind_down();
        let recs = bsl::encode_frame(&shapes, &machine, FRAME_LOOPS);
        for p in bsl::before_job(self.screen) {
            let _ = self.link.status(&p);
        }
        let mut q = Feed::default();
        queue_records(&recs.start, None, &mut q);
        queue_records(&recs.moves, Some(&recs.moves_us), &mut q);
        h.console("info", "Framing (laser off) — press Stop when you're done.".into());
        status_ev(h.app, "Run");
        self.run = Some(Run { frame: Some((shapes, machine.clone())), queue: q, end: recs.end, started: Instant::now(), strip_started: Instant::now(), sent_us: 0, total_us: 0, stopping: false, give_up: None, late: false, rotary: None, z: None, machine });
    }

    fn stop(&mut self, h: &Host<R>) {
        if let Some(r) = self.run.as_mut() {
            if !r.stopping {
                r.stopping = true;
                let left = r.sent_us.saturating_sub(r.started.elapsed().as_micros() as u64);
                r.give_up = Some(Instant::now() + Duration::from_micros(left) + DONE_WAIT);
                r.queue.clear();
                let end = if r.frame.is_some() { std::mem::take(&mut r.end) } else { bsl::after_moves(&r.machine) };
                queue_records(&end, None, &mut r.queue);
                r.frame = None;
                h.console("info", "Stopping… the laser finishes what it already has (under 2 s).".into());
            }
        }
    }

    fn realtime(&mut self, h: &Host<R>, byte: u8) {
        match byte {
            0x18 => self.stop(h),
            // no pause was ever recorded on this card
            0x21 => h.console("error", "PiLight can't pause this laser; use Stop.".into()),
            _ => {}
        }
    }

    /// A job or frame still running is stopped, and its end goes out, before the link closes (the laser runs out of
    /// moves within ~2 s). A rotary stays where it is.
    fn close(&mut self, h: &Host<R>) {
        self.stop(h);
        if let Some(r) = self.run.as_mut() {
            r.rotary = None;
        }
        let until = Instant::now() + Duration::from_secs(4);
        while self.run.is_some() && Instant::now() < until {
            if self.poll(h) == Next::Quit {
                break;
            }
        }
        // a fan kept on after a job: the laser is told now, as nobody can later
        self.wind_down();
    }

    /// Focus: the head's distance sensor, as ComMarker Studio does, or (the Mecpow X1) the material's height for the
    /// laser to set its head, as Mecpow's software does (see bsl.rs)
    fn measure(&mut self, h: &Host<R>, _x: f64, _y: f64, _bed_w: f64, _bed_h: f64, how: MeasureHow) {
        if self.run.is_some() {
            h.alert("The laser is busy; focus when it's idle.".into());
            crate::session::emit(&h.app, "xtool-height", HeightMsg { height: None, ok: false });
            return;
        }
        if !self.greet(h) {
            crate::session::emit(&h.app, "xtool-height", HeightMsg { height: None, ok: false });
            return;
        }
        if let MeasureHow::Height { height, output, max_height } = how {
            h.console("info", format!("Focusing for {height:.1} mm of material… (the head moves; the laser stays off)"));
            let r = send_height(&mut self.link, &mut self.seq, height, output, max_height);
            match &r {
                Ok(true) => h.console("info", "Focused ✓".into()),
                Ok(false) => h.alert("The laser got the material's height but didn't say when its head was done. Wait until the head stands still, and check the focus before you start a job.".into()),
                Err(e) => h.alert(e.clone()),
            }
            crate::session::emit(&h.app, "xtool-height", HeightMsg { height: None, ok: r.is_ok() });
            self.last_poll = Instant::now();
            return;
        }
        let MeasureHow::Sensor { distance: Some(target), steps } = how else {
            // Device Settings ▸ Read It Now: nothing moves
            let r = read_height(&mut self.link, &mut self.screen);
            match &r {
                Ok(d) => h.console("info", format!("The height sensor reads {d:.1} mm.")),
                Err(e) => h.alert(e.clone()),
            }
            crate::session::emit(&h.app, "xtool-height", serde_json::json!({ "height": null, "ok": r.is_ok(), "distance": r.ok() }));
            self.last_poll = Instant::now();
            return;
        };
        h.console("info", "Focusing… (the head moves; the laser stays off)".into());
        let r = self.focus(h, target, steps.filter(|k| k.is_finite() && *k != 0.0).unwrap_or(bsl::Z_STEPS_PER_MM));
        match &r {
            // shown over the app, not only in the Console: a head that doesn't move looks like a button that doesn't work
            Ok((d, true)) => h.all_clear(format!("Focused ✓ (the sensor reads {d:.1} mm)")),
            Ok((d, false)) => h.all_clear(format!("Already in focus, so the head didn't move (the sensor reads {d:.1} mm).")),
            Err(e) => h.alert(e.clone()),
        }
        crate::session::emit(&h.app, "xtool-height", HeightMsg { height: None, ok: r.is_ok() });
        self.last_poll = Instant::now();
    }

    /// Test rotation and the like: turn the rotary, laser off.
    fn rotary_turn(&mut self, h: &Host<R>, steps: i64, per_rotation: f64) {
        if self.run.is_some() {
            h.console("error", "The laser is busy; stop it first.".into());
            return;
        }
        if !self.greet(h) {
            return;
        }
        match turn(&mut self.link, &mut self.seq, steps, per_rotation, &mut 0, &mut |_| {}) {
            Ok(()) => h.console("info", format!("Turned the rotary {steps} steps.")),
            Err(e) => h.console("error", e),
        }
        self.last_poll = Instant::now();
    }

    /// The Move pane's Z buttons, as `$J=G91 G21 Z1.000 F600 K800` (K: the laser's Z steps per mm, below 0 where its lift is
    /// wired the other way round); no G-code otherwise.
    fn line(&mut self, h: &Host<R>, l: String) {
        let word = |k: char| l.split_whitespace().find_map(|w| w.strip_prefix(k).and_then(|v| v.parse::<f64>().ok())).filter(|v| v.is_finite());
        let (Some(up), Some(k), true) = (word('Z'), word('K').filter(|k| *k != 0.0), l.starts_with("$J=G91 ")) else {
            return h.console("error", format!("This laser doesn't take G-code lines ({l})."));
        };
        if self.run.is_some() {
            return h.console("error", "The laser is busy; move the head when it's idle.".into());
        }
        if !self.greet(h) {
            return;
        }
        if let Err(e) = self.move_z(h, up.clamp(-Z_JOG_MM, Z_JOG_MM), k) {
            h.alert(e);
        }
        self.last_poll = Instant::now();
    }

    fn poll(&mut self, h: &Host<R>) -> Next {
        // ---- send ahead of the laser
        let mut behind = false;
        if let Some(r) = self.run.as_mut() {
            let elapsed = r.started.elapsed().as_micros() as u64;
            let from = Instant::now();
            while r.sent_us.saturating_sub(elapsed) < LEAD_US {
                if from.elapsed() > SEND_FOR {
                    behind = true;
                    break;
                }
                if r.queue.is_empty() {
                    // framing: another few loops until Stop
                    if let Some((shapes, m)) = r.frame.as_ref() {
                        let recs = bsl::encode_frame(shapes, m, FRAME_LOOPS);
                        queue_records(&recs.moves, Some(&recs.moves_us), &mut r.queue);
                        continue;
                    }
                    break;
                }
                let (body, us) = r.queue.pop().unwrap();
                if let Err(e) = self.link.command(&bsl::packet(bump(&mut self.seq), &body)) {
                    h.console("error", format!("Lost contact with the laser: {e}"));
                    return Next::Quit;
                }
                r.sent_us += us;
            }
        }

        if self.winding_down.as_ref().is_some_and(|(t, _)| Instant::now() >= *t) {
            self.wind_down();
        }

        // ---- status
        let busy = self.run.is_some();
        if self.last_poll.elapsed() >= Duration::from_millis(if busy { 50 } else { 100 }) {
            self.last_poll = Instant::now();
            match self.link.poll() {
                Ok(st) => {
                    self.failures = 0;
                    if let Some(r) = self.run.as_mut() {
                        let all_sent = r.queue.is_empty() && r.frame.is_none();
                        let done = st.is_some_and(|s| s.done);
                        let gave_up = !done && r.give_up.is_some_and(|t| Instant::now() > t);
                        let past = r.started.elapsed().saturating_sub(Duration::from_micros(r.sent_us.max(r.total_us)));
                        if all_sent && !done && !r.stopping && !r.late && past > LATE {
                            r.late = true;
                            h.console("error", "The job should be over, but the laser hasn't said that it's done. If it isn't moving, press Stop.".into());
                        }
                        // the moves have run out: finish as Studio does
                        if all_sent && (gave_up || (done && r.strip_started.elapsed() > Duration::from_millis(150))) {
                            if gave_up {
                                h.console("error", "The laser hasn't said that it stopped. Make sure it has before you frame or start again.".into());
                            }
                            // a rotary job: the next strip, after turning the object
                            let mut heard = Heard::Nothing;
                            let next = next_strip(&mut self.link, &mut self.seq, &mut self.screen, self.run.as_mut().unwrap(), h, &mut heard)
                                .and_then(|()| next_depth(&mut self.link, &mut self.seq, &mut self.screen, self.run.as_mut().unwrap(), h, &mut heard));
                            if heard == Heard::Quit {
                                return Next::Quit;
                            }
                            if let Err(e) = next {
                                h.console("error", e);
                                if let Some(r) = self.run.as_mut() {
                                    r.stopping = true;
                                    r.give_up = Some(Instant::now() + DONE_WAIT);
                                    if let Some(rot) = r.rotary.as_mut() {
                                        rot.rest.clear();
                                    }
                                    if let Some(z) = r.z.as_mut() {
                                        z.rest.clear();
                                    }
                                }
                            } else if self.run.as_ref().is_some_and(|r| !r.queue.is_empty()) {
                                return Next::Go;
                            }
                            let r = self.run.as_ref().unwrap();
                            let stopped = r.stopping;
                            let framing = r.total_us == 0;
                            let total = r.total_us;
                            let took = r.started.elapsed().as_secs_f64();
                            let tail = [bsl::record(0x0a, 0, &[0, 0, 0, 2]), bsl::record(0, 0, &[])].concat();
                            let _ = self.link.command(&bsl::packet(bump(&mut self.seq), &tail));
                            for p in bsl::after_job(self.screen) {
                                let _ = self.link.status(&p);
                            }
                            self.screen = self.screen.wrapping_add(2);
                            // a rotary job: back to where it began
                            let (back, per) = r.rotary.as_ref().map_or((0, 1.0), |x| (-x.turned, x.per_rotation));
                            if back != 0 {
                                h.console("info", "Turning the rotary back to where the job began…".into());
                                if let Err(e) = turn(&mut self.link, &mut self.seq, back, per, &mut 0, &mut |_| {}) {
                                    h.console("error", e);
                                }
                            }
                            let down = r.z.as_ref().map_or(0.0, |z| z.down as f64 / z.steps_per_mm);
                            let m = self.run.take().unwrap().machine;
                            if !framing {
                                let wait = if m.galvo.job_output >= 0 { m.galvo.job_output_after.clamp(0.0, 600.0) } else { 0.0 };
                                self.winding_down = Some((Instant::now() + Duration::from_secs_f64(wait), m));
                                if wait == 0.0 {
                                    self.wind_down();
                                }
                            }
                            status_ev(h.app, "Idle");
                            if down > 0.0 {
                                // a move up was never recorded: PiLight doesn't guess it
                                h.alert(format!("The head is {:.2} mm lower than when the job began. Raise it with the laser's up button before the next job, then press Focus.", down));
                            }
                            if total > 0 {
                                crate::session::emit(&h.app, "laser-progress",
                                    Progress { running: false, by_time: true, estimate_s: total as f64 / 1e6, sent: 1000, acked: 1000, total: 1000, errors: 0, elapsed_s: took },
                                );
                            }
                            h.console("info", if framing { "Frame stopped.".into() } else if stopped { "Stopped.".into() } else { format!("Job finished ✓ ({took:.1} s)") });
                        }
                    }
                }
                Err(e) => {
                    self.failures += 1;
                    if self.failures >= 5 {
                        h.console("error", format!("Lost contact with the laser: {e}"));
                        return Next::Quit;
                    }
                }
            }
        }
        // ---- progress (by time, as the card doesn't say how far it is)
        if let Some(r) = self.run.as_ref() {
            if r.total_us > 0 && self.last_prog.elapsed() > Duration::from_millis(500) {
                self.last_prog = Instant::now();
                let el = r.started.elapsed().as_secs_f64();
                let share = (el / (r.total_us as f64 / 1e6).max(0.1)).min(0.99);
                let acked = (share * 1000.0) as usize;
                crate::session::emit(&h.app, "laser-progress", Progress { running: true, by_time: true, estimate_s: r.total_us as f64 / 1e6, sent: acked, acked, total: 1000, errors: 0, elapsed_s: el });
            }
        }
        if !behind {
            std::thread::sleep(Duration::from_millis(if self.run.is_some() { 2 } else { 20 }));
        }
        Next::Go
    }
}

/// Turn the rotary by motor steps and wait until it has stopped. `listen` is called while it waits; setting its flag
/// gives up waiting (the motor finishes the turn it was given: the card has no known way to halt it). `turned` gets
/// the steps as soon as the card has taken the turn, so it's right even when the wait fails.
fn turn(link: &mut BslLink, seq: &mut u8, steps: i64, per_rotation: f64, turned: &mut i64, listen: &mut dyn FnMut(&mut bool)) -> Result<(), String> {
    if steps == 0 {
        return Ok(());
    }
    for p in bsl::before_motor() {
        link.status(&p)?;
    }
    link.command(&bsl::packet(bump(seq), &bsl::rotary_turn(steps, per_rotation)))?;
    *turned += steps;
    // a full turn in about 2.5 s
    // the time at the card's top speed, which is capped (10,000 steps a second), so a rotary geared very finely
    // takes longer than 2.5 s a turn
    let turns = steps.unsigned_abs() as f64 / pilight_core::bsl::rotary_top(per_rotation) as f64 / 1.5;
    wait_idle(link, Duration::from_secs_f64(5.0 + turns * 3.0), listen).map_err(|_| "The rotary didn't finish turning in time, so PiLight stopped the job.".to_string())
}

/// A rotary job's strip has run out: end it as Studio ends a job, turn the object, and queue the next strip; after
/// the last one (or a Stop) it does nothing: the job ends as any job, then turns back. Leaves the queue empty then.
/// `heard`: a Stop or Disconnect pressed while the object turned; nothing more burns then.
fn next_strip<R: Runtime>(link: &mut BslLink, seq: &mut u8, screen: &mut u8, r: &mut Run, h: &Host<R>, heard: &mut Heard) -> Result<(), String> {
    let Some(rot) = r.rotary.as_mut() else { return Ok(()) };
    // the last strip (or a Stop): the job ends as any job, then turns back
    if r.stopping || rot.rest.is_empty() {
        return Ok(());
    }
    // close this strip as the end of a job
    let tail = [bsl::record(0x0a, 0, &[0, 0, 0, 2]), bsl::record(0, 0, &[])].concat();
    link.command(&bsl::packet(bump(seq), &tail))?;
    for p in bsl::after_job(*screen) {
        link.status(&p)?;
    }
    *screen = screen.wrapping_add(2);
    let (job, steps) = rot.rest.pop_front().unwrap();
    turn(link, seq, steps, rot.per_rotation, &mut rot.turned, &mut |give_up| {
        let before = *heard;
        heard.listen(h, "The laser is busy; stop it first.");
        if *heard == Heard::Stop && before != Heard::Stop {
            h.console("info", "Stopping… the rotary finishes this turn; nothing more burns.".into());
        }
        *give_up = *heard == Heard::Quit;
    })?;
    if *heard != Heard::Nothing {
        r.stopping = true;
        rot.rest.clear();
        return Ok(());
    }
    let n = rot.strips - rot.rest.len();
    h.console("info", format!("Split {n} of {}…", rot.strips));
    for p in bsl::before_job(*screen) {
        link.status(&p)?;
    }
    r.queue = Feed::of(&job, &r.machine);
    // send ahead from now (the turn took time the moves didn't)
    r.sent_us = r.started.elapsed().as_micros() as u64;
    r.strip_started = Instant::now();
    Ok(())
}

/// Lower the head to `to` motor steps below where the job began, and wait until it's there. `down` gets the steps as
/// soon as the card has taken the move. The move is Focus's, as recorded; only ever down. `reverse`: this laser's lift is
/// wired the other way round.
fn lower(link: &mut BslLink, seq: &mut u8, reverse: bool, to: i64, down: &mut i64, listen: &mut dyn FnMut(&mut bool)) -> Result<(), String> {
    let steps = to - *down;
    if steps <= 0 {
        return Ok(());
    }
    let n = u16::try_from(steps).map_err(|_| "That Z step is too long for one move of this laser's head, so PiLight stopped. Check Z steps per mm in Device Settings.".to_string())?;
    for p in bsl::before_motor() {
        link.status(&p)?;
    }
    link.command(&bsl::packet(bump(seq), &bsl::z_move(n as u32, reverse)))?;
    *down += steps;
    // ~2 s for the recorded 15.6 mm move
    wait_idle(link, Duration::from_secs(5 + steps as u64 / 2400), listen).map_err(|_| "The head didn't finish moving down in time, so PiLight stopped the job.".to_string())
}

/// A stretch of a job that steps the focus down has run out: end it as Studio ends a job, lower the head, and queue the
/// next. After the last one (or a Stop) it does nothing: the job ends as any job.
fn next_depth<R: Runtime>(link: &mut BslLink, seq: &mut u8, screen: &mut u8, r: &mut Run, h: &Host<R>, heard: &mut Heard) -> Result<(), String> {
    let Some(z) = r.z.as_mut() else { return Ok(()) };
    if r.stopping || z.rest.is_empty() {
        return Ok(());
    }
    let tail = [bsl::record(0x0a, 0, &[0, 0, 0, 2]), bsl::record(0, 0, &[])].concat();
    link.command(&bsl::packet(bump(seq), &tail))?;
    for p in bsl::after_job(*screen) {
        link.status(&p)?;
    }
    *screen = screen.wrapping_add(2);
    let (job, to) = z.rest.pop_front().unwrap();
    lower(link, seq, r.machine.galvo.z_reverse, to, &mut z.down, &mut |give_up| {
        let before = *heard;
        heard.listen(h, "The laser is busy; stop it first.");
        if *heard == Heard::Stop && before != Heard::Stop {
            h.console("info", "Stopping… the head finishes this step; nothing more burns.".into());
        }
        *give_up = *heard == Heard::Quit;
    })?;
    if *heard != Heard::Nothing {
        r.stopping = true;
        z.rest.clear();
        return Ok(());
    }
    h.console("info", format!("Depth {} of {}: {:.2} mm down…", z.stretches - z.rest.len(), z.stretches, z.down as f64 / z.steps_per_mm));
    for p in bsl::before_job(*screen) {
        link.status(&p)?;
    }
    r.queue = Feed::of(&job, &r.machine);
    // send ahead from now (the step took time the moves didn't)
    r.sent_us = r.started.elapsed().as_micros() as u64;
    r.strip_started = Instant::now();
    Ok(())
}

/// Read the head's distance sensor: relay the request, wait for the sensor, fetch the answer.
fn read_distance(link: &mut BslLink, n: &mut u8) -> Result<f64, String> {
    *n = n.wrapping_add(1);
    link.status(&bsl::sensor_request(*n))?;
    // Studio fetched the answer 0.2 s later
    std::thread::sleep(Duration::from_millis(200));
    for _ in 0..10 {
        *n = n.wrapping_add(1);
        let r = link.status(&bsl::sensor_fetch(*n))?;
        if let Some(d) = bsl::parse_distance(&r) {
            return Ok(d);
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Err("The height sensor didn't answer. Is the material under the left red dot?".into())
}

/// Wait until the card has finished a head move (its flag goes back to 1), at most `max`.
fn wait_idle(link: &mut BslLink, max: Duration, listen: &mut dyn FnMut(&mut bool)) -> Result<(), String> {
    let end = Instant::now() + max;
    // the flag drops to 0 while moving; give it a moment to start
    std::thread::sleep(Duration::from_millis(100));
    let mut give_up = false;
    while Instant::now() < end {
        listen(&mut give_up);
        if give_up {
            return Ok(());
        }
        if let Some(st) = link.poll()? {
            if st.done {
                return Ok(());
            }
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    Err("The head didn't finish moving in time.".into())
}

/// One press of the Z buttons goes no further than this, mm.
const Z_JOG_MM: f64 = 10.0;

impl Bsl {
    /// Tell the laser that its job is over, now: the job output off if it was kept on, then the end-of-job output high
    /// for 50 ms. A new job or frame, and a disconnect, don't wait for a fan: they do this first. Nothing when it's done.
    fn wind_down(&mut self) {
        let Some((_, m)) = self.winding_down.take() else { return };
        let g = &m.galvo;
        if g.job_output_after > 0.0 {
            if let Some(off) = bsl::output_signal(g.job_output, false) {
                let _ = self.link.status(&off);
            }
        }
        if let (Some(on), Some(off)) = (bsl::output_signal(g.end_output, true), bsl::output_signal(g.end_output, false)) {
            let _ = self.link.status(&on);
            std::thread::sleep(Duration::from_millis(50));
            let _ = self.link.status(&off);
        }
    }

    /// Move the head up (+) or down by `up` mm, laser off. The first way up on a connection is 1 mm, checked with the
    /// height sensor: how to go up is from another laser's recording (`bsl::z_move`), and down is where the material is.
    /// `k`: motor steps per mm, below 0 where the lift is wired the other way round.
    fn move_z<R: Runtime>(&mut self, h: &Host<R>, up: f64, k: f64) -> Result<(), String> {
        const TRY_MM: f64 = 1.0;
        let mut left = up;
        if up > 0.0 && self.goes_up != Some(true) {
            if self.goes_up == Some(false) {
                return Err("PiLight can't raise this laser's head. Use the laser's own up button.".into());
            }
            let from = read_height(&mut self.link, &mut self.screen)
                .map_err(|e| format!("{e} PiLight checks the first move up with the sensor, so the head hasn't moved."))?;
            let first = up.min(TRY_MM);
            self.step_z(first, k)?;
            let rose = read_distance(&mut self.link, &mut self.screen)? - from;
            if rose < -0.3 * first {
                self.goes_up = Some(false);
                return Err(format!("The head went down {:.1} mm instead of up, so PiLight won't try that again on this connection. Use the laser's own up button.", -rose));
            }
            // too small a step to tell: it's looked at again next time
            if first >= 0.5 {
                if rose.abs() < 0.25 * first {
                    return Err(format!("PiLight told the head to go {first:.1} mm up, but the height sensor says it didn't move. This laser's lift may need another command: use its own up and down buttons, and please report it."));
                }
                if rose < 0.5 * first || rose > 1.5 * first + 0.5 {
                    return Err(format!("The head moved {rose:.1} mm, not the {first:.1} mm expected, so PiLight stopped. Use the laser's own up and down buttons."));
                }
                self.goes_up = Some(true);
                h.console("info", "The head goes up as it should (checked with the height sensor).".into());
            }
            left -= first;
        }
        if left.abs() < 1e-6 { Ok(()) } else { self.step_z(left, k) }
    }

    fn step_z(&mut self, up: f64, k: f64) -> Result<(), String> {
        let steps = (up.abs() * k.abs()).round();
        if !(1.0..=200_000.0).contains(&steps) {
            return Err("That step is too small or too large for this laser. Check Z steps per mm in Device Settings.".into());
        }
        let body = bsl::z_move(steps as u32, (up > 0.0) != (k < 0.0));
        for p in bsl::before_motor() {
            self.link.status(&p)?;
        }
        self.link.command(&bsl::packet(bump(&mut self.seq), &body))?;
        wait_idle(&mut self.link, Duration::from_secs(5 + up.abs() as u64 / 3), &mut |_| {})
    }
}

/// The height sensor's reading, when it makes sense, mm.
fn read_height(link: &mut BslLink, n: &mut u8) -> Result<f64, String> {
    let d = read_distance(link, n)?;
    if bsl::FOCUS_RANGE_MM.contains(&d) {
        return Ok(d);
    }
    Err(format!("The sensor read {d:.1} mm, which can't be right. Is the material under the left red dot? (Clear material: lay paper on it.)"))
}

/// Added to why the head couldn't be raised: moving down is what Focus surely does (the user, 2026-12-29).
const FROM_ABOVE: &str = "Focus needs to start with the head above the focus height: raise it until it's too high, then press Focus again.";

/// One move up while focusing goes no further than this before the sensor is read again, mm.
const UP_MM: f64 = 10.0;

/// How far to move the head now to focus, mm (+ closer to the material, - away from it), with the sensor at `d` and the
/// lens in focus at `target`; None: it's there. `tried`: a move closer has gone as it should on this press.
fn focus_step(d: f64, target: f64, tried: bool) -> Result<Option<f64>, String> {
    let off = d - target;
    if off.abs() <= bsl::FOCUS_TOLERANCE_MM {
        return Ok(None);
    }
    if off.abs() > bsl::FOCUS_MAX_MOVE_MM {
        let (far, button) = if off > 0.0 { ("far away", "Lower the head with the laser's down button") } else { ("close", "Raise the head with the laser's up button") };
        return Err(format!("The material is {:.0} mm too {far} for one move. {button}, then press Focus again.", off.abs()));
    }
    Ok(Some(if off < 0.0 { off.max(-UP_MM) } else if tried { off } else { off.min(bsl::FOCUS_TRY_MM) }))
}

impl Bsl {
    /// Studio's first messages, then a jump to the center, before the first thing the laser is asked to do and not when
    /// connecting: they hold the `10 00 03` that also comes right before a job, and an Omni XE connected while it was still
    /// starting up went to its red light (PiLight#266). That these messages did it is a guess: its card answers them the
    /// same as when it's ready.
    fn greet<R: Runtime>(&mut self, h: &Host<R>) -> bool {
        if self.link.strange && !matches!(self.link.poll(), Ok(Some(_))) {
            h.alert(STRANGE.into());
            return false;
        }
        if self.greeted {
            return true;
        }
        let first = bsl::hello().iter().try_for_each(|p| self.link.status(p).map(drop));
        let sent = first.and_then(|()| bsl::pack(&[bsl::hello_jump()], &mut self.seq, bsl::MAX_BODY).iter().try_for_each(|p| self.link.command(p).map(drop)));
        match sent {
            Ok(()) => {
                // the jump takes 10 ms: nothing else moves before it's over
                std::thread::sleep(Duration::from_millis(30));
                self.greeted = true;
            }
            Err(e) => h.alert(format!("The laser didn't take PiLight's first command: {e}. If it was just switched on, wait until its light says it's ready, then try again.")),
        }
        self.greeted
    }

    /// Auto focus: move the head, down or up, until the sensor reads the lens's own distance. Each move is checked with
    /// the sensor before the next. Gives what the sensor reads in the end, and whether the head had to move.
    fn focus<R: Runtime>(&mut self, h: &Host<R>, target: f64, k: f64) -> Result<(f64, bool), String> {
        if !bsl::FOCUS_RANGE_MM.contains(&target) {
            return Err(format!("A focus distance of {target:.1} mm can't be right. Check it in Device Settings."));
        }
        let mut d = read_height(&mut self.link, &mut self.screen)?;
        h.console("info", format!("The sensor reads {d:.1} mm; this lens is in focus at {target:.1} mm."));
        let mut tried = false;
        // the longest way up is seven moves; the rest are for closing in
        for i in 0..10 {
            let Some(closer) = focus_step(d, target, tried)? else { return Ok((d, i > 0)) };
            if closer < 0.0 {
                // (the first way up on a connection is a short one, checked there)
                self.move_z(h, -closer, k).map_err(|e| format!("{e} {FROM_ABOVE}"))?;
            } else {
                self.step_z(-closer, k)?;
                tried = true;
            }
            let before = d;
            d = read_height(&mut self.link, &mut self.screen)?;
            // it must have gone the right way, by about the amount asked
            let (asked, moved) = (closer.abs(), (before - d) * closer.signum());
            let way = if closer > 0.0 { "closer" } else { "up" };
            if asked < 0.5 {
                continue; // too small a step to tell
            }
            if moved.abs() < asked * 0.25 {
                return Err(format!("PiLight told the head to go {asked:.1} mm {way}, but the height sensor says it didn't move. This laser's lift may need another command: use its own up and down buttons, and please report it."));
            }
            if moved < asked * 0.5 || moved > asked * 1.5 + 1.0 {
                return Err(format!("The head moved {moved:.1} mm {way}, not the {asked:.1} mm expected, so PiLight stopped. Use the laser's up and down buttons, then try again."));
            }
        }
        let off = d - target;
        if off.abs() <= bsl::FOCUS_TOLERANCE_MM * 2.0 {
            Ok((d, true))
        } else {
            Err(format!("Focus ended {off:.1} mm away from the best height. Press Focus again."))
        }
    }
}

/// How long the head may take to begin moving, and to get there (4.9 s for 10 mm, recorded).
const HEIGHT_BEGIN: Duration = Duration::from_secs(5);
const HEIGHT_DONE: Duration = Duration::from_secs(60);

/// Tell the laser the material's height, then wait while its busy input says the head is moving, as recorded from
/// Mecpow's software (bsl.rs). Ok(false): the input never said so.
fn send_height(link: &mut BslLink, seq: &mut u8, mm: f64, output: i32, max: f64) -> Result<bool, String> {
    if !mm.is_finite() || mm < 0.0 || (max > 0.0 && mm > max) {
        return Err(format!("The material's height has to be between 0 and {max:.0} mm on this laser."));
    }
    let (Some(on), Some(off)) = (bsl::output_signal(output, true), bsl::output_signal(output, false)) else {
        return Err("Set this laser's Focus output in Device Settings first.".into());
    };
    let signalled = link.status(&on);
    std::thread::sleep(Duration::from_millis(50));
    // low again, whatever happened to the first
    link.status(&off)?;
    signalled?;
    let [a, b] = bsl::before_motor();
    link.status(&a)?;
    std::thread::sleep(Duration::from_millis(10));
    link.status(&b)?;
    link.command(&bsl::packet(bump(seq), &bsl::height_steps(mm)))?;
    let (sent, mut began, mut done) = (Instant::now(), false, false);
    while sent.elapsed() < if began { HEIGHT_DONE } else { HEIGHT_BEGIN } {
        if let Some(st) = link.poll()? {
            let busy = st.inputs.is_some_and(|i| i >> bsl::HEIGHT_BUSY_INPUT & 1 == 1);
            if began && !busy {
                done = true;
                break;
            }
            began |= busy;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    link.status(&a)?;
    if began && !done {
        return Err("The laser's head didn't finish moving in time. Check that nothing is in its way.".into());
    }
    Ok(done)
}

fn bump(seq: &mut u8) -> u8 {
    *seq = if *seq >= 0x7f { 1 } else { *seq + 1 };
    *seq
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod axis_try {
    use super::*;

    /// Find which part of the card's motor record (`03 a0`, recorded only as Auto focus's Z move) turns the
    /// rotary. The record's data starts with five big-endian u16 step counts; Z's was the fifth (slot 4).
    /// No laser. PiLight must be disconnected from the laser (the card takes one program at a time):
    /// `PILIGHT_BSL_SLOT=0 PILIGHT_BSL_STEPS=400 cargo test -p pilight bsl_axis_try -- --ignored --nocapture`
    /// `PILIGHT_BSL_DATA=<24 bytes hex>` sends that data instead.
    #[test]
    #[ignore]
    fn bsl_axis_try() {
        let mut link = BslLink::open().expect("the COX's card on USB");
        let mut seq: u8 = 0;
        for p in bsl::hello() {
            link.status(&p).unwrap();
        }
        // PILIGHT_BSL_SEQ="0000:3200,0001:3200": several moves in one go (bytes 0–1 hex : steps), 2 s apart
        if let Ok(list) = std::env::var("PILIGHT_BSL_SEQ") {
            for (i, item) in list.split(',').enumerate() {
                let (head, steps) = item.split_once(':').unwrap();
                let head = u16::from_str_radix(head.trim(), 16).unwrap();
                let steps: u32 = steps.trim().parse().unwrap();
                let mut d = vec![0u8; 24];
                d[0..2].copy_from_slice(&head.to_be_bytes());
                d[2..6].copy_from_slice(&steps.to_be_bytes());
                d[10..24].copy_from_slice(&[0x07, 0xd0, 0x27, 0x10, 0xff, 0x00, 0x00, 0x19, 0x00, 0xff, 0x12, 0xc0, 0x14, 0x00]);
                for p in bsl::before_motor() {
                    link.status(&p).unwrap();
                }
                let body = [bsl::record(3, 0xa0, &d), bsl::record(0x0a, 0, &[0, 0, 0x07, 0xd0])].concat();
                link.command(&bsl::packet(bump(&mut seq), &body)).unwrap();
                let t = Instant::now();
                let done = wait_idle(&mut link, Duration::from_secs(10), &mut |_| {});
                println!("move {}: {head:04x} {steps} → {done:?} after {:.1} s", i + 1, t.elapsed().as_secs_f64());
                std::thread::sleep(Duration::from_secs(2));
            }
            return;
        }
        let st = link.poll().unwrap();
        println!("status before: {st:?}");
        let data: Vec<u8> = match std::env::var("PILIGHT_BSL_DATA") {
            Ok(h) => h.split_whitespace().map(|b| u8::from_str_radix(b, 16).unwrap()).collect(),
            Err(_) if std::env::var("PILIGHT_BSL_A").is_ok() => {
                // the rotary (A): a big-endian i32 step count at bytes 2…5 (Z's is at 6…9)
                let a: i32 = std::env::var("PILIGHT_BSL_A").unwrap().parse().unwrap();
                let mut d = vec![0u8; 24];
                d[2..6].copy_from_slice(&a.to_be_bytes());
                d[10..24].copy_from_slice(&[0x07, 0xd0, 0x27, 0x10, 0xff, 0x00, 0x00, 0x19, 0x00, 0xff, 0x12, 0xc0, 0x14, 0x00]);
                d
            }
            Err(_) => {
                let slot: usize = std::env::var("PILIGHT_BSL_SLOT").expect("PILIGHT_BSL_SLOT=0…4").parse().unwrap();
                let steps: u16 = std::env::var("PILIGHT_BSL_STEPS").unwrap_or("400".into()).parse().unwrap();
                let mut d = vec![0u8; 24];
                d[slot * 2..slot * 2 + 2].copy_from_slice(&steps.to_be_bytes());
                d[10..24].copy_from_slice(&[0x07, 0xd0, 0x27, 0x10, 0xff, 0x00, 0x00, 0x19, 0x00, 0xff, 0x12, 0xc0, 0x14, 0x00]);
                d
            }
        };
        let mut data = data;
        // PILIGHT_BSL_PATCH="0=01,14=00": change single data bytes (index = hex byte)
        if let Ok(p) = std::env::var("PILIGHT_BSL_PATCH") {
            for kv in p.split(',') {
                let (i, v) = kv.split_once('=').unwrap();
                data[i.trim().parse::<usize>().unwrap()] = u8::from_str_radix(v.trim(), 16).unwrap();
            }
        }
        assert_eq!(data.len(), 24, "24 bytes of data");
        link.status(&bsl::status_cmd(0x10, &[0, 1])).unwrap();
        link.status(&bsl::status_cmd(0x10, &[0, 3])).unwrap();
        let body = [bsl::record(3, 0xa0, &data), bsl::record(0x0a, 0, &[0, 0, 0x07, 0xd0])].concat();
        let p = bsl::packet(bump(&mut seq), &body);
        println!("sending {}", p.iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join(" "));
        let r = link.command(&p).unwrap();
        println!("answer  {}", r.iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join(" "));
        let t = Instant::now();
        let done = wait_idle(&mut link, Duration::from_secs(10), &mut |_| {});
        println!("{done:?} after {:.1} s; status {:?}", t.elapsed().as_secs_f64(), link.poll().unwrap());
    }
}
