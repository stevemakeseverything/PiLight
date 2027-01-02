//! WeCreat's Lumos lasers. Wi-Fi: WeCreat's own way (`crate::wecreat`): a frame or job goes up as a file, and the laser says
//! how it's doing when asked. USB: G-code line by line (`stream`).
//!
//! Stop ends a job that runs or is paused (from a recording, 2026-12-24). One that still waits for the laser's button can't
//! be taken back, as far as PiLight knows: Stop then ends it as soon as it starts. Not yet run on a real laser.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::channel;
use std::sync::Arc;

use super::*;
use crate::connect::{stream, Connect, Cx};
use crate::wecreat::{Wecreat, FINISHED, FRAMING, HELD, IDLE, RUNNING};

pub struct WecreatConnect;
pub static WECREAT_CONNECT: WecreatConnect = WecreatConnect;

impl Connect for WecreatConnect {
    fn id(&self) -> &'static str {
        "wecreat"
    }
    fn opens(&self, kind: &str, _m: &Machine) -> Result<bool, String> {
        Ok(matches!(kind, "wecreat" | "serial"))
    }
    fn open(&self, cx: &Cx, kind: &str, address: &str, machine: Machine) -> Result<(), String> {
        if kind == "serial" {
            return stream(cx, kind, address, machine, Flow::grbl());
        }
        let client = Wecreat::new(address);
        let info = client.info().map_err(|e| format!("No WeCreat laser answered at {}: {e}", client.host))?;
        let state = client.status().map_err(|e| format!("The WeCreat laser at {} didn't say how it's doing: {e}", client.host))?;
        cx.start(move |app, rx| {
            let name = if info.name.is_empty() { "the WeCreat laser" } else { &info.name };
            emit(&app, "laser-console", ConsoleMsg { dir: "info", text: format!("Connected to {name} ({}, firmware {}) at {}.", info.model, info.firmware, client.host) });
            let mut s = Lumos::new(client, state, ASK_EVERY);
            super::run(&app, &rx, &mut s);
        });
        Ok(())
    }
}

/// How often the laser is asked how it's doing.
const ASK_EVERY: Duration = Duration::from_secs(1);
/// No answer to this many questions in a row: it's gone.
const LOST_AFTER: u32 = 6;

/// Still at it this long after Stop: say so.
const STOPS_WITHIN: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 5 });

enum Job {
    None,
    /// the laser has it and waits for its button (the user, 2026-12-24); the same button pauses it. `fresh`: it has said "idle" since, so a "finished" isn't the last job's;
    /// `stop`: Stop was pressed, so it's ended as soon as it starts
    Sent { est_ms: u64, fresh: bool, stop: bool },
    /// `ran`: how long, up to the last pause; `since`: when it last started (None while paused)
    Running { est_ms: u64, ran: Duration, since: Option<Instant> },
}

struct Lumos {
    client: Wecreat,
    state: i64,
    job: Job,
    /// a frame PiLight started is going round
    framing: bool,
    /// when it was asked, and what it said
    answers: Receiver<(Instant, Result<i64, String>)>,
    /// when PiLight last told it something: an answer to an earlier question is out of date
    told: Instant,
    /// when Stop ended a job, until the laser says it's idle
    stopped: Option<Instant>,
    missed: u32,
    last_progress: Instant,
    done: Arc<AtomicBool>,
}

impl Drop for Lumos {
    fn drop(&mut self) {
        self.done.store(true, Ordering::Relaxed);
    }
}

impl Lumos {
    fn new(client: Wecreat, state: i64, every: Duration) -> Lumos {
        let (tx, answers) = channel();
        let done = Arc::new(AtomicBool::new(false));
        // asked on a thread of its own, so a slow answer never holds up Pause or Stop
        let (c, d) = (client.clone(), done.clone());
        std::thread::spawn(move || {
            while !d.load(Ordering::Relaxed) {
                let asked = Instant::now();
                if tx.send((asked, c.status())).is_err() {
                    return;
                }
                std::thread::sleep(every);
            }
        });
        Lumos { client, state, job: Job::None, framing: false, answers, told: Instant::now(), stopped: None, missed: 0, last_progress: Instant::now(), done }
    }

    fn say_status<R: Runtime>(&self, h: &Host<R>) {
        let state = match self.state {
            HELD => "Hold",
            RUNNING | FRAMING => "Run",
            _ => "Idle",
        };
        emit(h.app, "laser-status", Status { state: state.into(), ..Default::default() });
    }

