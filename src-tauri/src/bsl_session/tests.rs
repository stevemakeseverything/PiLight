//! Jobs that step the head down, end to end against a stand-in card: the moves go out as the app sends them, and the
//! head only ever moves down, with nothing burning.

use super::*;
use crate::bsl_link::{Pipe, PipeErr};
use pilight_core::model::{Layer, Pt};
use pilight_core::plan::{Mv, Section};
use std::sync::mpsc::{channel, Sender};
use std::sync::Mutex;
use tauri::Listener;

#[derive(Debug, PartialEq, Clone, Copy)]
enum Did {
    /// lines burned since the last head move
    Burned(usize),
    /// the head's steps, and whether the card was still moving the beam then
    Down(u16, bool),
    Up(u16),
}

#[derive(Default)]
struct Card {
    did: Vec<Did>,
    /// the command bytes of everything it was sent but status polls
    told: Vec<u8>,
    busy_until: Option<Instant>,
    reply: Vec<u8>,
    /// µm, as the height sensor has it (0: it doesn't answer)
    height: i64,
    /// it never says that it's done (issues 245 and 246)
    never_done: bool,
    /// "up" goes down on this card
    wrong_way: bool,
    /// its lift is wired the other way round (the E3)
    reversed: bool,
    /// it takes the head's move, and nothing moves
    stuck: bool,
    /// it answers as the card of issue 291 does
    strange: bool,
    /// the outputs' changes: mask, levels
    outputs: Vec<(u8, u8)>,
    /// an X1: after the height, its busy input is high this long
    x1: bool,
    head_until: Option<Instant>,
}

struct Wire(Arc<Mutex<Card>>);

impl Pipe for Wire {
    fn bulk_out(&self, _ep: u8, p: &[u8], _t: Duration) -> Result<(), PipeErr> {
        let mut c = self.0.lock().unwrap();
        let now = Instant::now();
        let busy = c.busy_until.is_some_and(|t| t > now);
        if p[6] != 0xaa || p[7] != 0x05 {
            c.told.push(p[7]);
        }
        if p[6] == 0xaa {
            let mut r = vec![0xfe, 0xff, 0, 0x14, 0x80, 1, 0xaa, 5];
            r.resize(24, 0);
            r[18] = (!busy && !c.never_done) as u8;
            // the height sensor's answer
            if p.windows(3).any(|w| w == [0xaa, 0xc1, 0x04]) && c.height > 0 {
                let mut f = vec![1, 4, 4];
                f.extend((c.height as u32).to_be_bytes());
                f.extend(bsl::modbus_crc(&f).to_le_bytes());
                r.extend(f);
            } else if c.x1 {
                // the X1's inputs: 2 is high while its head goes to the material's height
                r.resize(40, 0);
                r[25] = if c.head_until.is_some_and(|t| t > now) { 4 } else { 0 };
            }
            if p[7] == 0x22 {
                c.outputs.push((p[10], p[14]));
            }
            c.reply = r;
            return Ok(());
        }
        let mut i = 6;
        while i + 4 <= p.len() - 2 {
            let len = u16::from_le_bytes([p[i + 2], p[i + 3]]) as usize;
            let d = &p[i + 4..i + len];
            let from = c.busy_until.filter(|t| *t > now).unwrap_or(now);
            match (p[i], p[i + 1]) {
                (2, 0x41 | 0x45) => {
                    let us = u16::from_be_bytes([d[0], d[1]]) as u64 + u16::from_be_bytes([d[2], d[3]]) as u64;
                    c.busy_until = Some(from + Duration::from_micros(us));
                    if p[i + 1] == 0x45 {
                        match c.did.last_mut() {
                            Some(Did::Burned(n)) => *n += 1,
                            _ => c.did.push(Did::Burned(1)),
                        }
                    }
                }
                (3, 0xa0) => {
                    let steps = u16::from_be_bytes([d[8], d[9]]);
                    let was = c.busy_until.is_some_and(|t| t > now);
                    let up = (d[0] == 2) != c.reversed;
                    c.did.push(if up { Did::Up(steps) } else { Did::Down(steps, was) });
                    let um = steps as i64 * 1000 / 800;
                    c.height += if c.height == 0 || c.stuck { 0 } else if up != c.wrong_way { um } else { -um };
                    c.busy_until = Some(from + Duration::from_millis(200));
                    if c.x1 {
                        c.head_until = Some(now + Duration::from_millis(700));
                    }
                }
                _ => {}
            }
            i += len;
        }
        c.reply = vec![0xfe, 0xff, 0, 0x14, p[4], 1, 0xfa, 1, 0, 0];
        Ok(())
    }
    fn bulk_in(&self, _ep: u8, _max: usize, _t: Duration) -> Result<Vec<u8>, PipeErr> {
        if self.0.lock().unwrap().strange {
            return Ok(vec![0, 0, 0xff, 0xff, 0x80, 0, 0xaa, 5, 0, 0, 0, 0]);
        }
        Ok(self.0.lock().unwrap().reply.clone())
    }
}

