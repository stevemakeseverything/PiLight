//! A session with the card of `pilight_core::bsl_short` (Monport GA MOPA, PiLight#291; Atomstack M4, PiLight#328): what LightBurn told it in its
//! owner's recordings, in the same order. Framing works on the laser (PiLight#331); a job hasn't run on it yet. Unlike the BSL card of the COX it has a stop
//! command, which empties its memory at once, and can pause.

use std::sync::mpsc::Receiver;
use std::sync::Arc;
use std::time::{Duration, Instant};

use pilight_core::bsl_short as card;
use pilight_core::machine::{LaserKind, Machine};
use pilight_core::plan::Job;
use pilight_core::silhouette::Trace;
use tauri::{AppHandle, Runtime};

use crate::bsl_link::BslLink;
use crate::feed::{job_us, Feed};
use crate::session::{Cmd, HeightMsg, Host, MeasureHow, Next, Progress, Session, Status};

/// How far ahead of the laser PiLight sends, µs of moves.
const LEAD_US: u64 = 2_000_000;
/// Sending ahead pauses after this long to hear Stop.
const SEND_FOR: Duration = Duration::from_millis(50);
/// A job this long past its end without a word from the card: the user is told, once.
const LATE: Duration = Duration::from_secs(10);
/// Frame loops made at a time.
const FRAME_LOOPS: usize = 4;
/// How long a card that was just switched on may take to say it's ready, after the first commands.
const WAKE: Duration = Duration::from_millis(500);
const NOT_READY: &str = "its card says it isn't ready. Switch the laser off and on, wait until it's ready, and connect again";
const BUSY: &str = "The laser is busy; stop it first.";

struct Run {
    /// a frame goes round until Stop
    frame: Option<(Vec<Trace>, Box<Machine>)>,
    queue: Feed,
    started: Instant,
    sent_us: u64,
    /// 0: a frame
    total_us: u64,
    /// the last thing it was sent
    last_sent: Instant,
    /// it said it has nothing left, twice in a row by now
    idle: u8,
    late: bool,
    /// paused since then
    held: Option<Instant>,
}

struct Short {
    link: BslLink,
    greeted: bool,
    run: Option<Run>,
    last_poll: Instant,
    last_prog: Instant,
    failures: u32,
}

/// The card has been asked how it is, and answered as this kind does.
pub fn run<R: Runtime>(app: AppHandle<R>, link: BslLink, rx: Receiver<Cmd>) {
    let h = Host { app: &app, rx: &rx };
    h.console("info", "Connected ✓ (galvo card, 12-byte kind)".into());
    h.console("info", "PiLight is new to this kind of card: an owner has framed, engraved and stopped a job with it. Start with a small job at low power on scrap, with a hand near the emergency stop.".into());
    status_ev(&app, "Idle");
    let now = Instant::now();
    let mut s = Short { link, greeted: false, run: None, last_poll: now, last_prog: now, failures: 0 };
    crate::session::run(&app, &rx, &mut s);
}

fn status_ev<R: Runtime>(app: &AppHandle<R>, state: &str) {
    crate::session::emit(app, "laser-status", Status { state: state.into(), has_pos: false, can_pause: true, ..Default::default() });
}

impl Short {
    fn tell(&self, all: &[[u8; card::REC]]) -> Result<(), String> {
        all.iter().try_for_each(|p| self.link.status(p).map(drop))
    }

    /// Until the card has nothing left to do, or `max`.
    fn settle(&mut self, max: Duration) -> Result<(), String> {
        let end = Instant::now() + max;
        loop {
            std::thread::sleep(Duration::from_millis(5));
            if self.link.short_poll()?.is_some_and(|s| s.idle) || Instant::now() > end {
                return Ok(());
            }
        }
    }