    fn progress<R: Runtime>(&mut self, h: &Host<R>, running: bool, finished: bool) {
        let Job::Running { est_ms, ran, since } = &self.job else { return };
        let ran = *ran + since.map_or(Duration::ZERO, |t| t.elapsed());
        let est = (*est_ms).max(1) as usize;
        // it doesn't say how far it is: by time, and never "done" before it says so
        let acked = if finished { est } else { (ran.as_millis() as usize).min(est - 1) };
        emit(h.app, "laser-progress", Progress { running, by_time: true, estimate_s: *est_ms as f64 / 1000.0, sent: est, acked, total: est, elapsed_s: ran.as_secs_f64(), ..Default::default() });
        self.last_progress = Instant::now();
    }

    fn end_job<R: Runtime>(&mut self, h: &Host<R>, finished: bool) {
        if let Job::Running { ran, since, .. } = &self.job {
            let ran = *ran + since.map_or(Duration::ZERO, |t| t.elapsed());
            h.console("info", if finished { format!("Job complete in {:.1} s.", ran.as_secs_f64()) } else { "The laser ended the job.".into() });
        }
        self.progress(h, false, finished);
        self.job = Job::None;
    }

    fn on_state<R: Runtime>(&mut self, h: &Host<R>, state: i64) {
        let was = std::mem::replace(&mut self.state, state);
        if was != state {
            crate::connlog::line("←", &format!("laser status {was} → {state}"));
        }
        self.say_status(h);
        if let Some(t) = self.stopped {
            if state != RUNNING && state != HELD {
                self.stopped = None;
            } else if t.elapsed() > STOPS_WITHIN {
                self.stopped = None;
                h.alert("The laser took Stop but still has the job going. Turn it off at the laser.".into());
            }
        }
        match (&mut self.job, state) {
            (Job::Sent { fresh, .. }, IDLE) if was != HELD => *fresh = true,
            (Job::Sent { .. }, IDLE) => {
                h.console("info", "The laser dropped the job without running it.".into());
                self.job = Job::None;
            }
            (Job::Sent { .. }, HELD) if was != HELD => {
                h.console("info", "The laser is holding the job. Check its cover, then press its button or Resume.".into());
            }
            (Job::Sent { est_ms, stop, .. }, RUNNING) => {
                let (est_ms, stop) = (*est_ms, *stop);
                h.console("info", "The job is running.".into());
                self.job = Job::Running { est_ms, ran: Duration::ZERO, since: Some(Instant::now()) };
                self.progress(h, true, false);
                if stop {
                    self.cancel(h);
                }
            }
            // too short to be seen running
            (Job::Sent { est_ms, fresh: true, .. }, FINISHED) => {
                let est_ms = *est_ms;
                self.job = Job::Running { est_ms, ran: Duration::from_millis(est_ms), since: None };
                self.progress(h, true, false);
                self.end_job(h, true);
            }
            (Job::Running { ran, since, .. }, HELD) => {
                if let Some(t) = since.take() {
                    *ran += t.elapsed();
                    h.console("info", "The job is paused.".into());
                }
            }
            (Job::Running { since, .. }, RUNNING) if since.is_none() => {
                *since = Some(Instant::now());
                h.console("info", "The job is running again.".into());
            }
            (Job::Running { .. }, FINISHED) => self.end_job(h, true),
            (Job::Running { .. }, IDLE) => self.end_job(h, false),
            _ => {}
        }
    }

    /// Pause; whether the laser took it.
    fn pause<R: Runtime>(&mut self, h: &Host<R>) -> bool {
        // once more if the first got lost: a beam may be on
        match self.client.pause().or_else(|_| self.client.pause()) {
            Ok(()) => {
                self.told = Instant::now();
                self.on_state(h, HELD);
                true
            }
            Err(e) => {
                h.alert(format!("Pause didn't reach the laser: turn it off at the laser if the job has to stop. ({e})"));
                false
            }
        }
    }

    /// End the job for good.
    fn cancel<R: Runtime>(&mut self, h: &Host<R>) {
        // once more if the first got lost: a beam may be on
        match self.client.cancel().or_else(|_| self.client.cancel()) {
            Ok(()) => {
                self.told = Instant::now();
                self.stopped = Some(self.told);
                self.progress(h, false, false);
                self.job = Job::None;
                self.state = IDLE;
                self.say_status(h);
                h.console("info", "Stopped: the laser dropped the job.".into());
            }
            // a pause at least turns the beam off
            Err(e) => match self.client.pause() {
                Ok(()) => {
                    self.told = Instant::now();
                    self.on_state(h, HELD);
                    h.alert(format!("The laser didn't take Stop, so PiLight paused the job. Press Stop again, or turn the laser off to drop it. ({e})"));
                }
                Err(_) => h.alert(format!("Stop didn't reach the laser: turn it off at the laser. ({e})")),
            },
        }
    }

