//! G-code for Marlin firmware (3D printers with a laser head, Snapmaker). Written from Marlin's own documentation
//! (marlinfw.org: "Laser and Spindle Control", M3, M5, M106, G4, G28). Run on a Snapmaker Artisan by its owner (2027-01-01, PiLight#318).
//!
//! PiLight writes its jobs, frames and moves as GRBL G-code; `Marlin` turns them, line by line, into what Marlin takes:
//! - **power on each move**: with `M3 I` the S on a G1 is that move's power, and a G0 is always off. PiLight states S on
//!   every G1, so no move can run at a power left over from another;
//! - **the G on every line**: Marlin doesn't carry a G0/G1 on to the next line unless it was built to;
//! - **F on rapids**: Marlin has no rapid speed of its own, a G0 goes at the last F;
//! - no `$` lines and no M2.
//!
//! A Snapmaker Artisan (`Switch::Move`) differs: its maker's list of commands (wiki.snapmaker.com, "Snapmaker Artisan G-code
//! commands") has M3 with a power only, no `M3 I`; a job from LightBurn, which its owner runs it with, has no M3 at all
//! but `G1 … I S63.8`. A G0 turns the laser off there, and M410 is on the list of commands not to use.
//!
//! What it writes reads back as itself, so a job already in Marlin's form goes through unchanged.

use crate::gcode::num;
use crate::machine::Machine;

/// How the firmware switches the laser (Device Settings ▸ Controller, the driver's `laserPower` option).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Switch {
    /// `M3 I`, then S on every move
    Inline,
    /// no M3: `I S…` on every move (Snapmaker Artisan)
    Move,
    /// `M3 S…` before a cut and `M5` after it: Marlin stops the head for each
    OnOff,
    /// the laser is on the fan output: `M106 S…` / `M107`
    Fan,
}

impl Switch {
    pub fn of(m: &Machine) -> Self {
        match m.option("laserPower") {
            "move" => Switch::Move,
            "onOff" => Switch::OnOff,
            "fan" => Switch::Fan,
            _ => Switch::Inline,
        }
    }
    /// The beam off, once the moves before it are done.
    pub fn off(self) -> &'static str {
        if self == Switch::Fan { "M107" } else { "M5" }
    }
    /// The beam ready for the next move, at power `s` (none on `Inline`: each move brings its own).
    pub fn on(self, s: i64) -> String {
        match self {
            Switch::Inline => "M3 I S0".into(),
            // each move brings all of it
            Switch::Move => String::new(),
            Switch::OnOff => format!("M3 S{s}"),
            Switch::Fan => format!("M106 S{s}"),
        }
    }
}

/// The words of a line: letter and number ("I" alone has none).
pub fn words(line: &str) -> Vec<(char, Option<f64>)> {
    let mut out: Vec<(char, String)> = Vec::new();
    for c in line.chars().filter(|c| !c.is_whitespace()) {
        if c.is_ascii_alphabetic() {
            out.push((c.to_ascii_uppercase(), String::new()));
        } else if let Some(w) = out.last_mut() {
            w.1.push(c);
        }
    }
    out.into_iter().map(|(l, n)| (l, n.parse().ok())).collect()
}

/// The two GRBL `$` commands PiLight's own buttons send, as Marlin has them: a jog (laser off) and homing.
pub fn from_grbl(line: &str) -> Option<Vec<String>> {
    if line.trim() == "$H" {
        return Some(vec!["G28 X Y".into()]);
    }
    let w = words(line.trim().strip_prefix("$J=")?);
    let rel = !w.contains(&('G', Some(90.0)));
    let mut l = "G0".to_string();
    for (c, v) in w.iter().filter(|x| matches!(x.0, 'X' | 'Y' | 'Z' | 'A' | 'F')) {
        l += &format!(" {c}{}", num((*v)?));
    }
    Some(vec![if rel { "G91" } else { "G90" }.into(), l, "G90".into()])
}

pub struct Marlin {
    how: Switch,
    /// mm/min of a rapid move
    rapid: f64,
    /// the job's own G0–G3, S, F and whether M3 / M4 is on
    motion: u8,
    s: f64,
    f: f64,
    armed: bool,
    /// `M3 I` was sent, and not yet undone (`M5 I`)
    inline: bool,
    /// what the laser was last told: F, and the power it's on at (`OnOff`, `Fan`; 0: off)
    told_f: f64,
    on: i64,
    /// `Move`: where the last move ends, once known (X, Y, Z), and whether moves are relative
    at: [Option<f64>; 3],
    relative: bool,
}

/// `Move`: no single move is longer than this, in seconds. Without M410, Stop only works between moves.
const LONGEST: f64 = 0.5;

