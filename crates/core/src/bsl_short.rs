//! Another galvo card that shows up on USB with the BSL card's number (04b4:1004), but takes records of 12 bytes without
//! a packet around them. Found in a Monport GA MOPA (PiLight#291); what's here is from its owner's USB recording of
//! LightBurn (2026-12-31): a frame, a stop, and a 20 mm square at 10 % and at 20 %, both 200 mm/s, 20 kHz, 200 ns. Pausing
//! is from a second one (PiLight#330, 2027-01-02): a job held for 8.1 s took 8.1 s longer. An Atomstack M4 (fiber) has the
//! card too; LightBurn's recording of its frame and a 20 mm square at 20 % (PiLight#328, 2027-01-02) says the same but for
//! the record that names the source's kind.
//!
//! The endpoints are the BSL card's. The status pair takes commands `01 <command> <data>`, 12 bytes, and answers with the
//! same two bytes first. Moves go to the other pair, as records `02 <command> <data>`. The card keeps 32 MB of them, and
//! `STOP` empties it at once. Times are µs, positions 0…65535 with the field's middle at 32768.
//!
//! LightBurn also asks a security chip on the card to prove itself. PiLight has nothing to check there and leaves it out.

use crate::bsl::{self, CENTRE};
use crate::machine::{LaserKind, Machine};
use crate::plan::{Job, Section};

/// Bytes of one record or status command.
pub const REC: usize = 12;
/// A transfer's most bytes: 46 records, as recorded.
pub const MAX_BODY: usize = 46 * REC;
/// Blocks of 8 KB in the card's memory when it's empty.
#[cfg(test)]
const ROOM: u16 = 4029;