    fn end_frame<R: Runtime>(&mut self, h: &Host<R>) {
        self.framing = false;
        match self.client.stop_frame() {
            Ok(()) => {
                let _ = self.client.light(true);
                self.told = Instant::now();
                self.on_state(h, IDLE);
            }
            Err(e) => h.console("error", format!("Could not stop the frame: {e}")),
        }
    }

    /// Why the laser can't take a frame or a job now.
    fn busy(&self) -> Option<String> {
        match (&self.job, self.state) {
            (Job::Sent { .. }, _) => Some("The laser already has a job. Press the button on the laser to start it, or turn the laser off and on to drop it, then connect again.".into()),
            (_, HELD) if !self.framing => Some("A job is paused on the laser. Press Stop to end it first.".into()),
            (Job::Running { .. }, _) | (_, RUNNING) => Some("The laser is still running a job.".into()),
            _ => None,
        }
    }

    fn send_frame<R: Runtime>(&mut self, h: &Host<R>, paths: &[Vec<(f64, f64)>], m: &Machine) {
        let sent = self.busy().map_or(Ok(()), Err).and_then(|_| {
            let g = pilight_core::wecreat::frame_gcode(paths, m)?;
            self.client.stop_frame()?;
            self.client.light(false)?;
            let md5 = self.client.upload("framing", g.as_bytes(), &mut |_| {})?;
            self.client.start_frame(&md5)
        });
        match sent {
            Ok(()) => {
                self.framing = true;
                self.told = Instant::now();
                h.console("info", "Framing with the red light, until you press Stop.".into());
                self.on_state(h, FRAMING);
            }
            Err(e) => h.console("error", format!("Could not frame: {e}")),
        }
    }

    /// Put the job on the laser. `Ok(false)`: Stop or Disconnect came first, and the laser wasn't told to take it.
    fn send_job<R: Runtime>(&mut self, h: &Host<R>, file: &[u8], heard: &mut Heard, told: &mut super::Sending<R>) -> Result<bool, String> {
        self.client.stop_frame()?;
        self.framing = false;
        match self.client.error()? {
            0 => {}
            e => return Err(format!("the laser reports a problem (number {e}). Clear it on the laser first")),
        }
        self.client.light(true)?;
        let md5 = self.client.upload("printing", file, &mut |n| told.sent(n))?;
        heard.listen(h, "The job is on its way to the laser.");
        if *heard != Heard::Nothing {
            return Ok(false);
        }
        self.client.take_job(&md5)?;
        Ok(true)
    }
}

impl<R: Runtime> Session<R> for Lumos {
    fn line(&mut self, h: &Host<R>, _l: String) {
        h.console("error", "This connection (WeCreat's own, on Wi-Fi) doesn't take typed G-code.".into());
    }

    fn planned_frame(&mut self, h: &Host<R>, path: Vec<(f64, f64)>, m: Box<Machine>, _thickness: f64) {
        self.send_frame(h, &[path], &m);
    }

    fn planned_shapes(&mut self, h: &Host<R>, shapes: Vec<Trace>, m: Box<Machine>, _thickness: f64) {
        self.send_frame(h, &shapes, &m);
    }

    fn planned_job(&mut self, h: &Host<R>, job: Box<pilight_core::plan::Job>, m: Box<Machine>, thickness: f64, _task: String) -> Next {
        let ctx = pilight_core::plugin::JobCtx { thickness, ..Default::default() };
        let file = self.busy().map_or(Ok(()), Err).and_then(|_| pilight_core::plugin::plugin_for(&m).job_file(&job, &m, &ctx));
        let file = match file {
            Ok(pilight_core::plugin::JobFile::Upload(b)) => b,
            Ok(_) => return Next::Go,
            Err(e) => {
                upload_event(h.app, "failed", 0);
                h.console("error", e);
                return Next::Go;
            }
        };
        h.console("info", format!("Sending the job ({:.1} KB)…", file.len() as f64 / 1024.0));
        let mut told = super::Sending::begin(h.app, file.len());
        let mut heard = Heard::Nothing;
        let sent = self.send_job(h, &file, &mut heard, &mut told);
        upload_event(h.app, if matches!(sent, Ok(true)) { "done" } else { "failed" }, 0);
        let est_ms = pilight_core::wecreat::estimate_ms(&job);
        match sent {
            Ok(true) => {
                h.console("info", "The laser has the job ✓ Press the button on the laser to start it.".into());
                self.job = Job::Sent { est_ms, fresh: false, stop: false };
                self.told = Instant::now();
            }
            Ok(false) => h.console("info", "Stopped: the laser wasn't given the job.".into()),
            Err(e) => h.console("error", format!("Could not send the job: {e}")),
        }
        if heard == Heard::Quit { Next::Quit } else { Next::Go }
    }

