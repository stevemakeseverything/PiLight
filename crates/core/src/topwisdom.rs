//! What a TopWisdom controller is asked and told over its USB cable. A first version from one owner's recording
//! (2026-12-23, PiLight#152), never run from PiLight on a real one. Jobs are `crate::topwisdom_job::usb`.
//!
//! The controller is a vendor-specific USB device with one bulk endpoint each way. What it's sent is XOR 0x63, like its
//! job files; its answers come plain. Numbers are those of the job file: 7 bits a byte, µm.
//!
//! Known, and used here: reading its work area and the head's position, moving the head with the laser off, a job, and
//! "start". Not known: pause, resume, stop, home, and how a running job is doing. Nothing here guesses at those.

use crate::ruida_job::read5;
use crate::topwisdom_job::{num, KEY};

pub const VID: u16 = 0x1FC9;
pub const PID: u16 = 0x201E;
pub const EP_OUT: u8 = 0x02;
pub const EP_IN: u8 = 0x82;

/// values it's asked for, µm
pub const BED: [u16; 2] = [0x0026, 0x0036];
pub const HEAD: [u16; 2] = [0x0421, 0x0431];

/// Run the job it was just sent.
pub const START: [u8; 4] = [0xE1, 0x04, 0xD1, 0x00];

/// As it goes down the cable.
pub fn wire(plain: &[u8]) -> Vec<u8> {
    plain.iter().map(|b| b ^ KEY).collect()
}

/// Ask for values.
pub fn ask(what: &[u16]) -> Vec<u8> {
    what.iter().flat_map(|w| [0xD4, 0, (w >> 8) as u8, *w as u8]).collect()
}

/// Before a move of the head: its speed (µm/s), and every power 0.
pub fn laser_off(speed: i64) -> Vec<u8> {
    let mut c = vec![0xC5, 2];
    c.extend(num(speed));
    for power in [1, 2, 8, 3] {
        c.extend([0xC0, power, 0, 0]);
    }
    c
}

/// Move the head to a place on the work area, µm. It answers (`Answer::Moved`) once it's there.
pub fn move_to(x: i64, y: i64) -> Vec<u8> {
    let mut c = vec![0x85];
    c.extend(num(x));
    c.extend(num(y));
    c
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Answer {
    Value(u16, i64),
    Moved,
}

/// The whole answers at the front of what came; they're taken out of `got`. Bytes that start no answer are dropped.
pub fn answers(got: &mut Vec<u8>) -> Vec<Answer> {
    let mut out = Vec::new();
    let mut at = 0;
    while at < got.len() {
        let b = &got[at..];
        match b {
            [0xD4, 1, hi, lo, v @ ..] if v.len() >= 5 => {
                out.push(Answer::Value(u16::from_be_bytes([*hi, *lo]), read5(v)));
                at += 9;
            }
            [0x85, v @ ..] if v.len() >= 10 => {
                out.push(Answer::Moved);
                at += 11;
            }
            // the rest is still on its way
            [0x85, ..] | [0xD4] | [0xD4, 1, ..] => break,
            _ => at += 1,
        }
    }
    got.drain(..at);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asks_and_moves() {
        assert_eq!(ask(&BED), [0xD4, 0, 0, 0x26, 0xD4, 0, 0, 0x36]);
        assert_eq!(wire(&ask(&HEAD)[..4]), [0xB7, 0x63, 0x67, 0x42]);
        assert_eq!(laser_off(50_000), [0xC5, 2, 0, 0, 3, 6, 0x50, 0xC0, 1, 0, 0, 0xC0, 2, 0, 0, 0xC0, 8, 0, 0, 0xC0, 3, 0, 0]);
        assert_eq!(move_to(10_000, 200_000), [0x85, 0, 0, 0, 0x4E, 0x10, 0, 0, 0xC, 0x1A, 0x40]);
    }

    #[test]
    fn reads_answers_in_pieces() {
        let value = |w: u16, v: i64| [&[0xD4, 1, (w >> 8) as u8, w as u8][..], &num(v)].concat();
        let all = [value(0x26, 400_000), value(0x36, 300_000)].concat();
        let mut got = all[..12].to_vec();
        assert_eq!(answers(&mut got), [Answer::Value(0x26, 400_000)]);
        got.extend(&all[12..]);
        assert_eq!(answers(&mut got), [Answer::Value(0x36, 300_000)]);
        assert!(got.is_empty());
        // something unknown in front, and a move that's done
        let mut got = [&[0x11, 0xD4, 0x05][..], &[0x85], &[0; 10], &[0xD4]].concat();
        assert_eq!(answers(&mut got), [Answer::Moved]);
        assert_eq!(got, [0xD4]);
    }
}
