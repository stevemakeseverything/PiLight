//! The TopWisdom session as the app runs it, against a stand-in that answers as the recorded laser did.

use super::*;
use crate::topwisdom_link::Cable;
use pilight_core::model::{Layer, LayerMode, Pt};
use pilight_core::plan::{Job as Plan, Mv, Section};
use pilight_core::topwisdom::wire;
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use tauri::test::MockRuntime;
use tauri::Listener;

type Log = Arc<Mutex<Vec<(String, String)>>>;

#[derive(Default)]
struct Laser {
    /// everything it was sent, plain
    got: Vec<u8>,
    /// questions left out: what was ordered, transfer by transfer
    orders: Vec<Vec<u8>>,
    replies: VecDeque<(Instant, Vec<u8>)>,
    pos: (i64, i64),
    /// running a job: its head never reads the same twice
    runs: bool,
    /// takes this many more transfers, then none
    takes: Option<usize>,
    /// never says a move is done
    mute_moves: bool,
    questions: usize,
}

struct Sim(Arc<Mutex<Laser>>);

fn num(v: i64) -> Vec<u8> {
    [28, 21, 14, 7, 0].iter().map(|s| (v >> s) as u8 & 0x7F).collect()
}

fn read(b: &[u8]) -> i64 {
    b.iter().fold(0, |a, &x| (a << 7) | x as i64)
}

impl Cable for Sim {
    fn write(&mut self, b: &[u8], _timeout: Duration) -> Result<(), String> {
        let mut s = self.0.lock().unwrap();
        if let Some(n) = &mut s.takes {
            if *n == 0 {
                return Err("timed out".into());
            }
            *n -= 1;
        }
        let p = wire(b);
        s.got.extend(&p);
        if p[0] == 0xD4 {
            s.questions += 1;
            if s.runs {
                s.pos.0 += 100;
            }
            let mut r = Vec::new();
            for q in p.chunks(4) {
                let v = match (q[2], q[3]) {
                    (0, 0x26) => 400_000,
                    (0, 0x36) => 300_000,
                    (4, 0x21) => s.pos.0,
                    (4, 0x31) => s.pos.1,
                    q => panic!("asked for {q:x?}"),
                };
                r.extend([0xD4, 1, q[2], q[3]]);
                r.extend(num(v));
            }
            s.replies.push_back((Instant::now(), r));
            return Ok(());
        }
        if p[0] == 0x85 {
            s.pos = (read(&p[1..6]), read(&p[6..11]));
            if !s.mute_moves {
                s.replies.push_back((Instant::now() + Duration::from_millis(60), [&[0x85][..], &[0; 10]].concat()));
            }
        }
        if p == START {
            s.runs = true;
        }
        s.orders.push(p);
        Ok(())
    }
    fn read(&mut self, wait: Duration) -> Result<Option<Vec<u8>>, String> {
        let end = Instant::now() + wait;
        loop {
            {
                let mut s = self.0.lock().unwrap();
                if s.replies.front().is_some_and(|r| r.0 <= Instant::now()) {
                    return Ok(s.replies.pop_front().map(|r| r.1));
                }
            }
            if Instant::now() >= end {
                return Ok(None);
            }
            std::thread::sleep(Duration::from_millis(1));
        }
    }
}

struct Rig {
    sim: Arc<Mutex<Laser>>,
    log: Log,
    tx: Sender<Cmd>,
    t: Option<std::thread::JoinHandle<()>>,
    _app: tauri::App<MockRuntime>,
}

fn laser() -> Machine {
    let m = pilight_core::machine::presets().into_iter().find(|m| m.controller == pilight_core::machine::Controller::Topwisdom).unwrap();
    Machine { bed_w: 400.0, bed_h: 300.0, ..m }
}

fn rig() -> Rig {
    let sim = Arc::new(Mutex::new(Laser { pos: (40_000, 90_000), ..Default::default() }));
    let (link, bed) = Usb::on(Box::new(Sim(sim.clone()))).unwrap();
    assert_eq!(bed, (400.0, 300.0));
    assert!(sim.lock().unwrap().orders.is_empty(), "connecting orders nothing");
    let app = tauri::test::mock_app();
    let h = app.handle().clone();
    let log: Log = Default::default();
    for n in ["laser-console", "laser-progress", "laser-status", "laser-upload", "laser-alert", "laser-closed"] {
        let log = log.clone();
        h.listen_any(n, move |e| log.lock().unwrap().push((n.to_string(), e.payload().to_string())));
    }
    let (tx, rx) = channel();
    let t = std::thread::spawn(move || run_topwisdom(h, rx, link, bed, laser()));
    Rig { sim, log, tx, t: Some(t), _app: app }
}

