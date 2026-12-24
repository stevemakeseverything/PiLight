//! Job and frame files for WeCreat's Lumos lasers: G-code in the form WeCreat's own app sends over Wi-Fi, from recordings
//! of it with a Lumos Fiber 50W (2026-12-24). Not yet run on a real laser from PiLight.
//!
//! - fills and pictures run as `M1S0` / `M4S1000`, lines as `M1S1` / `M3S1000`; before each layer `M38F48` (the source's
//!   frequency, kHz: the only one seen), `G0F15000` and the layer's speed;
//! - G0 and G1 each keep an F of their own;
//! - a frame is moves at S0 with the red light on (`M15S0`, `M19S1`), so the laser itself is off.

use std::fmt::Write;

use crate::gcode::num;
use crate::machine::{GcodeBlocks, Machine};
use crate::model::LayerMode;
use crate::plan::Job;

/// The first lines of every file: the laser may read them.
const HEAD: &str = ";wecreat 3.0.8\n;canvas border: 0 0 116 116\n";
const START: &str = "M15S1\nM107X-58Y-58\nM57A450B30\nM19S0\nM18S0\nG90\nM11S0.025\nG4P1\nM46A1B0\nG0X58Y58\nM59A180B56C230\nM25S1\nM26S1\nM24S15";
const END: &str = "G0X58Y58\nM9\nG1S0\nM5\nG90\nM6";
const FREQUENCY: &str = "M38F48";
/// Between fill lines, and between lines and shapes, mm/min.
pub const RASTER_JUMP: f64 = 300_000.0;
const LINE_JUMP: f64 = 15_000.0;
/// A fill line starts and ends this far past the shape with the laser off, mm.
pub const RUN_UP: f64 = 1.0;
const FRAME_SPEED: f64 = 480_000.0;

/// A line that sets the mode, frequency or speed: PiLight writes its own for each layer.
fn is_mode(l: &str) -> bool {
    let l = l.replace(' ', "").to_ascii_uppercase();
    ["M1S", "M3S", "M4S", "M38", "G0F", "G1F"].iter().any(|p| l.starts_with(p))
}

/// The design point on the laser, if it's inside the field (run-ups and jumps are kept inside).
fn at(m: &Machine, x: f64, y: f64, lit: bool) -> Result<(f64, f64), String> {
    let (mx, my) = m.to_machine(x, y);
    let (cx, cy) = (mx.clamp(0.0, m.bed_w), my.clamp(0.0, m.bed_h));
    // NaN too
    if lit && !((mx - cx).abs() < 0.05 && (my - cy).abs() < 0.05) {
        return Err("The job runs off the work area. Move it inside, then try again.".into());
    }
    Ok((cx, cy))
}

/// The point `RUN_UP` past `b`, coming from `a`.
fn past(a: (f64, f64), b: (f64, f64)) -> (f64, f64) {
    let d = (b.0 - a.0).hypot(b.1 - a.1);
    if d < 1e-9 { b } else { (b.0 + (b.0 - a.0) / d * RUN_UP, b.1 + (b.1 - a.1) / d * RUN_UP) }
}

/// A jump and the moves up to the next one. A fill's burning row gets WeCreat's run-up and run-out, laser off: PiLight
/// plans a galvo's rows without any.
fn stroke(out: &mut String, m: &Machine, landed: Option<(f64, f64)>, moves: &[crate::plan::Mv], raster: bool, jump: f64) -> Result<(), String> {
    // power and speed are said again after every jump
    let mut said = None;
    let mut go = |out: &mut String, x: f64, y: f64, power: f64, feed: f64| -> Result<(), String> {
        let (x, y) = at(m, x, y, power > 0.0)?;
        let now = ((power * m.s_max).round().clamp(0.0, m.s_max) as i64, feed.round().max(1.0) as i64);
        let _ = write!(out, "G1X{}Y{}", num(x), num(y));
        if said != Some(now) {
            let _ = write!(out, "S{}F{}", now.0, now.1);
            said = Some(now);
        }
        out.push('\n');
        Ok(())
    };
    if let Some(p) = landed {
        let run_up = moves.first().filter(|v| raster && v.power > 0.0);
        let q = run_up.map_or(p, |v| past((v.x, v.y), p));
        let (x, y) = at(m, q.0, q.1, false)?;
        let _ = writeln!(out, "G0X{}Y{}F{}", num(x), num(y), num(jump));
        if let Some(v) = run_up {
            // what burns starts here, so this point has to be on the work area
            at(m, p.0, p.1, true)?;
            go(out, p.0, p.1, 0.0, v.feed)?;
        }
    }
    for v in moves {
        go(out, v.x, v.y, v.power, v.feed)?;
    }
    if let Some(v) = moves.last().filter(|v| raster && v.power > 0.0) {
        let before = if moves.len() > 1 { Some((moves[moves.len() - 2].x, moves[moves.len() - 2].y)) } else { landed };
        if let Some(b) = before {
            let e = past(b, (v.x, v.y));
            go(out, e.0, e.1, 0.0, v.feed)?;
        }
    }
    Ok(())
}