type Log = Arc<Mutex<Vec<String>>>;

struct Rig {
    card: Arc<Mutex<Card>>,
    log: Log,
    tx: Sender<Cmd>,
    t: std::thread::JoinHandle<()>,
    _app: tauri::App<tauri::test::MockRuntime>,
}

fn rig() -> Rig {
    let app = tauri::test::mock_app();
    let h = app.handle().clone();
    let log: Log = Default::default();
    for n in ["laser-console", "laser-alert", "laser-all-clear"] {
        let log = log.clone();
        h.listen_any(n, move |e| log.lock().unwrap().push(format!("{n} {}", e.payload())));
    }
    let card: Arc<Mutex<Card>> = Default::default();
    let link = BslLink::on(Box::new(Wire(card.clone())));
    let (tx, rx) = channel();
    let t = std::thread::spawn(move || run_bsl(h, link, rx));
    let r = Rig { card, log, tx, t, _app: app };
    r.wait("Connected");
    r
}

impl Rig {
    fn wait(&self, text: &str) {
        let end = Instant::now() + Duration::from_secs(15);
        while Instant::now() < end {
            if self.log.lock().unwrap().iter().any(|l| l.contains(text)) {
                return;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        panic!("never: {text}\n{:#?}", self.log.lock().unwrap());
    }
    fn did(&self) -> Vec<Did> {
        self.card.lock().unwrap().did.clone()
    }
    fn end(self) {
        let _ = self.tx.send(Cmd::Disconnect);
        self.t.join().unwrap();
    }
}

fn cox() -> Box<pilight_core::Machine> {
    let mut m = pilight_core::machine::presets().into_iter().find(|m| m.id == "commarker-cox").unwrap();
    m.z_axis = true;
    m.galvo.z_steps_per_mm = 800.0;
    Box::new(m)
}

fn planned(job: Box<Job>, m: Box<pilight_core::Machine>) -> Cmd {
    Cmd::JobV2(job, m, 0.0, String::new())
}

/// A line of 2 mm at 100 mm/s (10 pieces of 2 ms) at each depth.
fn job(depths: &[f64]) -> Box<Job> {
    let sec = |&depth: &f64| Section {
        layer: Layer::default(),
        moves: vec![Mv { x: 60.0, y: 70.0, power: 0.0, feed: 60000.0, rapid: true }, Mv { x: 62.0, y: 70.0, power: 0.3, feed: 6000.0, rapid: false }].into(),
        depth,
        repeat: 1,
    };
    Box::new(Job { sections: depths.iter().map(sec).collect(), start: Pt::new(70.0, 70.0) })
}

/// Connecting only reads the card's status: an Omni XE that was still starting up went to its red light (PiLight#266).
/// Studio's first messages go out once, before the first thing the laser is asked to do.
#[test]
fn connecting_tells_the_card_nothing() {
    let r = rig();
    std::thread::sleep(Duration::from_millis(400));
    assert!(r.card.lock().unwrap().told.is_empty());
    let first = [0x10, 0x34, 0x10, 0x10, 0x2e, 0x41];
    for n in 1..=2 {
        r.tx.send(planned(job(&[0.0]), cox())).unwrap();
        let end = Instant::now() + Duration::from_secs(10);
        while r.log.lock().unwrap().iter().filter(|l| l.contains("Job finished")).count() < n && Instant::now() < end {
            std::thread::sleep(Duration::from_millis(5));
        }
    }
    let told = r.card.lock().unwrap().told.clone();
    assert_eq!(told[..6], first);
    assert_eq!(told.windows(6).filter(|w| *w == first).count(), 1);
    assert_eq!(r.did(), [Did::Burned(20)]);
    r.end();
}

#[test]
fn the_head_steps_down_between_slices() {
    let r = rig();
    r.tx.send(planned(job(&[0.0, 0.0, 0.05, 0.05, 0.1]), cox())).unwrap();
    r.wait("Job finished");
    r.wait("0.10 mm lower than when the job began");
    assert_eq!(r.did(), [Did::Burned(20), Did::Down(40, false), Did::Burned(20), Did::Down(40, false), Did::Burned(10)]);
    r.end();
}

#[test]
fn a_focus_offset_goes_down_before_the_first_burn() {
    let r = rig();
    r.tx.send(planned(job(&[0.5]), cox())).unwrap();
    r.wait("Job finished");
    assert_eq!(r.did(), [Did::Down(400, false), Did::Burned(10)]);
    r.end();
}

#[test]
fn stop_while_the_head_moves_burns_nothing_more() {
    let r = rig();
    r.tx.send(planned(job(&[0.0, 0.05, 0.1]), cox())).unwrap();
    let end = Instant::now() + Duration::from_secs(10);
    while !r.did().iter().any(|d| matches!(d, Did::Down(..))) && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(2));
    }
    r.tx.send(Cmd::Realtime(0x18)).unwrap();
    r.wait("Stopped.");
    r.wait("0.05 mm lower");
    assert_eq!(r.did(), [Did::Burned(10), Did::Down(40, false)]);
    r.end();
}

