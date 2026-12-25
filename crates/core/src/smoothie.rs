//! G-code for Smoothieware (K40s with a Smoothieboard, Cohesion3D and other upgrade boards). Written from Smoothieware's own
//! documentation (smoothieware.org: "Laser", "Supported G-codes", "GRBL mode"). Not yet run on a real one (2026-12-25).
//!
//! PiLight writes its jobs, frames and moves as GRBL G-code with S 0-1000; `Smoothie` turns them, line by line, into what
//! Smoothieware takes:
//! - **power**: S 0-1 is Smoothieware's own scale (`laser_module_maximum_s_value` 1.0). A power meant for GRBL would be full
//!   power there, so `ready` tells lines already written for it from all others, which are always scaled;
//! - **S on every cut**: the laser fires on any G1 with the last S, and before the first one at a power of its own (0.8).
//!   M5 doesn't change that. So each G1 states its power, 0 with the laser off, and the rapid after a cut sets it back to 0;
//! - **F for G0 and G1 apart**: Smoothieware keeps one speed for each;
//! - no `$` lines and no M2.
//!
//! Power follows the speed by itself there, as with GRBL's M4.

use crate::gcode::num;
use crate::machine::Machine;
use crate::marlin::words;

/// The first line of G-code whose powers are already on the board's scale.
pub const READY: &str = "; G-code for Smoothieware";

pub fn ready<'a>(lines: impl IntoIterator<Item = &'a str>) -> bool {
    lines.into_iter().take(5).any(|l| l.trim().starts_with(READY))
}

/// The S that means full power on the board (Device Settings, the driver's `fullPower` option); 1 unless its owner says so.
pub fn full(m: &Machine) -> f64 {
    m.option("fullPower").parse().ok().filter(|v: &f64| *v >= 1.0).unwrap_or(1.0)
}

/// The jogs PiLight's buttons send (`$J=…`), as Smoothieware has them: rapid moves, on which the laser is always off.
pub fn from_grbl(line: &str) -> Option<Vec<String>> {
    line.trim().starts_with("$J=").then(|| crate::marlin::from_grbl(line))?
}

pub struct Smoothie {
    s_max: f64,
    full: f64,
    /// mm/min of a rapid move
    rapid: f64,
    /// M3 / M5 go to the board too (a board that switches its laser supply with them)
    switches: bool,
    /// the job's own G0–G3, S, F and whether M3 / M4 is on
    motion: u8,
    s: f64,
    f: f64,
    armed: bool,
    on: bool,
    /// what the board was last told: F for G0 and for G1, and S
    told_f: [f64; 2],
    told_s: Option<String>,
}

impl Smoothie {
    pub fn new(m: &Machine) -> Self {
        Smoothie {
            s_max: m.s_max.max(1.0), full: full(m), rapid: m.max_rate.max(1.0), switches: m.option("laserEnable") == "m3", motion: 0, s: 0.0, f: 0.0, armed: false,
            on: false, told_f: [0.0; 2], told_s: None,
        }
    }

    /// The lines as the board gets them, `READY` first.
    pub fn all<'a>(m: &Machine, lines: impl IntoIterator<Item = &'a str>) -> Vec<String> {
        let mut t = Smoothie::new(m);
        std::iter::once(READY.to_string()).chain(lines.into_iter().flat_map(|l| t.line(l))).collect()
    }

    fn power(&self) -> String {
        let k = if self.armed { (self.s / self.s_max).clamp(0.0, 1.0) } else { 0.0 };
        let s = format!("{:.4}", k * self.full);
        s.trim_end_matches('0').trim_end_matches('.').to_string()
    }

    fn line(&mut self, raw: &str) -> Vec<String> {
        let line = raw.split(';').next().unwrap_or("").trim();
        if line.is_empty() {
            return if raw.trim().is_empty() { vec![] } else { vec![raw.trim().to_string()] };
        }
        if let Some(l) = from_grbl(line) {
            // a jog brings its own speed
            self.told_f[0] = 0.0;
            return l;
        }
        if line.contains('$') || !line.starts_with(|c: char| c.is_ascii_alphabetic()) {
            return vec![];
        }
        let w = words(line);
        let g = w.iter().filter(|x| x.0 == 'G').filter_map(|x| x.1).map(|v| (v * 10.0).round() as i32).collect::<Vec<_>>();
        let val = |l: char| w.iter().find(|x| x.0 == l).and_then(|x| x.1);
        match val('M').map(|v| v as i32) {
            Some(3 | 4) => {
                self.armed = true;
                self.s = val('S').unwrap_or(self.s);
                return if self.switches && !std::mem::replace(&mut self.on, true) { vec!["M3".into()] } else { vec![] };
            }
            Some(5) => {
                (self.armed, self.on) = (false, false);
                return vec!["M5".into()];
            }
            Some(2 | 30) => return vec![],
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
        if !other {
            self.s = val('S').unwrap_or(self.s);
            self.f = val('F').unwrap_or(self.f);
        }
        if !moves || other {
            // G21, G90, G92 X0, G4, G28 …
            let bare = g.iter().all(|v| matches!(v, 0 | 10 | 20 | 30));
            return if bare { vec![] } else { vec![line.to_string()] };
        }
        let mut out = Vec::new();
        for (v, code) in [(900, "G90"), (910, "G91"), (200, "G20"), (210, "G21")] {
            if g.contains(&v) {
                out.push(code.to_string());
            }
        }
        let cuts = self.motion != 0;
        let mut l = format!("G{}", self.motion);
        for (c, v) in w.iter().filter(|x| matches!(x.0, 'X' | 'Y' | 'Z' | 'A' | 'I' | 'J')) {
            if let Some(v) = v {
                l += &format!(" {c}{}", num(*v));
            }
        }
        let s = if cuts { self.power() } else { "0".into() };
        if cuts || self.told_s.as_deref() != Some("0") {
            l += &format!(" S{s}");
            self.told_s = Some(s);
        }
        // a rapid goes at its own F if it has one (a jog's, a frame's way back)
        let f = if cuts { self.f } else { val('F').unwrap_or(self.rapid) };
        let told = &mut self.told_f[usize::from(cuts)];
        if f > 0.0 && f != *told {
            l += &format!(" F{}", num(f));
            *told = f;
        }
        out.push(l);
        out
    }
}