/// Asks how the card is.
pub const STATUS: [u8; REC] = [1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
/// Asks for its version (only for the log).
pub const VERSION: [u8; REC] = [1, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
/// Opens a list, and runs what comes after it.
pub const OPEN: [u8; REC] = [1, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
/// Stops and forgets every move it has.
pub const STOP: [u8; REC] = [1, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
/// Holds the job where it is; the card keeps every move it has.
pub const PAUSE: [u8; REC] = [1, 0x25, 0x55, 0, 0, 0, 0, 0, 0, 0, 0, 0];
/// Carries on from there.
pub const RESUME: [u8; REC] = [1, 0x25, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
/// Sent once after the first `STOP`.
pub const FIRST: [u8; REC] = [1, 0x0d, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
/// Sent after the red pointer goes off.
pub const AFTER: [u8; REC] = [1, 0x71, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

/// The red pointer on or off.
pub fn pointer(on: bool) -> [u8; REC] {
    [1, 0x11, 0, 0, 0, on as u8, 0, 0, 0, 0, 0, 0]
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Status {
    /// it has had the first commands (`STOP`, `FIRST`) since it was switched on; before them it takes no moves
    pub ready: bool,
    /// it has no moves left
    pub idle: bool,
    /// 8 KB blocks of memory it has free
    pub free: u16,
}

/// The answer to `STATUS`; None: not this kind of card.
pub fn parse_status(r: &[u8]) -> Option<Status> {
    // 26 and 2e: idle (with a list open), 0e: running (an M4: 66, 6e and 4e). An M4 that nothing has talked to yet says 44
    // (PiLight#328): the recordings only ask after the first commands, so that one was taken for another kind of card
    (r.len() == REC && r[..2] == [1, 1] && r[2] & 0x04 != 0).then(|| Status { ready: r[2] & 0x02 != 0, idle: r[2] & 0x20 != 0, free: u16::from_be_bytes([r[5], r[6]]) })
}

fn rec(command: u8, data: [u8; 10]) -> [u8; REC] {
    let mut r = [0; REC];
    (r[0], r[1]) = (2, command);
    r[2..].copy_from_slice(&data);
    r
}

fn move_rec(mark: bool, us: u16, x: u16, y: u16, delay: u16) -> [u8; REC] {
    let ([t0, t1], [x0, x1], [y0, y1], [d0, d1]) = (us.to_be_bytes(), x.to_be_bytes(), y.to_be_bytes(), delay.to_be_bytes());
    rec(if mark { 0x43 } else { 0x41 }, [t0, t1, x0, x1, y0, y1, 0, 0, d0, d1])
}

/// One of `bsl`'s records, as this card takes it: a jump, a line, or the laser-on delay. The others have no twin here.
fn short(r: &[u8]) -> Option<[u8; REC]> {
    match r {
        [2, op @ (0x41 | 0x45), _, _, t0, t1, d0, d1, _, x0, x1, _, y0, y1, ..] => {
            Some(rec(if *op == 0x45 { 0x43 } else { 0x41 }, [*t0, *t1, *x0, *x1, *y0, *y1, 0, 0, *d0, *d1]))
        }
        [2, 0x08, _, _, _, _, hi, lo, ..] => Some(rec(0x08, [0, 0, *hi, *lo, 0, 0, 0, 0, 0, 0])),
        _ => None,
    }
}

/// Frequency and power: the pulse's period and its share of it in 48 MHz ticks, and power again as 0…255.
fn laser_rec(freq_khz: f64, power: f64) -> [u8; REC] {
    let power = power.clamp(0.0, 1.0);
    let period = (48_000.0 / freq_khz.max(0.1)).round().clamp(1.0, 65535.0);
    let ([p0, p1], [o0, o1]) = ((period as u16).to_be_bytes(), ((period * power).round() as u16).to_be_bytes());
    rec(0x10, [0, 0, 0, p0, p1, o0, o1, (power * 255.0 + 1e-6) as u8, 0, 0x14])
}

fn width_rec(ns: u16) -> [u8; REC] {
    let [hi, lo] = ns.to_be_bytes();
    rec(0x06, [0xa5, 1, hi, lo, 0, 0, 0, 0, 0, 0])
}

/// A section's laser settings; None: nothing in it burns. A new pulse width goes between two of them, as recorded.
fn set(s: &Section, m: &Machine, width: &mut Option<u16>) -> Option<Vec<Vec<u8>>> {
    let (freq, power) = bsl::section_laser(s, m)?;
    let laser = laser_rec(freq, power).to_vec();
    let ns = s.layer.pulse_ns.round().clamp(1.0, 65535.0) as u16;
    if m.kind != LaserKind::Mopa || *width == Some(ns) {
        return Some(vec![laser]);
    }
    *width = Some(ns);
    Some(vec![laser.clone(), width_rec(ns).to_vec(), laser])
}

/// Why this card can't run a job for this laser, if it can't.
pub fn refuses(m: &Machine) -> Option<&'static str> {
    (!matches!(m.kind, LaserKind::Fiber | LaserKind::Mopa))
        .then_some("PiLight only knows how to run a fiber or MOPA laser on this kind of card. Check the laser's type in Device Settings.")
}

/// Goes to the card before a job's moves, or a frame's. A MOPA source and a plain fiber one each have their own.
pub fn before(frame: bool, mopa: bool) -> Vec<u8> {
    let (kind, how) = if mopa { (0x11, 9) } else { (0, 1) };
    [
        rec(0x11, [kind, if frame { 0x22 } else { 0 }, how, 0, 0x1f, 0x40, 0, 0, 0, 0]),
        rec(0x12, [0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff, 0, 0]),
        rec(0x13, [0; 10]),
    ]
    .concat()
}

/// A list of its own that takes the beam to the field's middle in `us`, then waits.
pub fn to_middle(us: u16, delay: u16) -> Vec<u8> {
    let c = CENTRE as u16;
    [move_rec(false, us, c, c, delay), rec(0x42, [0, 1, 0, 0, 0, 0, 0, 0, 0, 0])].concat()
}

/// The laser source off, in case a stop came in the middle of a line.
pub fn source_off() -> Vec<u8> {
    rec(0x80, [0; 10]).to_vec()
}

/// A job's moves in transfers, each with the µs of moves in it, made as they're taken; `out` says whether to go on.
pub fn job_bodies(job: &Job, m: &Machine, out: &mut dyn FnMut(Vec<u8>, u64) -> bool) {
    let (mut body, mut us, mut go) = (Vec::new(), 0u64, true);
    let mut take = |r: &[u8], t: u32| {
        if body.len() + r.len() > MAX_BODY {
            go = go && out(std::mem::take(&mut body), std::mem::take(&mut us));
        }
        body.extend_from_slice(r);
        us += t as u64;
        go
    };
    let [hi, lo] = (m.galvo.laser_on_delay.round().clamp(0.0, 65535.0) as u16).to_be_bytes();
    take(&rec(0x81, [0; 10]), 0);
    take(&rec(0x08, [0, 0, hi, lo, 0, 0, 0, 0, 0, 0]), 0);
    // `job_moves` leaves the first settings to what comes before the moves
    let first = job.sections.iter().find_map(|s| set(s, m, &mut None));
    first.iter().flatten().for_each(|r| {
        take(r, 0);
    });
    bsl::job_moves(job, m, &mut |s, w| set(s, m, w), &mut |r, t| match short(&r) {
        Some(r) => take(&r, t),
        // its own records are this card's already; the source switch of two-source lasers isn't known here
        None if r.len() == REC && r[0] == 2 => take(&r, t),
        None => true,
    });
    take(&source_off(), 0);
    let c = CENTRE as u16;
    take(&move_rec(false, 5000, c, c, 100), 5100);
    if go && !body.is_empty() {
        out(body, us);
    }
}

/// A frame's moves, `loops` times round: the way to where it starts (the first time only), then transfers with their µs.
pub fn frame_bodies(shapes: &[crate::silhouette::Trace], m: &Machine, loops: usize, first: bool) -> Vec<(Vec<u8>, u64)> {
    let f = bsl::encode_frame(shapes, m, loops);
    let way = f.start.iter().filter(|r| first && r[1] == 0x41).map(|r| (r, 1100));
    let all: Vec<_> = way.chain(f.moves.iter().zip(f.moves_us.iter().copied())).filter_map(|(r, us)| Some((short(r)?, us))).collect();
    all.chunks(MAX_BODY / REC).map(|c| (c.iter().flat_map(|(r, _)| *r).collect(), c.iter().map(|(_, us)| *us as u64).sum())).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Layer, Pt};
    use crate::plan::Mv;

    fn hex(s: &str) -> Vec<u8> {
        s.split_whitespace().map(|b| u8::from_str_radix(b, 16).unwrap()).collect()
    }
    fn laser() -> Machine {
        let mut m = crate::machine::presets().into_iter().find(|m| m.id == "commarker-cox").unwrap();
        m.kind = LaserKind::Mopa;
        (m.galvo.min_freq_khz, m.galvo.max_freq_khz, m.galvo.laser_on_delay) = (1.0, 4000.0, 100.0);
        m
    }
    fn section(power: f64, ns: f64) -> Section {
        let layer = Layer { frequency_khz: 20.0, pulse_ns: ns, ..Default::default() };
        let (x, y) = (60.0, 70.0);
        Section { layer, moves: vec![Mv { x, y, power: 0.0, feed: 60000.0, rapid: true }, Mv { x: x + 4.0, y, power, feed: 12000.0, rapid: false }].into(), depth: 0.0, repeat: 1 }
    }
    fn records(job: &Job) -> Vec<Vec<u8>> {
        let mut all = vec![];
        job_bodies(job, &laser(), &mut |b, _| {
            assert!(b.len() <= MAX_BODY && b.len() % REC == 0);
            all.extend(b.chunks(REC).map(|r| r.to_vec()));
            true
        });
        all
    }

    /// Byte for byte what LightBurn sent.
    #[test]
    fn records_as_recorded() {
        assert_eq!(before(false, true), hex("02 11 11 00 09 00 1f 40 00 00 00 00 02 12 00 00 00 00 ff ff ff ff 00 00 02 13 00 00 00 00 00 00 00 00 00 00"));
        assert_eq!(before(true, true)[..12], hex("02 11 11 22 09 00 1f 40 00 00 00 00"));
        // the M4's
        assert_eq!(before(false, false), hex("02 11 00 00 01 00 1f 40 00 00 00 00 02 12 00 00 00 00 ff ff ff ff 00 00 02 13 00 00 00 00 00 00 00 00 00 00"));
        assert_eq!(before(true, false)[..12], hex("02 11 00 22 01 00 1f 40 00 00 00 00"));
        assert_eq!(laser_rec(20.0, 0.1).to_vec(), hex("02 10 00 00 00 09 60 00 f0 19 00 14"));
        assert_eq!(laser_rec(20.0, 0.2).to_vec(), hex("02 10 00 00 00 09 60 01 e0 33 00 14"));
        assert_eq!(width_rec(200).to_vec(), hex("02 06 a5 01 00 c8 00 00 00 00 00 00"));
        assert_eq!(to_middle(1, 200), hex("02 41 00 01 80 00 80 00 00 00 00 c8 02 42 00 01 00 00 00 00 00 00 00 00"));
        assert_eq!(to_middle(0x101e, 0), hex("02 41 10 1e 80 00 80 00 00 00 00 00 02 42 00 01 00 00 00 00 00 00 00 00"));
        assert_eq!([PAUSE, RESUME].concat(), hex("01 25 55 00 00 00 00 00 00 00 00 00 01 25 00 00 00 00 00 00 00 00 00 00"));
        assert_eq!(pointer(true).to_vec(), hex("01 11 00 00 00 01 00 00 00 00 00 00"));
        // a corner of the square: a line, then its pause
        let line = bsl::move_rec(true, 10000, 100, 0x9273, 0x8f65);
        assert_eq!(short(&line).unwrap().to_vec(), hex("02 43 27 10 92 73 8f 65 00 00 00 64"));
        let jump = bsl::move_rec(false, 466, 0, 0x820d, 0x7efa);
        assert_eq!(short(&jump).unwrap().to_vec(), hex("02 41 01 d2 82 0d 7e fa 00 00 00 00"));
    }

    #[test]
    fn reads_the_status() {
        let st = |s: &str| parse_status(&hex(s));
        assert_eq!(st("01 01 2e 00 42 0f bd 00 0c 00 00 00"), Some(Status { ready: true, idle: true, free: ROOM }));
        assert_eq!(st("01 01 26 00 00 0f bd 00 0c 00 00 00"), Some(Status { ready: true, idle: true, free: ROOM }));
        assert_eq!(st("01 01 0e 00 41 0f 3c 00 0c 00 00 00"), Some(Status { ready: true, idle: false, free: 3900 }));
        // an M4's, with more memory
        assert_eq!(st("01 01 6e 00 00 ff bd 00 00 00 00 00"), Some(Status { ready: true, idle: true, free: 0xffbd }));
        assert_eq!(st("01 01 4e 00 00 ff 03 00 00 00 00 00"), Some(Status { ready: true, idle: false, free: 0xff03 }));
        // just switched on
        assert_eq!(st("01 01 44 00 00 ff ba 00 03 00 00 00"), Some(Status { ready: false, idle: false, free: 0xffba }));
        // the COX's answer, and this card's to the COX's question
        assert_eq!(st("fe ff 00 14 80 01 aa 05 00 00 01 00"), None);
        assert_eq!(st("00 00 ff ff 80 00 aa 05 00 00 00 00"), None);
    }

    #[test]
    fn a_job_begins_and_ends_as_recorded() {
        let all = records(&Job { sections: vec![section(0.1, 200.0), section(0.0, 200.0), section(0.2, 200.0), section(0.2, 60.0)], start: Pt::new(70.0, 70.0) });
        let ops: Vec<u8> = all.iter().map(|r| r[1]).collect();
        // on, delay, settings round the pulse width; the same width isn't set again; off, and back to the middle
        assert_eq!(ops[..6], [0x81, 0x08, 0x10, 0x06, 0x10, 0x41]);
        assert_eq!(all[1], hex("02 08 00 00 00 64 00 00 00 00 00 00"));
        assert_eq!(ops[ops.len() - 2..], [0x80, 0x41]);
        let sets: Vec<_> = all.iter().filter(|r| r[1] == 0x10).map(|r| r[9]).collect();
        assert_eq!(sets, [25, 25, 51, 51, 51]);
        assert_eq!(all.iter().filter(|r| r[1] == 0x06).map(|r| u16::from_be_bytes([r[4], r[5]])).collect::<Vec<_>>(), [200, 60]);
        // 3 lines of 4 mm at 200 mm/s: 20 ms each, in pieces
        let marks: u32 = all.iter().filter(|r| r[1] == 0x43).map(|r| u16::from_be_bytes([r[2], r[3]]) as u32).sum();
        assert_eq!(marks, 60_000);
        assert!(all.iter().all(|r| [0x81, 0x08, 0x10, 0x06, 0x41, 0x43, 0x80].contains(&r[1])), "{ops:x?}");
    }

    /// The Atomstack M4's owner's square: 20 mm was 14,433 units wide for the beam, and the pointer's frame 3 % more.
    #[test]
    fn a_fiber_source_has_no_pulse_width_and_the_m4_its_own_size() {
        let mut m = laser();
        m.kind = LaserKind::Fiber;
        m.galvo.galvo2_is_x = false;
        (m.bed_w, m.bed_h, m.galvo.field_size) = (70.0, 70.0, 70.0);
        (m.galvo.galvo1.scale, m.galvo.galvo2.scale, m.galvo.red_dot_scale_x, m.galvo.red_dot_scale_y) = (85.2, 85.2, 1.03, 1.03);
        let moves = vec![Mv { x: 25.0, y: 35.0, power: 0.0, feed: 60000.0, rapid: true }, Mv { x: 45.0, y: 35.0, power: 0.2, feed: 60000.0, rapid: false }];
        let job = Job { sections: vec![Section { layer: Layer { frequency_khz: 20.0, ..Default::default() }, moves: moves.into(), depth: 0.0, repeat: 1 }], start: Pt::new(35.0, 35.0) };
        let mut all = vec![];
        job_bodies(&job, &m, &mut |b, _| {
            all.extend(b.chunks(REC).map(|r| r.to_vec()));
            true
        });
        assert!(all.iter().all(|r| r[1] != 0x06));
        assert_eq!(all.iter().find(|r| r[1] == 0x10).unwrap(), &hex("02 10 00 00 00 09 60 01 e0 33 00 14"));
        let x = |r: &[u8]| u16::from_be_bytes([r[4], r[5]]) as i32;
        let (from, to) = (all.iter().find(|r| r[1] == 0x41).unwrap(), all.iter().rfind(|r| r[1] == 0x43).unwrap());
        assert!((x(to) - x(from) - 14433).abs() < 15, "{}", x(to) - x(from));
        let f = frame_bodies(&[vec![(25.0, 35.0), (45.0, 35.0), (25.0, 35.0)]], &m, 1, true);
        let xs: Vec<_> = f.iter().flat_map(|(b, _)| b.chunks(REC).map(x).collect::<Vec<_>>()).collect();
        let w = xs.iter().max().unwrap() - xs.iter().min().unwrap();
        assert!((w - 14870).abs() < 15, "{w}");
    }

    #[test]
    fn a_long_job_goes_in_transfers_with_all_its_time() {
        let job = Job { sections: (0..200).map(|_| section(0.1, 200.0)).collect(), start: Pt::new(70.0, 70.0) };
        let (mut n, mut us) = (0, 0);
        job_bodies(&job, &laser(), &mut |_, t| {
            n += 1;
            us += t;
            true
        });
        assert!(n > 10 && us > 200 * 20_000, "{n} {us}");
        let mut n = 0;
        job_bodies(&job, &laser(), &mut |_, _| {
            n += 1;
            false
        });
        assert_eq!(n, 1, "a Stop ends it");
    }

    #[test]
    fn a_frame_never_burns() {
        let square = vec![(60.0, 60.0), (80.0, 60.0), (80.0, 80.0), (60.0, 80.0), (60.0, 60.0)];
        let (a, b) = (frame_bodies(&[square.clone()], &laser(), 2, true), frame_bodies(&[square], &laser(), 2, false));
        let all = |v: &[(Vec<u8>, u64)]| v.iter().flat_map(|(b, _)| b.chunks(REC).map(|r| r[1]).collect::<Vec<_>>()).collect::<Vec<_>>();
        assert!(all(&a).iter().chain(&all(&b)).all(|&op| op == 0x41));
        assert_eq!(all(&a).len(), all(&b).len() + 1);
        assert!(b.iter().all(|(_, us)| *us > 0));
    }
}