#[test]
fn refused_before_anything_moves() {
    for (depths, steps, rotary, why) in [
        (&[0.0, 0.5, 0.0][..], 800.0, false, "higher"),
        (&[0.0, 0.5][..], 0.0, false, "Z steps per mm"),
        (&[0.0, 0.5][..], 800.0, true, "rotary"),
    ] {
        let r = rig();
        let mut m = cox();
        m.galvo.z_steps_per_mm = steps;
        m.rotary.enabled = rotary;
        r.tx.send(planned(job(depths), m)).unwrap();
        r.wait(why);
        assert_eq!(r.did(), []);
        r.end();
    }
}

#[test]
fn a_job_at_one_depth_is_as_before() {
    let r = rig();
    r.tx.send(planned(job(&[0.0, 0.0]), cox())).unwrap();
    r.wait("Job finished");
    assert_eq!(r.did(), [Did::Burned(20)]);
    assert!(!r.log.lock().unwrap().iter().any(|l| l.contains("lower")));
    r.end();
}

/// Focus goes to the lens's own distance, down or up, a short move down first, and never too far in one go
#[test]
fn focus_goes_to_the_lens_distance() {
    assert_eq!(focus_step(225.6, 210.0, false), Ok(Some(2.0)), "tried with a short move");
    assert_eq!(focus_step(223.5, 210.0, true), Ok(Some(13.5)));
    assert_eq!(focus_step(211.0, 210.0, false), Ok(Some(1.0)));
    assert_eq!(focus_step(300.1, 300.0, true), Ok(None), "in focus, on a longer lens");
    assert_eq!(focus_step(225.6, 250.0, true), Ok(Some(-10.0)), "up, a bit at a time");
    assert_eq!(focus_step(205.0, 210.0, false), Ok(Some(-5.0)));
    assert!(focus_step(225.6, 300.0, true).unwrap_err().contains("too close"));
    assert!(focus_step(225.6, 120.0, true).unwrap_err().contains("too far"));
}

