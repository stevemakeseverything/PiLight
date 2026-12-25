//! A stand-in for a Smoothieware board with a laser, for PiLight's tests: one `ok` a line, a queue of moves, `?` and Ctrl-X
//! taken as they arrive, power 0-1 on G1 to G3 only, as Smoothieware's documentation says (smoothieware.org). A cut that
//! states no power goes at the last one, 0.8 before the first: that's what makes a forgotten S dangerous there.

use std::collections::VecDeque;

/// Moves it plans ahead, and what its serial buffer holds.
const MOVES: usize = 32;
const ROOM: usize = 256;

#[derive(Clone, Copy)]
struct Move {
    to: [f64; 3],
    /// mm/min
    feed: f64,
    power: f64,
}

pub struct Smoothie {
    /// `grbl_mode`: other words for the same answers
    pub grbl_mode: bool,
    /// it moves no further than this (soft endstops), and halts if told to
    pub limit: Option<f64>,
    /// it hears nothing any more (a cable that fell out)
    pub deaf: bool,
    line: Vec<u8>,
    lines: VecDeque<String>,
    out: String,
    moves: VecDeque<Move>,
    pos: [f64; 3],
    planned: [f64; 3],
    /// F of G0 and of G1
    feed: [f64; 2],
    s: f64,
    relative: bool,
    homing: bool,
    halted: bool,
    /// most lines it had at once, not yet answered
    pub most_waiting: usize,
    /// mm engraved, and power × mm
    pub burned_mm: f64,
    pub burned_power: f64,
    pub top_power: f64,
    /// every line it carried out, in order
    pub done: Vec<String>,
}

impl Smoothie {
    pub fn new(grbl_mode: bool) -> Self {
        Smoothie {
            grbl_mode, limit: None, deaf: false, line: vec![], lines: VecDeque::new(), out: "Smoothie\r\nok\r\n".into(), moves: VecDeque::new(), pos: [0.0; 3],
            planned: [0.0; 3], feed: [6000.0, 6000.0], s: 0.8, relative: false, homing: false, halted: false, most_waiting: 0, burned_mm: 0.0, burned_power: 0.0,
            top_power: 0.0, done: vec![],
        }
    }
    pub fn take_output(&mut self) -> String {
        std::mem::take(&mut self.out)
    }
    pub fn pos(&self) -> [f64; 3] {
        self.pos
    }
    pub fn moving(&self) -> bool {
        !self.moves.is_empty()
    }
    pub fn halted(&self) -> bool {
        self.halted
    }
    /// the beam, as it is now: only ever on during a cut
    pub fn beam(&self) -> f64 {
        self.moves.front().map_or(0.0, |m| m.power)
    }

    pub fn feed_bytes(&mut self, b: &[u8]) {
        if self.deaf {
            return;
        }
        for &c in b {
            match c {
                b'?' => self.status(),
                0x18 => {
                    self.halt();
                    (self.lines.clear(), self.line.clear());
                    self.out += if self.grbl_mode { "ALARM: Abort during cycle\r\n" } else { "HALTED, M999 or $X to exit HALT state\r\n" };
                }
                b'\n' | b'\r' => {
                    let l = String::from_utf8_lossy(&std::mem::take(&mut self.line)).trim().to_string();
                    if l.is_empty() {
                        self.out += "ok\r\n";
                        continue;
                    }
                    self.lines.push_back(l);
                    self.most_waiting = self.most_waiting.max(self.lines.len());
                    assert!(self.lines.iter().map(|l| l.len() + 1).sum::<usize>() <= ROOM, "more than it has room for: it would drop lines");
                }
                _ => self.line.push(c),
            }
        }
        self.run();
    }

    fn status(&mut self) {
        let state = if self.halted { "Alarm" } else if self.homing { "Home" } else if self.moves.is_empty() { "Idle" } else { "Run" };
        let [x, y, z] = self.pos;
        let f = if self.moves.is_empty() { "F:4000.0,100.0".into() } else { format!("F:{0:.1},{0:.1},100.0", self.moves[0].feed) };
        self.out += &format!("<{state}|MPos:{x:.4},{y:.4},{z:.4}|WPos:{x:.4},{y:.4},{z:.4}|{f}|L:{:.4}|S:{:.4}>\r\n", self.beam() * 100.0, self.s);
    }

    /// The kill button, or a limit switch.
    pub fn halt(&mut self) {
        self.moves.clear();
        self.planned = self.pos;
        self.homing = false;
        self.halted = true;
    }

