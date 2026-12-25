//! The Smoothieware session on the stand-in board (`grbl_sim::smoothie`), as the app runs it.

use super::*;
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use tauri::test::MockRuntime;
use tauri::Listener;

type Board = Arc<Mutex<grbl_sim::smoothie::Smoothie>>;
type Log = Arc<Mutex<Vec<(String, String)>>>;

struct Wire {
    board: Board,
    last: Instant,
}
impl Link for Wire {
    fn describe(&self) -> String {
        "stand-in".into()
    }
    fn write_all(&mut self, b: &[u8]) -> std::io::Result<()> {
        self.board.lock().unwrap().feed_bytes(b);
        Ok(())
    }
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let mut l = self.board.lock().unwrap();
        l.tick(self.last.elapsed().as_secs_f64());
        self.last = Instant::now();
        let out = l.take_output();
        drop(l);
        buf[..out.len()].copy_from_slice(out.as_bytes());
        if out.is_empty() {
            std::thread::sleep(Duration::from_millis(1));
        }
        Ok(out.len())
    }
}

struct Run {
    board: Board,
    log: Log,
    tx: Sender<Cmd>,
    thread: std::thread::JoinHandle<()>,
    _app: tauri::App<MockRuntime>,
}

fn start(grbl_mode: bool) -> Run {
    let app = tauri::test::mock_app();
    let log: Log = Default::default();
    for n in ["laser-console", "laser-progress", "laser-status", "laser-alert"] {
        let log = log.clone();
        app.handle().listen_any(n, move |e| log.lock().unwrap().push((n.to_string(), e.payload().to_string())));
    }
    let board = Arc::new(Mutex::new(grbl_sim::smoothie::Smoothie::new(grbl_mode)));
    let machine = Machine { bed_w: 300.0, bed_h: 200.0, max_rate: 6000.0, s_max: 1000.0, family: "smoothie".into(), ..Default::default() };
    let (tx, rx) = channel();
    let wire = Box::new(Wire { board: board.clone(), last: Instant::now() });
    let h = app.handle().clone();
    let thread = std::thread::spawn(move || run_smoothie(h, wire, machine, rx));
    let r = Run { board, log, tx, thread, _app: app };
    r.wait("connected", |r| r.said("laser-status", "\"hasPos\":true"));
    r
}

impl Run {
    fn said(&self, name: &str, text: &str) -> bool {
        self.log.lock().unwrap().iter().any(|(n, p)| n == name && p.contains(text))
    }
    fn state(&self) -> String {
        let log = self.log.lock().unwrap();
        let p = &log.iter().rev().find(|(n, _)| n == "laser-status").unwrap().1;
        serde_json::from_str::<serde_json::Value>(p).unwrap()["data"]["state"].as_str().unwrap().to_string()
    }
    fn wait(&self, what: &str, ok: impl Fn(&Run) -> bool) {
        let end = Instant::now() + Duration::from_secs(20);
        while !ok(self) {
            assert!(Instant::now() < end, "waited for: {what}\n{:#?}", self.log.lock().unwrap().iter().filter(|e| e.0 != "laser-status" && e.0 != "laser-progress").collect::<Vec<_>>());
            std::thread::sleep(Duration::from_millis(5));
        }
    }
    fn job(&self, lines: &[&str]) {
        self.tx.send(Cmd::Job(lines.iter().map(|s| s.to_string()).collect())).unwrap();
    }
    fn line(&self, l: &str) {
        self.tx.send(Cmd::Line(l.into())).unwrap();
    }
    fn burned(&self) -> f64 {
        self.board.lock().unwrap().burned_mm
    }
    fn finish(self) -> Board {
        self.tx.send(Cmd::Disconnect).unwrap();
        self.thread.join().unwrap();
        self.board
    }
}

/// Two squares, with a rapid between them, as GRBL G-code with powers of 0-1000. 280 mm of cuts: half at 10 %, half at 20 %.
const JOB: [&str; 14] =
    ["G21", "G90", "M4 S0", "G0X10Y10", "G1X50S100F6000", "Y50", "X10", "Y10", "G0X80Y80", "G1X120S200", "Y120", "X80", "M5", "M2"];