/// However Focus ends, it's said over the app: a head that stays where it is looks like a button that does nothing
#[test]
fn focus_says_how_it_ended() {
    for (height, stuck, says, did) in [
        (215_000, false, "laser-all-clear {\"session\":0,\"data\":\"Focused", vec![Did::Down(1600, false), Did::Down(2400, false)]),
        (210_100, false, "laser-all-clear {\"session\":0,\"data\":\"Already in focus", vec![]),
(205_000, false, "laser-all-clear {\"session\":0,\"data\":\"Focused", vec![Did::Up(800), Did::Up(3200)]),
        // the way up is known after the first 1 mm; then 10 mm at most between looks at the sensor
        (185_000, false, "laser-all-clear {\"session\":0,\"data\":\"Focused", vec![Did::Up(800), Did::Up(7200), Did::Up(8000), Did::Up(4000)]),
        (205_000, true, "laser-alert {\"session\":0,\"data\":\"PiLight told the head to go 1.0 mm up", vec![Did::Up(800)]),
        (145_000, false, "laser-alert {\"session\":0,\"data\":\"The material is 65 mm too close", vec![]),
        (0, false, "laser-alert {\"session\":0,\"data\":\"The height sensor didn't answer", vec![]),
        (215_000, true, "laser-alert {\"session\":0,\"data\":\"PiLight told the head to go 2.0 mm closer", vec![Did::Down(1600, false)]),
    ] {
        let r = rig();
        {
            let mut c = r.card.lock().unwrap();
            (c.height, c.stuck) = (height, stuck);
        }
        r.tx.send(Cmd::Measure { x: 0.0, y: 0.0, bed_w: 140.0, bed_h: 140.0, how: MeasureHow::Sensor { distance: Some(210.0), steps: None } }).unwrap();
        r.wait(says);
        assert_eq!(r.did(), did, "{says}");
        r.end();
    }
}

/// "Up" that goes down is caught after 1 mm, and Focus doesn't try it again
#[test]
fn focus_never_goes_on_the_wrong_way() {
    let r = rig();
    {
        let mut c = r.card.lock().unwrap();
        (c.height, c.wrong_way) = (205_000, true);
    }
    let focus = || Cmd::Measure { x: 0.0, y: 0.0, bed_w: 140.0, bed_h: 140.0, how: MeasureHow::Sensor { distance: Some(210.0), steps: None } };
    r.tx.send(focus()).unwrap();
    r.wait("start with the head above");
    r.tx.send(focus()).unwrap();
    r.wait("can't raise");
    assert_eq!(r.did(), [Did::Up(800)]);
    r.end();
}

/// A lift wired the other way round (the XLaserlab E3's): told so, Focus and the Z buttons go the right way at its own steps
#[test]
fn a_lift_wired_the_other_way_round() {
    let r = rig();
    {
        let mut c = r.card.lock().unwrap();
        (c.height, c.reversed) = (205_000, true);
    }
    // (the stand-in card counts 800 steps to a mm)
    r.tx.send(Cmd::Measure { x: 0.0, y: 0.0, bed_w: 140.0, bed_h: 140.0, how: MeasureHow::Sensor { distance: Some(210.0), steps: Some(-800.0) } }).unwrap();
    r.wait("Focused");
    r.tx.send(Cmd::Line("$J=G91 G21 Z-1.000 F600 K-800".into())).unwrap();
    r.tx.send(Cmd::Line("G1 X5".into())).unwrap();
    r.wait("doesn't take G-code");
    assert_eq!(r.did(), [Did::Up(800), Did::Up(3200), Did::Down(800, false)]);
    let mut m = cox();
    m.galvo.z_reverse = true;
    r.tx.send(planned(job(&[0.0, 0.5]), m)).unwrap();
    r.wait("Job finished");
    assert_eq!(r.did()[3..], [Did::Burned(10), Did::Down(400, false), Did::Burned(10)]);
    r.end();
}