impl Rig {
    fn has(&self, name: &str, text: &str) -> bool {
        self.log.lock().unwrap().iter().any(|(n, p)| n == name && p.contains(text))
    }
    fn wait(&self, name: &str, text: &str) {
        self.wait_for(&format!("{name} {text}"), || self.has(name, text));
    }
    fn wait_for(&self, what: &str, ok: impl Fn() -> bool) {
        let end = Instant::now() + Duration::from_secs(12);
        while Instant::now() < end {
            if ok() {
                return;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        let log = self.log.lock().unwrap();
        panic!("never: {what}\n{:#?}", log.iter().filter(|l| l.0 != "laser-status").collect::<Vec<_>>());
    }
    fn send(&self, c: Cmd) {
        self.tx.send(c).unwrap();
    }
    fn orders(&self) -> Vec<Vec<u8>> {
        self.sim.lock().unwrap().orders.clone()
    }
    /// Where the head was sent, µm.
    fn moves(&self) -> Vec<(i64, i64)> {
        self.orders().iter().filter(|o| o[0] == 0x85).map(|o| (read(&o[1..6]), read(&o[6..11]))).collect()
    }
    fn end(mut self) {
        let _ = self.tx.send(Cmd::Disconnect);
        self.t.take().unwrap().join().unwrap();
    }
}

/// `n` lines of 20 mm at 100 mm/s, 10 %.
fn job(n: usize) -> Cmd {
    let mut moves = Vec::new();
    for i in 0..n {
        let y = 10.0 + (i % 200) as f64;
        moves.push(Mv { x: 100.0, y, power: 0.0, feed: 30000.0, rapid: true });
        moves.push(Mv { x: 120.0, y, power: 0.1, feed: 6000.0, rapid: false });
    }
    let plan = Plan { sections: vec![Section { layer: Layer { mode: LayerMode::Line, ..Default::default() }, moves: moves.into(), depth: 0.0, repeat: 1 }], start: Pt::new(400.0, 0.0) };
    Cmd::JobV2(Box::new(plan), Box::new(laser()), 0.0, String::new())
}

fn frame() -> Cmd {
    let sq = vec![(100.0, 10.0), (120.0, 10.0), (120.0, 30.0), (100.0, 30.0), (100.0, 10.0)];
    Cmd::FrameV2(sq, Box::new(laser()), 0.0)
}

#[test]
fn a_frame_goes_round_with_the_laser_off_and_back() {
    let r = rig();
    r.send(frame());
    r.wait("laser-console", "Framing done");
    // X from the right
    assert_eq!(r.moves(), [(300_000, 10_000), (280_000, 10_000), (280_000, 30_000), (300_000, 30_000), (300_000, 10_000), (40_000, 90_000)]);
    let first = &r.orders()[0];
    assert_eq!(first[7..], [0xC0, 1, 0, 0, 0xC0, 2, 0, 0, 0xC0, 8, 0, 0, 0xC0, 3, 0, 0], "every power is 0 before the head moves");
    assert_eq!(r.orders().len(), 7);
    r.end();
}

#[test]
fn stop_ends_a_frame_at_the_next_corner() {
    let r = rig();
    r.send(frame());
    r.wait_for("the first move", || !r.moves().is_empty());
    r.send(Cmd::Stop);
    r.wait("laser-console", "Framing stops");
    r.send(Cmd::Line("$J=G91 G21 X1 Y0 F3000".into()));
    r.wait_for("the frame ends and the step goes", || r.moves().len() >= 2);
    let m = r.moves();
    assert_eq!(m[m.len() - 1].1, m[m.len() - 2].1, "a step, not the next corner: {m:?}");
    assert!(m.len() <= 3, "{m:?}");
    r.end();
}

#[test]
fn arrows_add_up_and_stay_on_the_work_area() {
    let r = rig();
    for _ in 0..3 {
        r.send(Cmd::Line("$J=G91 G21 X-10.000 Y0.000 F3000".into()));
    }
    r.wait_for("three steps", || r.moves().len() == 3);
    assert_eq!(r.moves(), [(30_000, 90_000), (20_000, 90_000), (10_000, 90_000)]);
    r.wait("laser-status", "\"state\":\"Idle\",\"x\":390.0");
    r.send(Cmd::Line("$J=G91 G21 X-50.000 Y0.000 F3000".into()));
    r.wait_for("one to the edge", || r.moves().last() == Some(&(0, 90_000)));
    r.send(Cmd::Line("$H".into()));
    r.wait("laser-console", "can't home");
    r.end();
}

#[test]
fn a_job_goes_whole_then_starts_and_is_left_alone() {
    let r = rig();
    r.send(job(300));
    r.wait("laser-upload", "done");
    let (orders, asked) = { let s = r.sim.lock().unwrap(); (s.orders.clone(), s.questions) };
    let (start, file) = orders.split_last().unwrap();
    assert_eq!(start[..], START);
    assert!(file.len() > 1 && file[..file.len() - 1].iter().all(|p| p.len() % 64 == 0), "in whole USB packets");
    let Cmd::JobV2(plan, m, ..) = job(300) else { unreachable!() };
    assert_eq!(wire(&file.concat()), pilight_core::topwisdom_job::usb(&plan, &m).unwrap());
    // nothing more is sent, or asked, while it runs
    r.send(frame());
    r.send(Cmd::Line("$J=G91 G21 X1 Y0 F3000".into()));
    r.wait("laser-alert", "running a job");
    std::thread::sleep(Duration::from_millis(400));
    { let s = r.sim.lock().unwrap(); assert_eq!((s.orders.len(), s.questions), (orders.len(), asked)); }
    // stopped at the laser: seen once the head rests, not before
    r.send(Cmd::Stop);
    r.wait("laser-console", "Stop it at the laser");
    std::thread::sleep(Duration::from_millis(400));
    assert!(!r.has("laser-console", "the job was stopped"), "still moving");
    r.sim.lock().unwrap().runs = false;
    r.wait("laser-console", "the job was stopped");
    r.wait("laser-progress", "\"running\":false");
    assert_eq!(r.orders().len(), orders.len(), "Stop sent nothing the laser isn't known to take");
    r.end();
}

#[test]
fn a_job_is_done_once_its_time_is_up_and_the_head_rests() {
    let r = rig();
    r.send(job(1));
    r.wait("laser-upload", "done");
    std::thread::sleep(Duration::from_millis(2500));
    assert!(!r.has("laser-console", "looks done"), "over its time, but still moving");
    r.sim.lock().unwrap().runs = false;
    r.wait("laser-console", "looks done");
    // and the next one may go
    r.send(frame());
    r.wait("laser-console", "Framing done");
    r.end();
}

#[test]
fn a_job_that_breaks_off_is_never_started() {
    let r = rig();
    r.wait_for("a look at the head", || r.sim.lock().unwrap().questions > 1);
    // its two looks at the head, a piece or two of the job, then nothing more
    r.sim.lock().unwrap().takes = Some(4);
    r.send(job(2000));
    r.wait("laser-alert", "didn't start it");
    r.wait("laser-closed", "");
    assert!(!r.orders().iter().any(|o| o[..] == START));
}

#[test]
fn stop_while_a_job_is_sent_keeps_it_from_starting() {
    let r = rig();
    r.send(job(3000));
    r.send(Cmd::Stop);
    r.wait("laser-console", "wasn't told to start");
    assert!(!r.orders().iter().any(|o| o[..] == START));
    let sent: usize = r.orders().iter().map(Vec::len).sum();
    let Cmd::JobV2(plan, m, ..) = job(3000) else { unreachable!() };
    assert_eq!(sent, pilight_core::topwisdom_job::usb(&plan, &m).unwrap().len(), "but the laser isn't left with half of it");
    r.end();
}

#[test]
fn nothing_goes_to_a_laser_that_is_moving_or_off_its_bed() {
    let r = rig();
    r.sim.lock().unwrap().runs = true;
    r.send(job(1));
    r.wait("laser-alert", "head is moving");
    r.send(frame());
    r.wait_for("both refused", || r.log.lock().unwrap().iter().filter(|l| l.0 == "laser-alert").count() == 2);
    r.sim.lock().unwrap().runs = false;
    let off = vec![(-5.0, 10.0), (20.0, 10.0), (20.0, 20.0)];
    r.send(Cmd::FrameV2(off, Box::new(laser()), 0.0));
    r.wait("laser-alert", "runs off the work area");
    assert!(r.orders().is_empty());
    r.end();
}

#[test]
fn a_move_that_never_ends_is_given_up() {
    let r = rig();
    r.sim.lock().unwrap().mute_moves = true;
    r.send(Cmd::Line("$J=G91 G21 X1 Y0 F3000".into()));
    r.wait("laser-alert", "didn't say it had finished");
    r.end();
}