#[test]
fn a_job_runs_to_the_end_at_its_own_power() {
    std::thread::scope(|s| {
        for mode in [true, false] {
            s.spawn(move || {
                let r = start(mode);
                r.job(&JOB);
                r.wait("the job's end", |r| r.said("laser-console", "Job complete"));
                // done means done: the head is where the job ends
                assert_eq!(r.board.lock().unwrap().pos()[..2], [80.0, 120.0]);
                r.wait("idle", |r| r.state() == "Idle");
                let l = r.finish();
                let l = l.lock().unwrap();
                assert!((l.burned_mm - 280.0).abs() < 0.5, "{}", l.burned_mm);
                assert!((l.burned_power - (160.0 * 0.1 + 120.0 * 0.2)).abs() < 0.2, "{}", l.burned_power);
                assert_eq!(l.top_power, 0.2);
                assert_eq!(l.most_waiting, 1, "one line at a time");
            });
        }
    });
}

#[test]
fn what_is_written_for_the_board_already_goes_as_it_is() {
    let r = start(false);
    let m = Machine { s_max: 1000.0, max_rate: 6000.0, ..Default::default() };
    let ready = pilight_core::smoothie::Smoothie::all(&m, JOB);
    r.job(&ready.iter().map(|s| s.as_str()).collect::<Vec<_>>());
    r.wait("the job's end", |r| r.said("laser-console", "Job complete"));
    assert_eq!(r.finish().lock().unwrap().top_power, 0.2);
}

#[test]
fn pause_ends_with_the_beam_off_and_carrying_on_finishes_the_job() {
    let r = start(false);
    r.job(&JOB);
    r.wait("engraving", |r| r.burned() > 5.0);
    r.tx.send(Cmd::Realtime(b'!')).unwrap();
    r.wait("paused", |r| r.said("laser-console", "Paused, with the laser off"));
    assert_eq!(r.state(), "Hold");
    let at = |r: &Run| { let l = r.board.lock().unwrap(); (l.pos(), l.beam(), l.moving(), l.burned_mm) };
    let before = at(&r);
    assert_eq!((before.1, before.2), (0.0, false));
    assert!(before.3 < 200.0, "it didn't have the whole job: {} mm", before.3);
    // a jog now would move the rest of the job
    r.line("$J=G91 G21 X10 Y0 F3000");
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(at(&r), before, "it stays that way");
    r.tx.send(Cmd::Realtime(b'~')).unwrap();
    r.wait("the job's end", |r| r.said("laser-console", "Job complete"));
    assert!((r.finish().lock().unwrap().burned_mm - 280.0).abs() < 0.5);
}

#[test]
fn stop_is_at_once_and_the_next_job_runs() {
    std::thread::scope(|s| {
        for mode in [true, false] {
            s.spawn(move || {
                let r = start(mode);
                r.job(&JOB);
                r.wait("engraving", |r| r.burned() > 3.0);
                r.tx.send(Cmd::Stop).unwrap();
                r.wait("still", |r| !r.board.lock().unwrap().moving());
                let burned = r.burned();
                assert!(burned < 30.0, "{burned} mm");
                r.wait("unlocked again", |r| !r.board.lock().unwrap().halted() && r.state() == "Idle");
                std::thread::sleep(Duration::from_millis(300));
                assert_eq!(r.burned(), burned);
                assert!(!r.said("laser-console", "complete") && !r.said("laser-alert", "The laser"));
                r.job(&["G90", "M5", "G0 X5 Y5 F6000"]);
                r.wait("the next job", |r| r.said("laser-console", "Job complete"));
                assert_eq!(r.finish().lock().unwrap().pos()[..2], [5.0, 5.0]);
            });
        }
    });
}

#[test]
fn disconnecting_in_a_job_stops_it() {
    let r = start(false);
    r.job(&JOB);
    r.wait("engraving", |r| r.burned() > 3.0);
    let l = r.finish();
    let mut l = l.lock().unwrap();
    l.tick(1.0);
    assert!(!l.moving() && l.beam() == 0.0 && l.burned_mm < 40.0);
}