    fn realtime(&mut self, h: &Host<R>, b: u8) {
        match b {
            b'!' => {
                self.pause(h);
            }
            b'~' => match self.client.carry_on() {
                // the laser says when it runs
                Ok(()) => {
                    self.told = Instant::now();
                    if let Job::Sent { stop, .. } = &mut self.job {
                        *stop = false;
                    }
                }
                Err(e) => h.console("error", format!("Resume didn't reach the laser: {e}")),
            },
            _ => {}
        }
    }

    fn stop(&mut self, h: &Host<R>) {
        if self.framing || self.state == FRAMING {
            return self.end_frame(h);
        }
        if let (Job::Sent { stop, .. }, true) = (&mut self.job, self.state != RUNNING && self.state != HELD) {
            *stop = true;
            return h.alert("The laser already has the job, and PiLight can't take it back before it starts. Don't press the laser's button: if the job starts, PiLight stops it. To drop it, turn the laser off and on.".into());
        }
        // one it already had when PiLight connected too
        if matches!(self.state, RUNNING | HELD) || !matches!(self.job, Job::None) {
            self.cancel(h);
        }
    }

    fn poll(&mut self, h: &Host<R>) -> Next {
        match self.answers.recv_timeout(Duration::from_millis(30)) {
            Ok((asked, Ok(s))) => {
                self.missed = 0;
                if asked > self.told {
                    self.on_state(h, s);
                }
            }
            Ok((_, Err(e))) => {
                self.missed += 1;
                if self.missed >= LOST_AFTER {
                    h.console("error", format!("The laser stopped answering: {e}"));
                    return Next::Quit;
                }
            }
            Err(_) => {}
        }
        if self.last_progress.elapsed() > Duration::from_millis(500) {
            self.progress(h, true, false);
        }
        Next::Go
    }