    fn fail(&mut self, why: &str) {
        self.halt();
        self.out += &format!("{} {why}\r\nEntering Alarm/Halt state\r\n", if self.grbl_mode { "error:" } else { "Error:" });
    }

    pub fn tick(&mut self, mut dt: f64) {
        while dt > 0.0 {
            let Some(m) = self.moves.front().copied() else { break };
            let d = (0..3).map(|i| (m.to[i] - self.pos[i]).powi(2)).sum::<f64>().sqrt();
            let v = m.feed.max(1.0) / 60.0;
            let go = d.min(v * dt);
            if m.power > 0.0 {
                self.burned_mm += go;
                self.burned_power += go * m.power;
                self.top_power = self.top_power.max(m.power);
            }
            if go >= d - 1e-9 {
                self.pos = m.to;
                self.moves.pop_front();
            } else {
                for i in 0..3 {
                    self.pos[i] += (m.to[i] - self.pos[i]) * go / d;
                }
            }
            dt -= (go / v).max(1e-6);
            self.run();
        }
        self.run();
    }

    /// Carry out the waiting lines, as far as they don't have to wait.
    fn run(&mut self) {
        while let Some(l) = self.lines.front().cloned() {
            let word = |c: char| l.split_whitespace().skip(1).find(|w| w.starts_with(c)).and_then(|w| w[1..].parse::<f64>().ok());
            let code = l.split_whitespace().next().unwrap_or("").to_string();
            if self.halted && !matches!(code.as_str(), "$X" | "$H" | "M999" | "M5" | "M115") {
                self.out += if self.grbl_mode { "error:Alarm lock\r\n" } else { "!!\r\n" };
                self.lines.pop_front();
                continue;
            }
            if matches!(code.as_str(), "M400" | "$H" | "G4") && !self.moves.is_empty() {
                return;
            }
            let mut answer = "ok\r\n";
            match code.as_str() {
                "G0" | "G1" | "G2" | "G3" => {
                    if self.moves.len() >= MOVES {
                        return;
                    }
                    let cuts = code != "G0";
                    let k = usize::from(cuts);
                    self.feed[k] = word('F').unwrap_or(self.feed[k]);
                    self.s = word('S').unwrap_or(self.s);
                    let mut to = self.planned;
                    for (i, c) in ['X', 'Y', 'Z'].into_iter().enumerate() {
                        if let Some(v) = word(c) {
                            to[i] = if self.relative { to[i] + v } else { v };
                        }
                    }
                    if self.limit.is_some_and(|m| to[0] > m || to[1] > m) {
                        self.lines.pop_front();
                        self.fail("Soft Endstop X was exceeded - reset or $X or M999 required");
                        continue;
                    }
                    self.planned = to;
                    self.moves.push_back(Move { to, feed: self.feed[k], power: if cuts { self.s } else { 0.0 } });
                }
                "$H" => {
                    self.halted = false;
                    if !self.homing {
                        self.homing = true;
                        self.planned = [0.0, 0.0, self.planned[2]];
                        self.moves.push_back(Move { to: self.planned, feed: 3000.0, power: 0.0 });
                        return;
                    }
                    self.homing = false;
                }
                // says nothing at all when there's nothing to unlock
                "$X" if self.halted => {
                    self.halted = false;
                    self.out += "[Caution: Unlocked]\r\n";
                }
                "$X" => answer = "",
                "$I" => {
                    self.out += "[GC:G0 G54 G17 G21 G90 G94 M0 M5 M9 T0 F4000.0000 S0.8000]\r\n";
                    answer = "";
                }
                "G90" => self.relative = false,
                "G91" => self.relative = true,
                "G92" => {
                    for (i, c) in ['X', 'Y', 'Z'].into_iter().enumerate() {
                        if let Some(v) = word(c) {
                            (self.planned[i], self.pos[i]) = (v, v);
                        }
                    }
                }
                "M115" => {
                    self.out += &format!(
                        "FIRMWARE_NAME:Smoothieware, FIRMWARE_URL:http%3A//smoothieware.org, FIRMWARE_VERSION:edge-test, PROTOCOL_VERSION:1.0, X-AXES:3, X-GRBL_MODE:{0}, X-ARCS:1, X-CNC:{0}\r\n",
                        u8::from(self.grbl_mode)
                    )
                }
                c if c.starts_with('$') => answer = "error:Invalid statement\r\n",
                c if !c.starts_with(|c: char| c.is_ascii_uppercase()) => panic!("it got a line it can't read: {l}"),
                _ => {}
            }
            self.out += answer;
            self.lines.pop_front();
            self.done.push(l);
        }
    }
}