impl Marlin {
    pub fn new(m: &Machine) -> Self {
        Marlin { how: Switch::of(m), rapid: m.max_rate.max(1.0), motion: 0, s: 0.0, f: 0.0, armed: false, inline: false, told_f: 0.0, on: 0, at: [None; 3], relative: false }
    }

    pub fn all<'a>(m: &Machine, lines: impl IntoIterator<Item = &'a str>) -> Vec<String> {
        let mut t = Marlin::new(m);
        lines.into_iter().flat_map(|l| t.line(l)).collect()
    }

    /// One line of the job, as the lines Marlin gets (none, one or two).
    pub fn line(&mut self, raw: &str) -> Vec<String> {
        let line = raw.split(';').next().unwrap_or("").trim();
        if line.is_empty() {
            // a comment stays, for the saved file
            return if raw.trim().is_empty() { vec![] } else { vec![raw.trim().to_string()] };
        }
        if let Some(l) = from_grbl(line) {
            // a jog brings its own speed
            self.told_f = 0.0;
            self.at = [None; 3];
            return l;
        }
        if line.contains('$') || !line.starts_with(|c: char| c.is_ascii_alphabetic()) {
            return vec![];
        }
        let w = words(line);
        let g = w.iter().filter(|x| x.0 == 'G').filter_map(|x| x.1).map(|v| (v * 10.0).round() as i32).collect::<Vec<_>>();
        let code = w.iter().find(|x| x.0 == 'M').and_then(|x| x.1).map(|v| v as i32);
        let val = |l: char| w.iter().find(|x| x.0 == l).and_then(|x| x.1);
        match code {
            Some(3 | 4) => {
                self.armed = true;
                self.s = val('S').unwrap_or(self.s);
                // on where it's told on: `OnOff` and `Fan` wait for the first cut, so the beam never stands still for it
                self.inline = self.how == Switch::Inline;
                return if self.inline { vec![self.how.on(0)] } else { vec![] };
            }
            Some(5) => {
                let undo = std::mem::take(&mut self.inline);
                (self.armed, self.on) = (false, 0);
                // `M5 I` (Marlin back to a plain M3) goes with the M5 before it
                return match (undo, w.iter().any(|x| x.0 == 'I')) {
                    (true, _) => vec!["M5".into(), "M5 I".into()],
                    (false, true) => vec![],
                    (false, false) => vec![self.how.off().into()],
                };
            }
            Some(2 | 30) => return vec![],
            Some(106) if self.how == Switch::Fan => {
                (self.armed, self.s) = (true, val('S').unwrap_or(255.0));
                return vec![];
            }
            Some(107) if self.how == Switch::Fan => {
                (self.armed, self.on) = (false, 0);
                return vec![line.to_string()];
            }
            // anything else the laser's own G-code blocks say: as written
            Some(_) => return vec![line.to_string()],
            None => {}
        }
        for v in &g {
            if let 0 | 10 | 20 | 30 = v {
                self.motion = (v / 10) as u8;
            }
        }
        let moves = w.iter().any(|x| matches!(x.0, 'X' | 'Y' | 'Z' | 'A'));
        let other = g.iter().any(|v| !matches!(v, 0 | 10 | 20 | 30 | 900 | 910 | 210 | 200));
        if let Some(s) = val('S').filter(|_| !other) {
            self.s = s;
        }
        if let Some(f) = val('F').filter(|_| !other) {
            self.f = f;
        }
        if !moves || other {
            // G21, G90, G92 X0, G4, G28 …
            if g.iter().any(|v| matches!(v, 280 | 920 | 530..=599)) {
                self.at = [None; 3];
            }
            self.relative = if g.contains(&910) { true } else { self.relative && !g.contains(&900) };
            let bare = !g.is_empty() && g.iter().all(|v| matches!(v, 0 | 10 | 20 | 30));
            return if g.is_empty() || bare { vec![] } else { vec![line.to_string()] };
        }
        let mut out = Vec::new();
        for (v, code) in [(900, "G90"), (910, "G91"), (200, "G20"), (210, "G21")] {
            if g.contains(&v) {
                out.push(code.to_string());
            }
        }
        self.relative = if g.contains(&910) { true } else { self.relative && !g.contains(&900) };
        // a job already written this way has no M3: the move says it
        if self.how == Switch::Move && val('S').is_some() && w.iter().any(|x| *x == ('I', None)) {
            self.armed = true;
        }
        let cuts = self.motion != 0;
        let power = if cuts && self.armed { self.s.round().max(0.0) as i64 } else { 0 };
        if matches!(self.how, Switch::OnOff | Switch::Fan) && power != self.on {
            out.push(if power == 0 { self.how.off().into() } else { self.how.on(power) });
            self.on = power;
        }
        // a rapid goes at its own F if it has one (a jog's, a frame's way back)
        let f = if cuts { self.f } else { val('F').unwrap_or(self.rapid) };
        let short = if self.how == Switch::Move && self.motion <= 1 { self.pieces(&w, f) } else { vec![] };
        let mut last = String::new();
        for (c, v) in w.iter().filter(|x| matches!(x.0, 'X' | 'Y' | 'Z' | 'A' | 'I' | 'J' | 'R')) {
            if let Some(v) = v {
                last += &format!(" {c}{}", num(*v));
            }
        }
        for to in short.into_iter().chain([last]) {
            let mut l = format!("G{}{to}", self.motion);
            match self.how {
                Switch::Inline if cuts => l += &format!(" S{power}"),
                // on the rapids too (S0); an arc's I is its center
                Switch::Move if self.motion <= 1 => l += &format!(" I S{power}"),
                Switch::Move => l += &format!(" S{power}"),
                _ => {}
            }
            if f > 0.0 && f != self.told_f {
                l += &format!(" F{}", num(f));
                self.told_f = f;
            }
            out.push(l);
        }
        out
    }

    /// `Move`: the points to stop a long straight move at on its way, so that no part takes over `LONGEST` (none if it's
    /// short, or if where it starts isn't known). Keeps up with where the head is.
    fn pieces(&mut self, w: &[(char, Option<f64>)], f: f64) -> Vec<String> {
        let to = ['X', 'Y', 'Z'].map(|c| w.iter().find(|x| x.0 == c).and_then(|x| x.1));
        if self.relative {
            self.at = [None; 3];
            return vec![];
        }
        let from = self.at;
        for i in 0..3 {
            self.at[i] = to[i].or(from[i]);
        }
        // every axis that moves has to have been somewhere known; the rotary's own axis isn't followed
        if f <= 0.0 || w.iter().any(|x| x.0 == 'A') || (0..3).any(|i| to[i].is_some() && from[i].is_none()) {
            return vec![];
        }
        let by = |i: usize| to[i].zip(from[i]).map_or(0.0, |(t, a)| t - a);
        let secs = (0..3).map(|i| by(i).powi(2)).sum::<f64>().sqrt() / (f.min(self.rapid) / 60.0);
        // (a little over is left whole, so rounding can't split its own output again)
        let n = if secs > LONGEST * 1.05 { (secs / LONGEST).ceil().min(10_000.0) as usize } else { 1 };
        (1..n)
            .map(|k| {
                (0..3).filter(|&i| to[i].is_some()).map(|i| format!(" {}{}", ['X', 'Y', 'Z'][i], num(from[i].unwrap() + by(i) * k as f64 / n as f64))).collect()
            })
            .collect()
    }
}