    /// The first commands make the card ready; nothing moves until it says so.
    fn wake(&mut self) -> Result<(), String> {
        let end = Instant::now() + WAKE;
        while !self.link.short_poll()?.is_some_and(|s| s.ready) {
            if Instant::now() > end {
                return Err(NOT_READY.into());
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        Ok(())
    }

    /// Ready for a job or a frame. What LightBurn sends when it connects goes out first, once.
    fn begin(&mut self, frame: bool, mopa: bool) -> Result<(), String> {
        if !self.greeted {
            self.tell(&[card::VERSION, card::STOP, card::FIRST])?;
            self.wake()?;
            self.tell(&[card::OPEN])?;
            self.link.list(&card::to_middle(1, 100))?;
            self.settle(Duration::from_millis(200))?;
            self.greeted = true;
        }
        self.tell(&[card::OPEN])?;
        self.link.list(&card::before(frame, mopa))?;
        if frame {
            self.tell(&[card::pointer(true)])?;
        } else {
            self.settle(Duration::from_millis(200))?;
        }
        self.tell(&[card::OPEN])
    }

    /// After a job's last move: the card's memory empty, the pointer off.
    fn rest(&mut self, delay: u16) -> Result<(), String> {
        self.link.list(&card::to_middle(1, delay))?;
        self.settle(Duration::from_millis(200))?;
        self.tell(&[card::STOP, card::pointer(false), card::AFTER])
    }

    /// Everything it still has is forgotten, the source goes off, and the beam goes back to the middle.
    /// `held`: the job was paused. The card carries on only once it has nothing left.
    fn halt(&mut self, held: bool) -> Result<(), String> {
        self.tell(&[card::STOP])?;
        if held {
            self.tell(&[card::RESUME])?;
        }
        self.tell(&[card::OPEN])?;
        self.link.list(&[card::source_off(), card::to_middle(4126, 0)].concat())?;
        self.settle(Duration::from_millis(300))?;
        self.rest(0)
    }

    fn fail<R: Runtime>(&mut self, h: &Host<R>, e: String) {
        // whatever it did take mustn't run on
        let _ = self.tell(&[card::STOP]);
        self.run = None;
        status_ev(h.app, "Idle");
        h.alert(format!("The laser didn't take the job: {e}"));
    }

    /// Pause a job or carry on with it (a frame is just stopped).
    fn hold<R: Runtime>(&mut self, h: &Host<R>, pause: bool) {
        let Some(r) = self.run.as_ref().filter(|r| r.frame.is_none() && r.held.is_some() != pause) else { return };
        let since = r.held;
        if let Err(e) = self.tell(&[if pause { card::PAUSE } else { card::RESUME }]) {
            return h.alert(format!("The laser didn't answer {}: {e}. Press Stop if it isn't doing what you want.", if pause { "Pause" } else { "Resume" }));
        }
        let Some(r) = self.run.as_mut() else { return };
        // the time it was held isn't the job's
        if let Some(t) = since {
            r.started += t.elapsed();
        }
        r.idle = 0;
        r.held = pause.then(Instant::now);
        status_ev(h.app, if pause { "Hold" } else { "Run" });
        h.console("info", if pause { "Paused." } else { "Carrying on." }.into());
    }

    fn start<R: Runtime>(&mut self, h: &Host<R>, frame: Option<(Vec<Trace>, Box<Machine>)>, queue: Feed, total_us: u64, mopa: bool) {
        if let Err(e) = self.begin(frame.is_some(), mopa) {
            return self.fail(h, e);
        }
        status_ev(h.app, "Run");
        let now = Instant::now();
        self.run = Some(Run { frame, queue, started: now, sent_us: 0, total_us, last_sent: now, idle: 0, late: false, held: None });
    }

    /// Keep the card about two seconds ahead. Whether there was more than fits in one go.
    fn send_ahead(&mut self) -> Result<bool, String> {
        let Some(r) = self.run.as_mut().filter(|r| r.held.is_none()) else { return Ok(false) };
        let (elapsed, from) = (r.started.elapsed().as_micros() as u64, Instant::now());
        while r.sent_us.saturating_sub(elapsed) < LEAD_US {
            if from.elapsed() > SEND_FOR {
                return Ok(true);
            }
            if r.queue.is_empty() {
                let Some((shapes, m)) = &r.frame else { break };
                let more = card::frame_bodies(shapes, m, FRAME_LOOPS, r.sent_us == 0);
                if more.is_empty() {
                    break;
                }
                more.into_iter().for_each(|(b, us)| r.queue.push(b, us));
            }
            let Some((body, us)) = r.queue.pop() else { break };
            self.link.list(&body)?;
            r.sent_us += us;
            r.last_sent = Instant::now();
            r.idle = 0;
        }
        Ok(false)
    }
}

impl<R: Runtime> Session<R> for Short {
    fn planned_job(&mut self, h: &Host<R>, job: Box<Job>, m: Box<Machine>, _thickness: f64, _task_id: String) -> Next {
        if self.run.is_some() {
            h.console("error", "The laser is still busy; stop it or wait for it to finish.".into());
            return Next::Go;
        }
        let no = if let Some(why) = card::refuses(&m) {
            Some(why.to_string())
        } else if pilight_core::galvo_rotary::applies(&m) {
            Some("PiLight can't turn a rotary on this laser's card yet. Switch the rotary off.".into())
        } else if pilight_core::galvo_z::applies(&job, &m) {
            Some("PiLight can't move the head on this laser's card yet: set the layers' Focus offset and Z steps to 0.".into())
        } else {
            m.power_unknown()
        };
        if let Some(why) = no {
            h.alert(why);
            return Next::Go;
        }
        let total_us = match job_us(&job, &m) {
            Ok(0) => {
                h.console("error", "Nothing to burn.".into());
                return Next::Go;
            }
            Ok(us) => us,
            Err(e) => {
                h.console("error", e);
                return Next::Go;
            }
        };
        let job: Arc<Job> = job.into();
        let queue = Feed::made_by(&job, &m, card::job_bodies);
        let secs = total_us as f64 / 1e6;
        h.console("info", if secs < 10.0 { format!("Burning… (about {secs:.1} s).") } else { format!("Burning… (about {secs:.0} s).") });
        self.start(h, None, queue, total_us, m.kind == LaserKind::Mopa);
        Next::Go
    }

    fn planned_frame(&mut self, h: &Host<R>, path: Vec<(f64, f64)>, m: Box<Machine>, thickness: f64) {
        self.planned_shapes(h, vec![path], m, thickness)
    }

    fn planned_shapes(&mut self, h: &Host<R>, shapes: Vec<Trace>, m: Box<Machine>, _thickness: f64) {
        if self.run.is_some() {
            return h.console("error", BUSY.into());
        }
        if !shapes.iter().any(|s| s.len() >= 2) {
            return;
        }
        h.console("info", "Framing (laser off) — press Stop when you're done.".into());
        let mopa = m.kind == LaserKind::Mopa;
        self.start(h, Some((shapes, m)), Feed::default(), 0, mopa);
    }

    fn stop(&mut self, h: &Host<R>) {
        let Some(r) = self.run.take() else { return };
        // a failed transfer once more: a Stop has to arrive
        if let Err(e) = self.halt(r.held.is_some()).or_else(|_| self.halt(r.held.is_some())) {
            h.alert(format!("The laser didn't answer Stop: {e}. Use its emergency stop."));
        }
        status_ev(h.app, "Idle");
        if r.total_us > 0 {
            finished(h, &r);
        }
        h.console("info", if r.total_us == 0 { "Frame stopped." } else { "Stopped." }.into());
    }

    fn realtime(&mut self, h: &Host<R>, byte: u8) {
        match byte {
            0x18 => self.stop(h),
            0x21 => self.hold(h, true),
            0x7e => self.hold(h, false),
            _ => {}
        }
    }

    fn measure(&mut self, h: &Host<R>, _x: f64, _y: f64, _bed_w: f64, _bed_h: f64, _how: MeasureHow) {
        h.alert("PiLight can't read the height or move the head on this laser's card yet. Focus by hand.".into());
        crate::session::emit(h.app, "xtool-height", HeightMsg { height: None, ok: false });
    }

    fn close(&mut self, h: &Host<R>) {
        self.stop(h);
    }

    fn poll(&mut self, h: &Host<R>) -> Next {
        let behind = match self.send_ahead() {
            Ok(b) => b,
            Err(e) => {
                h.console("error", format!("Lost contact with the laser: {e}"));
                return Next::Quit;
            }
        };
        if self.last_poll.elapsed() >= Duration::from_millis(if self.run.is_some() { 50 } else { 100 }) {
            self.last_poll = Instant::now();
            match self.link.short_poll() {
                Ok(st) => {
                    self.failures = 0;
                    let mut done = false;
                    if let Some(r) = self.run.as_mut().filter(|r| r.frame.is_none() && r.held.is_none() && r.queue.is_empty()) {
                        let idle = st.is_some_and(|s| s.idle) && r.last_sent.elapsed() > Duration::from_millis(100);
                        r.idle = if idle { r.idle + 1 } else { 0 };
                        done = r.idle >= 2;
                        if !done && !r.late && r.started.elapsed() > Duration::from_micros(r.sent_us.max(r.total_us)) + LATE {
                            r.late = true;
                            h.console("error", "The job should be over, but the laser hasn't said that it's done. If it isn't moving, press Stop.".into());
                        }
                    }
                    if let Some(r) = self.run.take_if(|_| done) {
                        if let Err(e) = self.rest(200) {
                            h.console("error", e);
                        }
                        status_ev(h.app, "Idle");
                        finished(h, &r);
                        h.console("info", format!("Job finished ✓ ({:.1} s)", r.started.elapsed().as_secs_f64()));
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
        // by time, as the card doesn't say how far it is
        if let Some(r) = self.run.as_ref().filter(|r| r.total_us > 0 && r.held.is_none()) {
            if self.last_prog.elapsed() > Duration::from_millis(500) {
                self.last_prog = Instant::now();
                let (el, all) = (r.started.elapsed().as_secs_f64(), r.total_us as f64 / 1e6);
                let acked = ((el / all.max(0.1)).min(0.99) * 1000.0) as usize;
                crate::session::emit(h.app, "laser-progress", Progress { running: true, by_time: true, estimate_s: all, sent: acked, acked, total: 1000, errors: 0, elapsed_s: el });
            }
        }
        if !behind {
            std::thread::sleep(Duration::from_millis(if self.run.is_some() { 2 } else { 20 }));
        }
        Next::Go
    }
}

fn finished<R: Runtime>(h: &Host<R>, r: &Run) {
    crate::session::emit(
        h.app,
        "laser-progress",
        Progress { running: false, by_time: true, estimate_s: r.total_us as f64 / 1e6, sent: 1000, acked: 1000, total: 1000, errors: 0, elapsed_s: r.started.elapsed().as_secs_f64() },
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bsl_link::{Pipe, PipeErr};
    use pilight_core::model::{Layer, Pt};
    use pilight_core::plan::{Mv, Section};
    use std::sync::mpsc::{channel, Sender};
    use std::sync::Mutex;
    use tauri::Listener;

    /// Takes what the card in the recording takes, and runs it in the same time.
    #[derive(Default)]
    struct Card {
        /// every command and record but the status polls: (1 = command, 2 = record, its number)
        told: Vec<(u8, u8)>,
        /// µs of lines run to their end
        burned: u64,
        /// when each line still to come ends, with its µs
        lines: Vec<(Instant, u64)>,
        busy_until: Option<Instant>,
        /// paused: it keeps its moves and runs none
        held: Option<Instant>,
        pointer: bool,
        source: bool,
        /// just switched on: it says so until the first commands, or for good
        fresh: bool,
        stays_fresh: bool,
        reply: Vec<u8>,
    }

    struct Wire(Arc<Mutex<Card>>);
    impl Pipe for Wire {
        fn bulk_out(&self, ep: u8, p: &[u8], _t: Duration) -> Result<(), PipeErr> {
            let mut c = self.0.lock().unwrap();
            // held: its time stands still
            let now = c.held.unwrap_or_else(Instant::now);
            c.burned += c.lines.iter().filter(|l| l.0 <= now).map(|l| l.1).sum::<u64>();
            c.lines.retain(|l| l.0 > now);
            let busy = c.busy_until.is_some_and(|t| t > now);
            if ep == 0x06 {
                if p.len() != 12 {
                    // another kind's question
                    c.reply = vec![0, 0, 0xff, 0xff, 0x80, 0, 0xaa, 5, 0, 0, 0, 0];
                    return Ok(());
                }
                if p[1] != 1 {
                    c.told.push((1, p[1]));
                }
                match p[1] {
                    5 => {
                        c.lines.clear();
                        c.busy_until = None;
                    }
                    0x25 if p[2] == 0x55 => c.held = Some(now),
                    0x25 => {
                        let by = c.held.take().map_or(Duration::ZERO, |t| t.elapsed());
                        c.lines.iter_mut().for_each(|l| l.0 += by);
                        c.busy_until = c.busy_until.map(|t| t + by);
                    }
                    0x11 => c.pointer = p[5] == 1,
                    0x0d => c.fresh = c.stays_fresh,
                    _ => {}
                }
                c.reply = vec![1, p[1], if c.fresh { 0x44 } else if busy { 0x0e } else { 0x2e }, 0, 0, 0x0f, 0xbd, 0, 0x0c, 0, 0, 0];
                return Ok(());
            }
            assert!(p.len() % 12 == 0 && p.len() <= card::MAX_BODY, "{} bytes", p.len());
            for r in p.chunks(12) {
                assert_eq!(r[0], 2);
                c.told.push((2, r[1]));
                let n = |i: usize| u16::from_be_bytes([r[i], r[i + 1]]) as u64;
                match r[1] {
                    0x80 => c.source = false,
                    0x81 => c.source = true,
                    0x41 | 0x43 => {
                        let end = c.busy_until.filter(|t| *t > now).unwrap_or(now) + Duration::from_micros(n(2) + n(10));
                        c.busy_until = Some(end);
                        if r[1] == 0x43 {
                            assert!(!c.pointer, "no line while the pointer is on");
                            c.lines.push((end, n(2)));
                        }
                    }
                    _ => {}
                }
            }
            c.reply = vec![0, 3, 0x2d, 0x4e, 0, 0x0f, 0xbd, 0, 0x0c, 0, 0, 0];
            Ok(())
        }
        fn bulk_in(&self, _ep: u8, _max: usize, _t: Duration) -> Result<Vec<u8>, PipeErr> {
            Ok(self.0.lock().unwrap().reply.clone())
        }
    }

    struct Rig {
        card: Arc<Mutex<Card>>,
        log: Arc<Mutex<Vec<String>>>,
        tx: Sender<Cmd>,
        t: std::thread::JoinHandle<()>,
        _app: tauri::App<tauri::test::MockRuntime>,
    }

    /// Connected the way the app does it: the card's kind is found out.
    fn rig() -> Rig {
        rig_on(Card::default())
    }
    fn rig_on(card: Card) -> Rig {
        let app = tauri::test::mock_app();
        let h = app.handle().clone();
        let log: Arc<Mutex<Vec<String>>> = Default::default();
        for n in ["laser-console", "laser-alert"] {
            let log = log.clone();
            h.listen_any(n, move |e| log.lock().unwrap().push(format!("{n} {}", e.payload())));
        }
        let card = Arc::new(Mutex::new(card));
        let link = BslLink::on(Box::new(Wire(card.clone())));
        let (tx, rx) = channel();
        let t = std::thread::spawn(move || crate::bsl_session::run_bsl(h, link, rx));
        let r = Rig { card, log, tx, t, _app: app };
        r.wait("12-byte kind");
        r
    }
    impl Rig {
        fn has(&self, text: &str) -> bool {
            self.log.lock().unwrap().iter().any(|l| l.contains(text))
        }
        fn wait(&self, text: &str) {
            let end = Instant::now() + Duration::from_secs(15);
            while !self.has(text) {
                assert!(Instant::now() < end, "never: {text}\n{:#?}", self.log.lock().unwrap());
                std::thread::sleep(Duration::from_millis(5));
            }
        }
        fn told(&self) -> Vec<(u8, u8)> {
            self.card.lock().unwrap().told.clone()
        }
        fn end(self) {
            let _ = self.tx.send(Cmd::Disconnect);
            self.t.join().unwrap();
        }
    }

    fn monport() -> Box<Machine> {
        let mut m = pilight_core::machine::presets().into_iter().find(|m| m.id == "commarker-cox").unwrap();
        m.kind = pilight_core::machine::LaserKind::Mopa;
        Box::new(m)
    }
    /// A line of `mm` at 100 mm/s.
    fn job(mm: f64, depth: f64) -> Box<Job> {
        let layer = Layer { frequency_khz: 20.0, pulse_ns: 200.0, ..Default::default() };
        let moves = vec![Mv { x: 20.0, y: 70.0, power: 0.0, feed: 60000.0, rapid: true }, Mv { x: 20.0 + mm, y: 70.0, power: 0.1, feed: 6000.0, rapid: false }];
        Box::new(Job { sections: vec![Section { layer, moves: moves.into(), depth, repeat: 1 }], start: Pt::new(70.0, 70.0) })
    }
    fn send(r: &Rig, j: Box<Job>, m: Box<Machine>) {
        r.tx.send(Cmd::JobV2(j, m, 0.0, String::new())).unwrap();
    }
    const SQUARE: [(f64, f64); 5] = [(60.0, 60.0), (80.0, 60.0), (80.0, 80.0), (60.0, 80.0), (60.0, 60.0)];

    /// Connecting only asks. Then the order of the recording: the first messages, the job's start, the job, its end.
    #[test]
    fn a_job_runs_in_the_order_of_the_recording() {
        let r = rig();
        std::thread::sleep(Duration::from_millis(300));
        assert!(r.told().is_empty());
        send(&r, job(20.0, 0.0), monport());
        r.wait("Job finished");
        let t = r.told();
        let start = [(1, 2), (1, 5), (1, 0x0d), (1, 4), (2, 0x41), (2, 0x42), (1, 4), (2, 0x11), (2, 0x12), (2, 0x13), (1, 4), (2, 0x81), (2, 8), (2, 0x10), (2, 6), (2, 0x10), (2, 0x41), (2, 0x43)];
        assert_eq!(t[..start.len()], start);
        let end = [(2, 0x43), (2, 0x80), (2, 0x41), (2, 0x41), (2, 0x42), (1, 5), (1, 0x11), (1, 0x71)];
        assert_eq!(t[t.len() - end.len()..], end);
        let c = r.card.lock().unwrap();
        assert!(c.burned == 200_000 && !c.source && !c.pointer, "{}", c.burned);
        drop(c);
        // the first messages only once
        send(&r, job(2.0, 0.0), monport());
        let end = Instant::now() + Duration::from_secs(10);
        while r.log.lock().unwrap().iter().filter(|l| l.contains("Job finished")).count() < 2 && Instant::now() < end {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(r.told().iter().filter(|x| **x == (1, 0x0d)).count(), 1);
        r.end();
    }

    /// Nothing has talked to it since it was switched on (PiLight#328): it's known all the same, and the first commands
    /// make it ready.
    #[test]
    fn a_card_just_switched_on_is_known_and_runs_a_job() {
        let r = rig_on(Card { fresh: true, ..Default::default() });
        assert!(r.told().is_empty());
        send(&r, job(2.0, 0.0), monport());
        r.wait("Job finished");
        assert_eq!(r.told()[..4], [(1, 2), (1, 5), (1, 0x0d), (1, 4)]);
        r.end();
    }

    #[test]
    fn a_card_that_never_gets_ready_gets_no_moves() {
        let r = rig_on(Card { fresh: true, stays_fresh: true, ..Default::default() });
        send(&r, job(2.0, 0.0), monport());
        r.wait("says it isn't ready");
        r.tx.send(Cmd::FrameShapes(vec![SQUARE.to_vec()], monport(), 0.0)).unwrap();
        std::thread::sleep(Duration::from_millis(700));
        assert!(!r.told().iter().any(|x| x.0 == 2 || *x == (1, 0x11)));
        r.end();
    }

    #[test]
    fn stop_ends_a_burn_at_once() {
        let r = rig();
        send(&r, job(100.0, 0.0), monport());
        r.wait("Burning");
        std::thread::sleep(Duration::from_millis(300));
        let at = Instant::now();
        r.tx.send(Cmd::Realtime(0x18)).unwrap();
        r.wait("Stopped.");
        assert!(at.elapsed() < Duration::from_millis(500), "{:?}", at.elapsed());
        let burned = r.card.lock().unwrap().burned;
        std::thread::sleep(Duration::from_millis(300));
        let c = r.card.lock().unwrap();
        assert!(c.burned == burned && burned < 600_000 && c.lines.is_empty() && !c.source, "{burned} {}", c.burned);
        drop(c);
        // the source goes off before the beam moves again
        let t = r.told();
        let i = t.iter().rposition(|x| *x == (2, 0x80)).unwrap();
        assert_eq!(t[i - 2..i + 2], [(1, 5), (1, 4), (2, 0x80), (2, 0x41)]);
        r.end();
    }

    /// The order of the second recording: held where it is, and it finishes in full, that much later.
    #[test]
    fn a_job_is_paused_and_carries_on() {
        let r = rig();
        send(&r, job(60.0, 0.0), monport());
        r.wait("Burning");
        std::thread::sleep(Duration::from_millis(250));
        r.tx.send(Cmd::Realtime(0x21)).unwrap();
        r.wait("Paused.");
        let at = Instant::now();
        // a second one changes nothing
        r.tx.send(Cmd::Realtime(0x21)).unwrap();
        std::thread::sleep(Duration::from_millis(900));
        assert!(!r.has("Job finished") && !r.has("Stopped"));
        let burned = r.card.lock().unwrap().burned;
        assert!(burned < 600_000, "{burned}");
        r.tx.send(Cmd::Realtime(0x7e)).unwrap();
        r.wait("Carrying on.");
        r.wait("Job finished");
        assert!(at.elapsed() > Duration::from_millis(1000));
        let t = r.told();
        assert_eq!(t.iter().filter(|x| **x == (1, 0x25)).count(), 2);
        assert_eq!(r.card.lock().unwrap().burned, 600_000);
        r.end();
    }

    /// Stopped while it's paused: everything is forgotten before the card is let go, and the next job runs.
    #[test]
    fn stop_ends_a_paused_job() {
        let r = rig();
        send(&r, job(100.0, 0.0), monport());
        r.wait("Burning");
        std::thread::sleep(Duration::from_millis(200));
        r.tx.send(Cmd::Realtime(0x21)).unwrap();
        r.wait("Paused.");
        r.tx.send(Cmd::Realtime(0x18)).unwrap();
        r.wait("Stopped.");
        let t = r.told();
        let i = t.iter().rposition(|x| *x == (1, 0x25)).unwrap();
        assert_eq!(t[i - 1..i + 3], [(1, 5), (1, 0x25), (1, 4), (2, 0x80)]);
        let c = r.card.lock().unwrap();
        assert!(c.held.is_none() && c.lines.is_empty() && !c.source && c.burned < 500_000, "{}", c.burned);
        drop(c);
        send(&r, job(2.0, 0.0), monport());
        r.wait("Job finished");
        r.end();
    }

    #[test]
    fn a_frame_goes_round_with_the_pointer_and_no_beam() {
        let r = rig();
        r.tx.send(Cmd::FrameShapes(vec![SQUARE.to_vec()], monport(), 0.0)).unwrap();
        r.wait("Framing");
        std::thread::sleep(Duration::from_millis(400));
        assert!(r.card.lock().unwrap().pointer);
        send(&r, job(2.0, 0.0), monport());
        r.wait("still busy");
        r.tx.send(Cmd::Realtime(0x18)).unwrap();
        r.wait("Frame stopped.");
        assert!(!r.card.lock().unwrap().pointer);
        assert!(!r.told().iter().any(|x| [(2, 0x43), (2, 0x81), (2, 0x10)].contains(x)));
        // a job right after it
        send(&r, job(2.0, 0.0), monport());
        r.wait("Job finished");
        r.end();
    }

    #[test]
    fn closing_stops_it() {
        let r = rig();
        send(&r, job(100.0, 0.0), monport());
        r.wait("Burning");
        std::thread::sleep(Duration::from_millis(200));
        let card = r.card.clone();
        r.end();
        let c = card.lock().unwrap();
        assert!(c.lines.is_empty() && !c.source);
    }

    #[test]
    fn says_no_before_anything_moves() {
        let r = rig();
        let mut uv = monport();
        uv.kind = pilight_core::machine::LaserKind::Uv;
        send(&r, job(2.0, 0.0), uv);
        r.wait("only knows how to run a fiber");
        let mut lift = monport();
        lift.z_axis = true;
        send(&r, job(2.0, 0.5), lift);
        r.wait("can't move the head");
        let mut rot = monport();
        rot.rotary.enabled = true;
        send(&r, job(2.0, 0.0), rot);
        r.wait("can't turn a rotary");
        assert!(r.told().is_empty());
        r.end();
    }
}