#[test]
fn moving_homing_and_framing_have_the_laser_off() {
    let r = start(false);
    r.line("$J=G91 G21 X30.000 Y20.000 F6000");
    r.wait("there", |r| r.board.lock().unwrap().pos()[..2] == [30.0, 20.0]);
    // the board's own power before any was said is 0.8: PiLight's frames, and a move typed without one, say 0
    r.line("G1 X40 F6000");
    r.tx.send(Cmd::Frame(["G90", "M5", "G1 X10.000 Y10.000 F6000", "G1 X60.000 Y10.000 F6000", "G1 X10.000 Y10.000 F6000"].map(String::from).to_vec())).unwrap();
    r.wait("framed", |r| r.said("laser-console", "Frame complete"));
    r.line("$H");
    r.wait("home", |r| r.board.lock().unwrap().done.iter().any(|l| l == "$H"));
    // these have no answer, or none that helps: the next line still goes
    r.line("$$");
    r.line("$X");
    r.line("$I");
    r.line("G0 X7 F6000");
    r.wait("told", |r| r.said("laser-console", "memory card") && r.said("laser-console", "isn't locked"));
    r.wait("the line after $I", |r| r.board.lock().unwrap().pos()[0] == 7.0);
    let l = r.finish();
    let l = l.lock().unwrap();
    assert_eq!(l.burned_mm, 0.0);
    assert!(l.done.iter().any(|x| x == "G1 X40 F6000 S0"));
}

#[test]
fn a_board_that_locks_itself_ends_the_job_and_says_why() {
    std::thread::scope(|s| {
        for mode in [true, false] {
            s.spawn(move || {
                let r = start(mode);
                r.board.lock().unwrap().limit = Some(100.0);
                r.job(&JOB);
                r.wait("told", |r| r.said("laser-alert", "Soft Endstop X was exceeded"));
                r.wait("locked", |r| r.state() == "Alarm");
                assert!(!r.said("laser-console", "complete"));
                let burned = r.burned();
                r.job(&JOB);
                r.wait("refused", |r| r.said("laser-console", "Press Unlock or Home first"));
                r.line("$X");
                r.wait("unlocked", |r| r.state() == "Idle");
                r.job(&["G90", "G0 X5 Y5"]);
                r.wait("the next job", |r| r.said("laser-console", "Job complete"));
                assert_eq!(r.finish().lock().unwrap().burned_mm, burned);
            });
        }
    });
}

#[test]
fn a_board_that_goes_silent_ends_the_job() {
    let r = start(false);
    r.job(&JOB);
    r.wait("engraving", |r| r.burned() > 3.0);
    r.board.lock().unwrap().deaf = true;
    r.wait("told", |r| r.said("laser-alert", "stopped answering"));
    r.wait("and Stop didn't get there", |r| r.said("laser-alert", "didn't confirm"));
    r.finish();
}

/// Another firmware is told apart before anything that could move or fire is sent.
#[test]
fn grbl_and_marlin_are_turned_away() {
    struct Says(&'static str, Arc<Mutex<Vec<u8>>>, String);
    impl Link for Says {
        fn describe(&self) -> String {
            "scripted".into()
        }
        fn write_all(&mut self, b: &[u8]) -> std::io::Result<()> {
            self.1.lock().unwrap().extend_from_slice(b);
            self.2 += "ok\n";
            self.2 += self.0;
            Ok(())
        }
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            std::thread::sleep(Duration::from_millis(1));
            let out = std::mem::take(&mut self.2);
            buf[..out.len()].copy_from_slice(out.as_bytes());
            Ok(out.len())
        }
    }
    for (says, name) in [("error:20\n", "runs GRBL"), ("FIRMWARE_NAME:Marlin 2.1.2 (x)\nok\n", "runs Marlin")] {
        let app = tauri::test::mock_app();
        let log: Log = Default::default();
        let l = log.clone();
        app.handle().listen_any("laser-alert", move |e| l.lock().unwrap().push((String::new(), e.payload().to_string())));
        let sent = Arc::new(Mutex::new(vec![]));
        let (_tx, rx) = channel::<Cmd>();
        run_smoothie(app.handle().clone(), Box::new(Says(says, sent.clone(), String::new())), Machine::default(), rx);
        assert!(log.lock().unwrap().iter().any(|e| e.1.contains(name)), "{name}");
        assert_eq!(String::from_utf8_lossy(&sent.lock().unwrap()), "\nM115\n");
    }
}