/// The job as G-code for a Marlin laser.
pub fn emit(job: &crate::plan::Job, m: &Machine) -> String {
    // straight lines only: G2 / G3 are a build option of Marlin's
    let m = Machine { arc_fitting: false, dynamic_power: false, gcode: crate::machine::GcodeBlocks { fire_codes: true, ..m.gcode.clone() }, ..m.clone() };
    let lines = Marlin::all(&m, crate::gcode::emit_grbl(job, &m).lines());
    lines.join("\n") + "\n"
}

#[cfg(test)]
mod tests {
    use super::*;

    fn laser(how: &str) -> Machine {
        Machine { s_max: 255.0, max_rate: 6000.0, options: [("laserPower".to_string(), how.to_string())].into(), ..Default::default() }
    }
    const JOB: &str = "G21\nG90\nM4 S0\nM8\nG0X10Y10\nG1X20S128F600\nX20Y20\nG1X30S0\nG0X0Y0\nG1X5S64\nM9\nM5\nG0 X0 Y0\nM2";

    #[test]
    fn power_is_on_every_move_and_rapids_have_their_speed() {
        let g = Marlin::all(&laser("inline"), JOB.lines());
        assert_eq!(g, [
            "G21", "G90", "M3 I S0", "M8", "G0 X10 Y10 F6000", "G1 X20 S128 F600", "G1 X20 Y20 S128", "G1 X30 S0",
            "G0 X0 Y0 F6000", "G1 X5 S64 F600", "M9", "M5", "M5 I", "G0 X0 Y0 F6000",
        ]);
    }