fn z(up: &str) -> Cmd {
    Cmd::Line(format!("$J=G91 G21 Z{up} F600 K800"))
}

#[test]
fn the_z_buttons_try_a_short_way_up_first() {
    let r = rig();
    r.card.lock().unwrap().height = 200_000;
    r.tx.send(z("5.000")).unwrap();
    r.wait("goes up as it should");
    r.tx.send(z("2.000")).unwrap();
    r.tx.send(z("-1.000")).unwrap();
    r.tx.send(Cmd::Line("G1 X5".into())).unwrap();
    r.wait("doesn't take G-code");
    assert_eq!(r.did(), [Did::Up(800), Did::Up(3200), Did::Up(1600), Did::Down(800, false)]);
    assert_eq!(r.card.lock().unwrap().height, 206_000);
    r.end();
}

#[test]
fn a_head_that_goes_down_instead_is_not_told_twice() {
    let r = rig();
    {
        let mut c = r.card.lock().unwrap();
        (c.height, c.wrong_way) = (200_000, true);
    }
    r.tx.send(z("5.000")).unwrap();
    r.wait("instead of up");
    r.tx.send(z("5.000")).unwrap();
    r.wait("can't raise");
    assert_eq!(r.did(), [Did::Up(800)]);
    r.end();
}

#[test]
fn no_way_up_without_the_sensor() {
    let r = rig();
    r.tx.send(z("1.000")).unwrap();
    r.wait("the head hasn't moved");
    assert_eq!(r.did(), []);
    r.end();
}

#[test]
fn a_card_that_never_says_done_can_be_used_again_after_stop() {
    let r = rig();
    r.card.lock().unwrap().never_done = true;
    r.tx.send(planned(job(&[0.0]), cox())).unwrap();
    r.wait("Burning");
    // still busy: a second Start is refused
    r.tx.send(planned(job(&[0.0]), cox())).unwrap();
    r.wait("still busy");
    r.tx.send(Cmd::Stop).unwrap();
    r.wait("hasn't said that it stopped");
    r.wait("Stopped.");
    r.log.lock().unwrap().clear();
    r.tx.send(planned(job(&[0.0]), cox())).unwrap();
    r.wait("Burning");
    assert!(!r.log.lock().unwrap().iter().any(|l| l.contains("busy")));
    r.end();
}

/// A card that answers in another way (PiLight#291) isn't sent anything it might take for something else; once it answers as
/// expected, it's used.
#[test]
fn a_card_pilight_doesnt_know_is_only_asked() {
    let r = rig();
    r.card.lock().unwrap().strange = true;
    std::thread::sleep(Duration::from_millis(400));
    r.tx.send(planned(job(&[0.0]), cox())).unwrap();
    r.wait("answers in a way");
    assert!(r.card.lock().unwrap().told.is_empty() && r.did().is_empty(), "nothing but status polls goes out");
    r.card.lock().unwrap().strange = false;
    r.tx.send(planned(job(&[0.0]), cox())).unwrap();
    r.wait("Burning");
    r.end();
}

#[test]
fn an_x1_gets_the_height_and_is_waited_for() {
    let r = rig();
    r.card.lock().unwrap().x1 = true;
    let t = Instant::now();
    r.tx.send(height(3.0, 1)).unwrap();
    r.wait("Focused");
    assert!(t.elapsed() >= Duration::from_millis(700));
    assert_eq!(r.did(), [Did::Down(30, false)]);
    // the signal on, then off, before the height
    assert_eq!(r.card.lock().unwrap().outputs, [(2, 2), (2, 0)]);
    r.end();
}

#[test]
fn a_laser_that_never_says_its_head_moves() {
    let r = rig();
    r.tx.send(height(3.0, 1)).unwrap();
    r.wait("didn't say when its head was done");
    r.end();
}