/// The job as G-code for a Smoothieware laser.
pub fn emit(job: &crate::plan::Job, m: &Machine) -> String {
    let m = Machine { arc_fitting: false, gcode: crate::machine::GcodeBlocks { fire_codes: true, ..m.gcode.clone() }, ..m.clone() };
    Smoothie::all(&m, crate::gcode::emit_grbl(job, &m).lines()).join("\n") + "\n"
}

#[cfg(test)]
mod tests {
    use super::*;

    fn laser(options: &[(&str, &str)]) -> Machine {
        Machine { s_max: 1000.0, max_rate: 6000.0, options: options.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect(), ..Default::default() }
    }
    const JOB: &str = "G21\nG90\nM4 S0\nM8\nG0X10Y10\nG1X20S500F600\nX20Y20\nG1X30S0\nG0X0Y0\nG1X5S255F6000\nM9\nM5\nG0 X0 Y0\nM2";

    #[test]
    fn power_is_0_to_1_and_on_every_cut() {
        let g = Smoothie::all(&laser(&[]), JOB.lines());
        assert_eq!(g[1..], [
            "G21", "G90", "M8", "G0 X10 Y10 S0 F6000", "G1 X20 S0.5 F600", "G1 X20 Y20 S0.5", "G1 X30 S0", "G0 X0 Y0", "G1 X5 S0.255 F6000", "M9", "M5", "G0 X0 Y0 S0",
        ]);
        assert!(ready(g.iter().map(|s| s.as_str())) && !ready(JOB.lines()));
    }

    #[test]
    fn a_board_with_another_scale_and_one_that_wants_m3() {
        let g = Smoothie::all(&laser(&[("fullPower", "255"), ("laserEnable", "m3")]), JOB.lines()).join("\n");
        assert!(g.contains("\nM3\nM8\n") && g.contains("S127.5") && g.contains("M5"), "{g}");
        // nothing sensible chosen: the scale on which nothing can come out too strong
        for v in ["", "0", "x", "-5"] {
            assert_eq!(full(&laser(&[("fullPower", v)])), 1.0);
        }
    }

    #[test]
    fn never_above_full_power() {
        let g = Smoothie::all(&laser(&[]), ["M3 S5000", "G1 X5 F600", "G1 X6 S1000"]);
        assert_eq!(g[1..], ["G1 X5 S1 F600", "G1 X6 S1"]);
    }

    #[test]
    fn a_frame_has_the_laser_off_unless_it_asks_for_it() {
        let m = laser(&[]);
        // the power is stated though the laser is off: left out, the board would use its own
        assert_eq!(Smoothie::all(&m, ["G90", "M5", "G1 X5.000 Y0.000 F3000", "G1 X5.000 Y5.000 F3000"])[1..], ["G90", "M5", "G1 X5 Y0 S0 F3000", "G1 X5 Y5 S0"]);
        assert_eq!(Smoothie::all(&m, ["M5", "G0 X5 Y0", "M3 S20", "G1 X5 Y5 F3000", "M5"])[1..], ["M5", "G0 X5 Y0 S0 F6000", "G1 X5 Y5 S0.02 F3000", "M5"]);
    }

    #[test]
    fn jogs_and_the_users_own_blocks() {
        assert_eq!(from_grbl("$J=G91 G21 X-5.000 Y0.000 F3000").unwrap(), ["G91", "G0 X-5 Y0 F3000", "G90"]);
        assert!(from_grbl("$H").is_none() && from_grbl("G0 X5").is_none());
        assert_eq!(Smoothie::all(&laser(&[]), ["G28.2 X0", "G4 P500", "M106 S255", "G92 X0 Y0", "$X", "; note"])[1..], ["G28.2 X0", "G4 P500", "M106 S255", "G92 X0 Y0", "; note"]);
    }

    /// Whatever PiLight writes, no cut leaves its power to the board.
    #[test]
    fn a_real_job_states_every_power() {
        let m = laser(&[]);
        let mv = |x: f64, power: f64, rapid: bool| (x, power, rapid);
        let lines: Vec<String> = [mv(0.0, 0.0, true), mv(10.0, 1.0, false), mv(20.0, 0.004, false)]
            .iter()
            .map(|(x, p, r)| if *r { format!("G0X{x}") } else { format!("G1X{x}S{}F600", (p * 1000.0) as i64) })
            .collect();
        for l in Smoothie::all(&m, std::iter::once("M4").chain(lines.iter().map(|s| s.as_str()))) {
            if let Some(i) = l.starts_with("G1").then(|| l.find('S').expect("a power")) {
                let s: f64 = l[i + 1..].split(' ').next().unwrap().parse().unwrap();
                assert!((0.0..=1.0).contains(&s), "{l}");
            }
        }
    }
}