    #[test]
    fn switched_lasers_are_off_for_every_rapid() {
        let g = Marlin::all(&laser("onOff"), JOB.lines());
        assert_eq!(g, [
            "G21", "G90", "M8", "G0 X10 Y10 F6000", "M3 S128", "G1 X20 F600", "G1 X20 Y20", "M5", "G1 X30",
            "G0 X0 Y0 F6000", "M3 S64", "G1 X5 F600", "M9", "M5", "G0 X0 Y0 F6000",
        ]);
        let f = Marlin::all(&laser("fan"), JOB.lines());
        assert_eq!(f, g.iter().map(|l| if l == "M5" { "M107".into() } else { l.replace("M3 S", "M106 S") }).collect::<Vec<_>>());
    }

    /// A Snapmaker Artisan, as LightBurn's own job for it: no M3, `I S…` on the move
    #[test]
    fn power_with_the_move_alone_and_no_long_moves() {
        let g = Marlin::all(&laser("move"), JOB.lines());
        assert_eq!(g, [
            "G21", "G90", "M8", "G0 X10 Y10 I S0 F6000", "G1 X15 I S128 F600", "G1 X20 I S128", "G1 X20 Y15 I S128", "G1 X20 Y20 I S128", "G1 X25 I S0", "G1 X30 I S0",
            "G0 X0 Y0 I S0 F6000", "G1 X5 I S64 F600", "M9", "M5", "G0 X0 Y0 I S0 F6000",
        ]);
        // 44.7 mm at 10 mm/s in nine parts, each at the full power, the speed on the first
        let g = Marlin::all(&laser("move"), ["M3 S0", "G0 X0 Y0", "G1 X40 Y20 S50 F600", "G1 X40 Y20.5", "M5"]);
        assert_eq!(g.len(), 1 + 9 + 1 + 1);
        assert_eq!((g[1].as_str(), g[2].as_str(), g[9].as_str(), g[10].as_str()), ("G1 X4.444 Y2.222 I S50 F600", "G1 X8.889 Y4.444 I S50", "G1 X40 Y20 I S50", "G1 X40 Y20.5 I S50"));
        // reading it again (the session does) doesn't split it further
        assert_eq!(Marlin::all(&laser("move"), g.iter().map(|s| s.as_str())), g);
        // after homing, or in relative moves, it doesn't know where the head is
        assert_eq!(Marlin::all(&laser("move"), ["G0 X0 Y0", "G28 X Y", "G1 X40 F600"])[2], "G1 X40 I S0 F600");
        assert_eq!(Marlin::all(&laser("move"), ["G0 X0 Y0", "G91", "G1 X40 F600", "G1 X40"]).len(), 4);
        // a faint frame
        assert_eq!(Marlin::all(&laser("move"), ["M5", "G0 X5 Y0", "M3 S3", "G1 X5 Y5 F3000", "M5"]), ["M5", "G0 X5 Y0 I S0 F6000", "G1 X5 Y5 I S3 F3000", "M5"]);
    }

    #[test]
    fn its_own_output_goes_through_unchanged() {
        for how in ["inline", "move", "onOff", "fan"] {
            let m = laser(how);
            let g = Marlin::all(&m, JOB.lines());
            assert_eq!(Marlin::all(&m, g.iter().map(|s| s.as_str())), g, "{how}");
        }
    }

    #[test]
    fn a_frame_has_the_laser_off_unless_it_asks_for_it() {
        let m = laser("inline");
        assert_eq!(Marlin::all(&m, ["G90", "M5", "G1 X5.000 Y0.000 F3000", "G1 X5.000 Y5.000 F3000"]), ["G90", "M5", "G1 X5 Y0 S0 F3000", "G1 X5 Y5 S0"]);
        assert_eq!(Marlin::all(&m, ["M5", "G0 X5 Y0", "M3 S3", "G1 X5 Y5 F3000", "M5"]), ["M5", "G0 X5 Y0 F6000", "M3 I S0", "G1 X5 Y5 S3 F3000", "M5", "M5 I"]);
    }

    #[test]
    fn jogs_and_homing_from_the_buttons() {
        assert_eq!(from_grbl("$J=G91 G21 X-5.000 Y0.000 F3000").unwrap(), ["G91", "G0 X-5 Y0 F3000", "G90"]);
        assert_eq!(from_grbl("$H").unwrap(), ["G28 X Y"]);
        assert!(from_grbl("$X").is_none() && from_grbl("G0 X5").is_none());
    }

    #[test]
    fn what_the_users_own_blocks_say_stays() {
        let m = laser("inline");
        assert_eq!(Marlin::all(&m, ["G28 X Y", "G4 P500", "M106 S255", "G92 X0 Y0", "$H", "$X", "; note", "M117 Go"]), ["G28 X Y", "G4 P500", "M106 S255", "G92 X0 Y0", "G28 X Y", "; note", "M117 Go"]);
    }
}