    fn close(&mut self, h: &Host<R>) {
        if self.framing {
            self.end_frame(h);
        }
        match self.job {
            Job::Sent { .. } => h.alert("The laser still has the job, and its button may start it. Turn the laser off and on to drop it.".into()),
            Job::Running { .. } => h.alert("The job is still on the laser and may be running. To stop it, connect again and press Stop, or turn the laser off.".into()),
            Job::None => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wecreat::fake;
    use std::sync::mpsc::Sender;
    use std::sync::Mutex;
    use tauri::{test::MockRuntime, Listener};

    struct Bench {
        _app: tauri::App<MockRuntime>,
        laser: fake::Shared,
        tx: Sender<Cmd>,
        log: Arc<Mutex<Vec<String>>>,
        thread: std::thread::JoinHandle<()>,
    }

    fn lumos() -> Box<Machine> {
        serde_json::from_str(r#"{"controller":"grbl","family":"wecreat","kind":"fiber","motion":"galvo","origin":"rearLeft","bedW":116,"bedH":116,"sMax":1000}"#).unwrap()
    }

    impl Bench {
        fn new() -> Bench {
            let (ports, laser) = fake::start();
            let app = tauri::test::mock_app();
            let log = Arc::new(Mutex::new(Vec::new()));
            for name in ["laser-console", "laser-alert", "laser-closed", "laser-status", "laser-progress"] {
                let log = log.clone();
                app.listen_any(name, move |e| log.lock().unwrap().push(format!("{name} {}", e.payload())));
            }
            let (tx, rx) = channel();
            let h = app.handle().clone();
            let thread = std::thread::spawn(move || {
                let mut s = Lumos::new(Wecreat::at(ports), IDLE, Duration::from_millis(20));
                crate::session::run(&h, &rx, &mut s)
            });
            Bench { _app: app, laser, tx, log, thread }
        }
        fn count(&self, event: &str, text: &str) -> usize {
            self.log.lock().unwrap().iter().filter(|l| l.starts_with(event) && l.contains(text)).count()
        }
        fn hears(&self, event: &str, text: &str) {
            let end = Instant::now() + Duration::from_secs(8);
            while self.count(event, text) == 0 {
                assert!(Instant::now() < end, "never heard {event} {text:?}: {:#?}", self.log.lock().unwrap());
                std::thread::sleep(Duration::from_millis(5));
            }
        }
        fn goes(&self, status: i64) {
            // long enough to be asked a few times
            std::thread::sleep(Duration::from_millis(120));
            self.laser.lock().unwrap().status = status;
            std::thread::sleep(Duration::from_millis(120));
        }
        fn start_job(&self) {
            let mv = |x, power, rapid| pilight_core::plan::Mv { x, y: 20.0, power, feed: 3000.0, rapid };
            let section = pilight_core::plan::Section { layer: Default::default(), moves: vec![mv(20.0, 0.0, true), mv(60.0, 0.5, false)].into(), depth: 0.0, repeat: 1 };
            let job = pilight_core::plan::Job { sections: vec![section], ..Default::default() };
            self.tx.send(Cmd::JobV2(Box::new(job), lumos(), 0.0, String::new())).unwrap();
        }
        fn asked(&self) -> Vec<String> {
            self.laser.lock().unwrap().asked.clone()
        }
        fn leave(self) -> String {
            let _ = self.tx.send(Cmd::Disconnect);
            self.thread.join().unwrap();
            let log = self.log.lock().unwrap().join("\n");
            log
        }
    }

    const SENT: [&str; 3] = ["lumos/dev/framing_preview_stop", "device/light/status", "process/fileupload_via_ftp"];

    #[test]
    fn a_job_goes_up_runs_pauses_and_finishes() {
        let b = Bench::new();
        b.start_job();
        b.hears("laser-console", "The laser has the job");
        assert_eq!(b.asked(), SENT);
        let file = String::from_utf8(b.laser.lock().unwrap().files["printing"].clone()).unwrap();
        assert!(file.starts_with(";wecreat") && file.contains("G1X60Y20S500F3000"), "{file}");
        b.goes(RUNNING);
        b.hears("laser-console", "The job is running.");
        b.hears("laser-progress", "\"running\":true");
        b.tx.send(Cmd::Realtime(b'!')).unwrap();
        b.hears("laser-console", "The job is paused.");
        b.hears("laser-status", "Hold");
        b.tx.send(Cmd::Realtime(b'~')).unwrap();
        b.hears("laser-console", "The job is running again.");
        b.goes(FINISHED);
        b.hears("laser-console", "Job complete");
        assert_eq!(b.asked()[3..], ["process/control?action=0", "process/control?action=3"]);
        // and the next one goes, though the laser still says "finished"
        b.start_job();
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(b.count("laser-console", "The laser has the job"), 2);
        assert_eq!(b.count("laser-console", "Job complete"), 1, "the last job's end isn't this one's");
        b.goes(FINISHED);
        assert_eq!(b.count("laser-console", "Job complete"), 2, "too short to be seen running");
        assert!(!b.leave().contains("laser-alert"));
    }

    const CANCEL: &str = "process/control?action=2";

    #[test]
    fn stop_ends_a_running_and_a_paused_job() {
        let b = Bench::new();
        for paused in [false, true] {
            let from = b.asked().len();
            b.start_job();
            std::thread::sleep(Duration::from_millis(300));
            b.goes(RUNNING);
            if paused {
                b.tx.send(Cmd::Realtime(b'!')).unwrap();
                b.hears("laser-console", "The job is paused.");
            }
            b.tx.send(Cmd::Stop).unwrap();
            std::thread::sleep(Duration::from_millis(200));
            assert_eq!(b.count("laser-console", "Stopped: the laser dropped the job."), 1 + paused as usize);
            assert_eq!(b.asked()[from..].last().unwrap(), CANCEL);
            assert_eq!(b.laser.lock().unwrap().status, IDLE);
        }
        // long enough for a wrong alarm to be raised
        std::thread::sleep(STOPS_WITHIN + Duration::from_millis(200));
        assert_eq!(b.count("laser-console", "The laser ended the job."), 0, "said once");
        let log = b.leave();
        assert!(!log.contains("laser-alert") && !log.contains("Job complete"), "{log}");
    }

    #[test]
    fn stop_before_it_starts_ends_it_when_it_does() {
        let b = Bench::new();
        b.start_job();
        b.hears("laser-console", "The laser has the job");
        b.tx.send(Cmd::Stop).unwrap();
        b.hears("laser-alert", "can't take it back");
        assert_eq!(b.asked().len(), 3, "nothing it doesn't know is sent");
        b.goes(RUNNING);
        b.hears("laser-console", "Stopped: the laser dropped the job.");
        assert_eq!(b.asked()[3..], [CANCEL]);
        b.leave();
    }

    #[test]
    fn stop_ends_a_job_that_was_there_before() {
        let b = Bench::new();
        b.goes(HELD);
        b.start_job();
        b.hears("laser-console", "A job is paused on the laser");
        b.tx.send(Cmd::Stop).unwrap();
        b.hears("laser-console", "Stopped: the laser dropped the job.");
        assert_eq!(b.asked(), [CANCEL]);
        b.leave();
    }

    #[test]
    fn a_stop_that_fails_is_an_alert() {
        let b = Bench::new();
        b.start_job();
        b.hears("laser-console", "The laser has the job");
        b.goes(RUNNING);
        b.laser.lock().unwrap().refuse = Some("control");
        b.tx.send(Cmd::Stop).unwrap();
        b.hears("laser-alert", "Stop didn't reach the laser");
        assert_eq!(b.asked()[3..], [CANCEL, CANCEL, "process/control?action=0"], "tried twice, then a pause");
        // only the cancel refused: the pause holds it, and Stop can be pressed again
        b.laser.lock().unwrap().refuse = Some("action=2");
        b.tx.send(Cmd::Stop).unwrap();
        b.hears("laser-alert", "paused the job");
        assert_eq!(b.laser.lock().unwrap().status, HELD);
        b.laser.lock().unwrap().refuse = None;
        b.tx.send(Cmd::Stop).unwrap();
        b.hears("laser-console", "Stopped: the laser dropped the job.");
        b.leave();
    }

    #[test]
    fn a_laser_that_runs_on_after_stop_is_an_alert() {
        let b = Bench::new();
        b.laser.lock().unwrap().deaf = true;
        b.start_job();
        b.hears("laser-console", "The laser has the job");
        b.goes(RUNNING);
        b.tx.send(Cmd::Stop).unwrap();
        b.hears("laser-alert", "still has the job going");
        b.leave();
    }

    #[test]
    fn a_held_job_goes_on_with_resume() {
        let b = Bench::new();
        b.start_job();
        b.hears("laser-console", "The laser has the job");
        b.goes(HELD);
        b.hears("laser-console", "holding the job");
        b.tx.send(Cmd::Realtime(b'~')).unwrap();
        b.hears("laser-console", "The job is running.");
        b.goes(IDLE);
        b.hears("laser-console", "The laser ended the job.");
        b.leave();
    }

    #[test]
    fn frames_until_stop() {
        let b = Bench::new();
        let sq = vec![(20.0, 20.0), (60.0, 20.0), (60.0, 60.0), (20.0, 20.0)];
        b.tx.send(Cmd::FrameShapes(vec![sq.clone(), sq.clone()], lumos(), 0.0)).unwrap();
        b.hears("laser-console", "Framing with the red light");
        b.hears("laser-status", "Run");
        b.tx.send(Cmd::Stop).unwrap();
        b.goes(IDLE);
        let frame = ["lumos/dev/framing_preview_stop", "device/light/status", "lumos/dev/framing_preview_start"];
        assert_eq!(b.asked(), [&frame[..], &frame[..2]].concat());
        // leaving ends a frame too
        b.tx.send(Cmd::FrameV2(sq, lumos(), 0.0)).unwrap();
        std::thread::sleep(Duration::from_millis(400));
        let laser = b.laser.clone();
        assert_eq!(laser.lock().unwrap().status, FRAMING);
        let log = b.leave();
        assert_eq!(laser.lock().unwrap().status, IDLE);
        assert!(!log.contains("laser-alert"), "{log}");
    }

    #[test]
    fn a_problem_on_the_laser_holds_the_job_back() {
        let b = Bench::new();
        b.laser.lock().unwrap().error = 12;
        b.start_job();
        b.hears("laser-console", "reports a problem (number 12)");
        assert!(!b.asked().contains(&SENT[2].to_string()));
        b.leave();
    }

    #[test]
    fn losing_the_laser_with_a_job_on_it_is_an_alert() {
        let b = Bench::new();
        b.start_job();
        b.hears("laser-console", "The laser has the job");
        b.goes(RUNNING);
        b.laser.lock().unwrap().gone = true;
        b.hears("laser-closed", "");
        b.hears("laser-alert", "may be running");
        b.leave();
    }
}