/// The job as the laser's own file.
pub fn job_gcode(job: &Job, m: &Machine) -> Result<String, String> {
    let mut out = String::from(HEAD);
    let own = GcodeBlocks::lines(&m.gcode.start);
    let start = if own.is_empty() { GcodeBlocks::lines(START) } else { own };
    for l in start.iter().filter(|l| !is_mode(l)) {
        let _ = writeln!(out, "{l}");
    }
    let mut lines_mode = None;
    for sec in &job.sections {
        let raster = matches!(sec.layer.mode, LayerMode::Fill | LayerMode::Image);
        let list = sec.moves.list();
        let Some(feed) = list.iter().find(|v| !v.rapid).map(|v| v.feed) else { continue };
        if lines_mode != Some(!raster) {
            out.push_str(if raster { "M1S0\nM4S1000\n" } else { "M1S1\nM3S1000\n" });
            lines_mode = Some(!raster);
        }
        let _ = writeln!(out, "{FREQUENCY}\nG0F{}\nG1F{}", num(LINE_JUMP), num(feed.round()));
        let jump = if raster { RASTER_JUMP } else { LINE_JUMP };
        // the moves between two jumps, from where the first jump lands
        let mut i = 0;
        while i < list.len() {
            let landed = list[i].rapid.then(|| (list[i].x, list[i].y));
            let from = i + landed.is_some() as usize;
            let to = (from..list.len()).find(|&k| list[k].rapid).unwrap_or(list.len());
            stroke(&mut out, m, landed, &list[from..to], raster, jump)?;
            i = to;
        }
    }
    if lines_mode.is_none() {
        return Err("Nothing to burn in this job.".into());
    }
    let own = GcodeBlocks::lines(&m.gcode.end);
    for l in if own.is_empty() { GcodeBlocks::lines(END) } else { own } {
        let _ = writeln!(out, "{l}");
    }
    Ok(out)
}

/// A frame of these paths (design mm): the red light goes round them until the laser is told to stop. Every move is at S0.
pub fn frame_gcode(paths: &[Vec<(f64, f64)>], m: &Machine) -> Result<String, String> {
    let mut out = String::from(HEAD);
    out.push_str("M15S0\nM107X-58Y-58\nM19S1\nM18S0\nM11S0.2\nG90\nM3S100\n#headed\n\nM3S1000\n");
    let f = num(FRAME_SPEED);
    let mut any = false;
    for p in paths.iter().filter(|p| p.len() > 1) {
        any = true;
        let _ = writeln!(out, "M38F\nG0F{f}\nG1F{f}");
        for (i, &(x, y)) in p.iter().enumerate() {
            let (x, y) = at(m, x, y, true).map_err(|_| "The frame runs off the work area.".to_string())?;
            let _ = match i {
                0 => writeln!(out, "G0X{}Y{}F{f}", num(x), num(y)),
                1 => writeln!(out, "G1X{}Y{}S0F{f}", num(x), num(y)),
                _ => writeln!(out, "G1X{}Y{}", num(x), num(y)),
            };
        }
        out.push('\n');
    }
    if any { Ok(out) } else { Err("Nothing to frame.".into()) }
}