#[test]
fn a_wrong_height_moves_nothing() {
    for (mm, output) in [(80.5, 1), (-1.0, 1), (f64::NAN, 1), (3.0, -1), (3.0, 32)] {
        let r = rig();
        r.tx.send(height(mm, output)).unwrap();
        r.wait("laser-alert");
        assert_eq!(r.did(), []);
        assert!(r.card.lock().unwrap().outputs.is_empty());
        r.end();
    }
}

#[test]
fn no_height_while_a_job_runs_and_no_z_steps_on_an_x1() {
    let r = rig();
    r.tx.send(planned(job(&[0.0; 20]), cox())).unwrap();
    r.tx.send(height(3.0, 1)).unwrap();
    r.wait("The laser is busy");
    assert!(r.card.lock().unwrap().outputs.is_empty());
    r.end();
    let r = rig();
    let mut m = cox();
    m.galvo.focus_output = 1;
    r.tx.send(planned(job(&[0.0, 0.5]), m)).unwrap();
    r.wait("sets its head height by itself");
    assert_eq!(r.did(), []);
    r.end();
}

/// Focus on a laser that's told the material's height (the Mecpow X1: output 1, at most 80 mm)
fn height(mm: f64, output: i32) -> Cmd {
    Cmd::Measure { x: 0.0, y: 0.0, bed_w: 105.0, bed_h: 105.0, how: MeasureHow::Height { height: mm, output, max_height: 80.0 } }
}

/// The X1's board is told that a job is over by output 0, high for a moment (PiLight#212)
fn with_end_output(after: f64) -> Box<pilight_core::Machine> {
    let mut m = cox();
    m.galvo.end_output = 0;
    m.galvo.job_output = 3;
    m.galvo.job_output_after = after;
    m
}

#[test]
fn a_job_and_a_stop_end_with_the_signal_and_a_frame_doesnt() {
    let r = rig();
    r.tx.send(Cmd::FrameShapes(vec![vec![(60.0, 60.0), (70.0, 60.0), (70.0, 70.0)]], with_end_output(0.0), 0.0)).unwrap();
    r.wait("Framing");
    r.tx.send(Cmd::Realtime(0x18)).unwrap();
    r.wait("Frame stopped.");
    assert!(r.card.lock().unwrap().outputs.is_empty());
    r.tx.send(planned(job(&[0.0]), with_end_output(0.0))).unwrap();
    r.wait("Job finished");
    assert_eq!(r.card.lock().unwrap().outputs, [(1, 1), (1, 0)]);
    r.tx.send(planned(job(&[0.0; 200]), with_end_output(0.0))).unwrap();
    std::thread::sleep(Duration::from_millis(300));
    r.tx.send(Cmd::Realtime(0x18)).unwrap();
    r.wait("Stopped.");
    assert_eq!(r.card.lock().unwrap().outputs, [(1, 1), (1, 0), (1, 1), (1, 0)]);
    r.end();
}

#[test]
fn the_fan_runs_on_after_a_job_but_holds_nothing_up() {
    let over = [(8, 0), (1, 1), (1, 0)];
    // by itself, when its time is up
    let r = rig();
    r.tx.send(planned(job(&[0.0]), with_end_output(0.6))).unwrap();
    r.wait("Job finished");
    assert!(r.card.lock().unwrap().outputs.is_empty());
    std::thread::sleep(Duration::from_millis(1000));
    assert_eq!(r.card.lock().unwrap().outputs, over);
    r.end();
    // a new job doesn't wait for it, and a disconnect ends it too
    let r = rig();
    r.tx.send(planned(job(&[0.0]), with_end_output(500.0))).unwrap();
    r.wait("Job finished");
    r.tx.send(planned(job(&[0.0; 200]), with_end_output(500.0))).unwrap();
    let end = Instant::now() + Duration::from_secs(5);
    while r.card.lock().unwrap().outputs.len() < 3 && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(r.card.lock().unwrap().outputs, over);
    let card = r.card.clone();
    r.end();
    assert_eq!(card.lock().unwrap().outputs, [over, over].concat());
}