/// The job's time at its speeds, ms (no acceleration).
pub fn estimate_ms(job: &Job) -> u64 {
    let mut s = 0.0;
    let mut from: Option<(f64, f64)> = None;
    for sec in &job.sections {
        let raster = matches!(sec.layer.mode, LayerMode::Fill | LayerMode::Image);
        for v in sec.moves.list().iter() {
            let feed = if !v.rapid { v.feed } else if raster { RASTER_JUMP } else { LINE_JUMP };
            if let Some((x, y)) = from {
                s += (v.x - x).hypot(v.y - y) / feed.max(1.0) * 60.0;
            }
            from = Some((v.x, v.y));
        }
    }
    (s * 1000.0) as u64
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::machine::Origin;
    use crate::model::Layer;
    use crate::plan::{Mv, Section};

    fn lumos() -> Machine {
        Machine { bed_w: 116.0, bed_h: 116.0, origin: Origin::RearLeft, s_max: 1000.0, family: "wecreat".into(), ..Machine::default() }
    }
    fn mv(x: f64, y: f64, power: f64, rapid: bool) -> Mv {
        Mv { x, y, power, feed: 18000.0, rapid }
    }
    fn section(mode: LayerMode, moves: Vec<Mv>) -> Section {
        Section { layer: Layer { mode, ..Default::default() }, moves: moves.into(), depth: 0.0, repeat: 1 }
    }

    /// A fill line, then a line, as WeCreat's app wrote them (it leaves out an X or Y that stays the same, and a speed
    /// already said).
    #[test]
    fn writes_a_job_as_wecreats_app_does() {
        let fill = section(LayerMode::Fill, vec![mv(44.22, 44.04, 0.0, true), mv(64.877, 44.04, 0.5, false)]);
        let line = section(LayerMode::Line, vec![mv(44.22, 44.04, 0.0, true), mv(64.842, 44.04, 0.5, false), mv(64.842, 65.196, 0.5, false)]);
        let job = Job { sections: vec![fill, line], ..Default::default() };
        let want = format!(
            "{HEAD}{START}\nM1S0\nM4S1000\nM38F48\nG0F15000\nG1F18000\nG0X43.22Y44.04F300000\nG1X44.22Y44.04S0F18000\nG1X64.877Y44.04S500F18000\nG1X65.877Y44.04S0F18000\n\
             M1S1\nM3S1000\nM38F48\nG0F15000\nG1F18000\nG0X44.22Y44.04F15000\nG1X64.842Y44.04S500F18000\nG1X64.842Y65.196\n{END}\n"
        );
        assert_eq!(job_gcode(&job, &lumos()).unwrap(), want);
        // the device file's start block ends with a mode and speed of its own: PiLight writes the layer's instead
        let mut m = lumos();
        m.gcode.start = format!("{START}\nM1S1\nM3S1000\nM38F48\nG0F15000\nG1F120");
        assert_eq!(job_gcode(&job, &m).unwrap(), want);
    }

    #[test]
    fn stays_on_the_work_area() {
        // a run-up past the edge stops at it; a burn past it is refused
        let run_up = section(LayerMode::Fill, vec![mv(0.5, 5.0, 0.0, true), mv(10.0, 5.0, 0.5, false)]);
        let g = job_gcode(&Job { sections: vec![run_up], ..Default::default() }, &lumos()).unwrap();
        assert!(g.contains("G0X0Y5F300000\nG1X0.5Y5S0") && !g.contains("G0X-") && !g.contains("G1X-"), "{g}");
        for bad in [120.0, f64::NAN] {
            for mode in [LayerMode::Line, LayerMode::Fill] {
                let s = section(mode, vec![mv(5.0, 5.0, 0.0, true), mv(bad, 5.0, 0.5, false)]);
                assert!(job_gcode(&Job { sections: vec![s], ..Default::default() }, &lumos()).is_err());
            }
            assert!(frame_gcode(&[vec![(5.0, 5.0), (bad, 5.0)]], &lumos()).is_err());
        }
        assert!(job_gcode(&Job::default(), &lumos()).is_err());
    }

    #[test]
    fn a_frame_never_fires() {
        let sq = vec![(10.0, 10.0), (30.0, 10.0), (30.0, 30.0), (10.0, 10.0)];
        let g = frame_gcode(&[sq.clone(), sq], &lumos()).unwrap();
        assert_eq!(g.matches("G0X10Y10F480000\nG1X30Y10S0F480000\nG1X30Y30\nG1X10Y10\n").count(), 2, "{g}");
        assert!(g.contains("M15S0\n") && g.contains("M19S1\n"), "the red light, not the laser");
        assert!(g.lines().filter(|l| l.starts_with("G1") && l.contains('S')).all(|l| l.contains("S0")));
    }
}
