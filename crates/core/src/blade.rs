//! Blade cutters (vinyl cutters and drag knives): a swivel blade whose tip trails a little behind the point the head
//! moves, so each sharp corner gets a small arc round it that swings the tip to the new direction (the user, 2026-12-21,
//! PiLight#38). Closed shapes can carry on past their start (overcut) so they come away cleanly, and a layer can add a
//! weeding box round its shapes.
//!
//! PiLight only writes these jobs to a file, as HPGL (.plt) for stock vinyl cutters or G-code for GRBL conversions; it
//! doesn't run them (`src-tauri/src/connect.rs` refuses to connect).
use std::fmt::Write;

use serde::{Deserialize, Serialize};

use crate::gcode::num;
use crate::geom::{path_bbox, BBox};
use crate::machine::{GcodeBlocks, LaserKind, Machine};
use crate::model::{Item, Layer, LayerMode, Path, Pt};
use crate::moves::Moves;
use crate::plan::{with_overcut, Builder, Job, Mv};

/// The line every blade G-code file starts with. The app never streams G-code that has it.
pub const MARK: &str = "; PiLight blade cutter job";

/// A layer's blade settings; its speed is the layer's own.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BladeCut {
    /// how far the blade's tip trails behind its pivot, mm (0 for a fixed knife)
    pub offset: f64,
    /// carry closed cuts on past their start, mm
    pub overcut: f64,
    /// corners sharper than this (degrees of turn) get the swivel arc; gentler ones are cut straight on
    pub corner_angle: f64,
    /// a rectangle round the layer's shapes, cut last, to weed inside
    pub weed_box: bool,
    /// how far the weeding box is from the shapes, mm
    pub weed_margin: f64,
}

impl Default for BladeCut {
    fn default() -> Self {
        BladeCut { offset: 0.25, overcut: 1.0, corner_angle: 10.0, weed_box: false, weed_margin: 5.0 }
    }
}

/// What the cutter takes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BladeFormat {
    /// HPGL, as most vinyl cutters take (.plt)
    #[default]
    Hpgl,
    /// G-code for a GRBL board
    Gcode,
}

/// The cutter's own settings, the same for every layer.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BladeMachine {
    pub format: BladeFormat,
    /// HPGL: cutting force (FS), 0 = leave it as set on the cutter
    pub force: f64,
    /// G-code: the Z the blade cuts at and travels at, and how fast it goes down (mm/min)
    pub z_down: f64,
    pub z_up: f64,
    pub plunge_feed: f64,
    /// G-code: what lowers and lifts the blade when it's on a servo or solenoid, not Z (both empty: use Z)
    pub down_cmd: String,
    pub up_cmd: String,
    /// G-code with Z: how far the blade comes up while it swings round a corner, mm (0: it swings at full depth). Its
    /// tip has to stay in the material, or it wouldn't turn.
    pub corner_lift: f64,
    /// a short cut beside the design first, so the blade already points along the first cut
    pub line_up: bool,
    /// HPGL: the cutter takes Y before X
    pub swap_xy: bool,
    /// HPGL: what the file starts and ends with, in place of `HPGL_START` and `HPGL_END` (empty: those)
    pub hpgl_start: String,
    pub hpgl_end: String,
}

pub const HPGL_START: &str = "IN;PA;SP1;";
pub const HPGL_END: &str = "SP0;";

/// The biggest blade offset, mm: heavy knives for thick material reach about 6.
const MAX_OFFSET: f64 = 10.0;

/// The power of a move that only swings the blade round its tip (a cut's is 1): `gcode` lifts the blade for these.
const SWING: f64 = 0.5;

impl Default for BladeMachine {
    fn default() -> Self {
        BladeMachine { format: BladeFormat::Hpgl, force: 0.0, z_down: 0.0, z_up: 3.0, plunge_feed: 300.0, down_cmd: String::new(), up_cmd: String::new(), corner_lift: 0.0, line_up: true, swap_xy: false, hpgl_start: String::new(), hpgl_end: String::new() }
    }
}

pub fn is_blade(m: &Machine) -> bool {
    m.kind == LaserKind::Blade
}

/// HPGL plotter units: 40 to the mm.
const PER_MM: f64 = 40.0;

/// Why a layer can't be cut as it's set.
pub fn check(layer: &Layer, items: &[&Item], m: &Machine) -> Result<(), String> {
    let (c, p, name) = (&layer.blade, &m.blade, &layer.name);
    if m.motion != crate::machine::Motion::Gantry {
        return Err("A blade cutter needs a gantry. Change it in Device Settings.".into());
    }
    if p.format == BladeFormat::Gcode && m.controller != crate::machine::Controller::Grbl {
        return Err("G-code for a blade cutter needs a GRBL controller. Change it in Device Settings, or save HPGL.".into());
    }
    if layer.mode != LayerMode::Line || items.iter().any(|i| matches!(i, Item::Image(_))) {
        return Err(format!("Layer '{name}': a blade cutter only cuts lines. Set the layer to Cut, or turn its output off."));
    }
    if [c.offset, c.overcut, c.corner_angle, c.weed_margin, p.force, p.z_down, p.z_up, p.plunge_feed, p.corner_lift, layer.speed].iter().any(|v| !v.is_finite()) {
        return Err(format!("Layer '{name}': one of the blade settings isn't a number."));
    }
    if c.offset < 0.0 || c.offset > MAX_OFFSET || c.overcut < 0.0 || c.weed_margin < 0.0 || !(0.0..=180.0).contains(&c.corner_angle) {
        return Err(format!("Layer '{name}': the blade offset has to be 0 to {MAX_OFFSET} mm, the corner angle 0 to 180°, and the overcut and weeding margin can't be negative."));
    }
    if layer.speed * 60.0 < 1.0 {
        return Err(format!("Layer '{name}': the speed has to be above 0."));
    }
    if p.format == BladeFormat::Gcode {
        let (down, up) = (p.down_cmd.trim(), p.up_cmd.trim());
        if down.is_empty() != up.is_empty() {
            return Err("Fill in both blade commands, down and up, or leave both empty to use Z.".into());
        }
        if down.is_empty() && (p.z_up <= p.z_down || p.plunge_feed < 1.0) {
            return Err("The blade's travel height has to be above its cutting height, and its plunge speed above 0.".into());
        }
        if down.is_empty() && (p.corner_lift < 0.0 || p.z_down + p.corner_lift > p.z_up) {
            return Err("The blade's lift at corners has to be 0 or more, and no higher than its travel height.".into());
        }
        if !down.is_empty() && down.eq_ignore_ascii_case(up) {
            return Err("The blade's down and up commands are the same.".into());
        }
    }
    Ok(())
}

fn unit(a: Pt, b: Pt) -> Option<(f64, f64)> {
    let l = a.dist(b);
    (l > 1e-9).then(|| ((b.x - a.x) / l, (b.y - a.y) / l))
}

/// The line the pivot follows so the trailing tip cuts `pts`: every point pushed `r` on along the way it's cut, and
/// at a corner turning more than `min_turn` (radians) an arc of radius `r` round it that swings the blade round.
pub fn swivel(pts: &[Pt], r: f64, min_turn: f64) -> Vec<Pt> {
    swivel_marked(pts, r, min_turn).into_iter().map(|(p, _)| p).collect()
}

/// The turn from one direction to another the short way, radians.
fn turn_between(a: (f64, f64), b: (f64, f64)) -> f64 {
    (a.0 * b.1 - a.1 * b.0).atan2(a.0 * b.0 + a.1 * b.1)
}

/// The points after the first of an arc of radius `r` round the blade's tip, from direction `from` on by `turn`.
fn swing(tip: Pt, r: f64, from: (f64, f64), turn: f64) -> Vec<Pt> {
    let a0 = from.1.atan2(from.0);
    // about every 10 degrees
    let steps = (turn.abs() / 10f64.to_radians()).ceil().max(1.0) as usize;
    (1..=steps)
        .map(|k| {
            let a = a0 + turn * k as f64 / steps as f64;
            Pt::new(tip.x + r * a.cos(), tip.y + r * a.sin())
        })
        .collect()
}

/// `swivel`, each point with whether the way to it only swings the blade.
fn swivel_marked(pts: &[Pt], r: f64, min_turn: f64) -> Vec<(Pt, bool)> {
    // without repeats, which have no direction
    let mut p: Vec<Pt> = Vec::with_capacity(pts.len());
    for &q in pts {
        if p.last().map_or(true, |l: &Pt| l.dist(q) > 1e-9) {
            p.push(q);
        }
    }
    if p.len() < 2 || r <= 0.0 {
        return p.into_iter().map(|q| (q, false)).collect();
    }
    let at = |q: Pt, d: (f64, f64)| Pt::new(q.x + r * d.0, q.y + r * d.1);
    let dirs: Vec<(f64, f64)> = p.windows(2).filter_map(|w| unit(w[0], w[1])).collect();
    let mut out = vec![(at(p[0], dirs[0]), false)];
    for i in 0..dirs.len() {
        let corner = p[i + 1];
        out.push((at(corner, dirs[i]), false));
        let Some(&next) = dirs.get(i + 1) else { break };
        let turn = turn_between(dirs[i], next);
        if turn.abs() > min_turn {
            out.extend(swing(corner, r, dirs[i], turn).into_iter().map(|q| (q, true)));
        } else {
            out.push((at(corner, next), false));
        }
    }
    out
}

/// How many of the other shapes' boxes hold this one's: shapes inside others are cut first, so the vinyl round them
/// hasn't been loosened yet.
fn depth(i: usize, boxes: &[BBox]) -> usize {
    let b = &boxes[i];
    boxes
        .iter()
        .enumerate()
        .filter(|&(j, o)| j != i && o.min_x <= b.min_x && o.min_y <= b.min_y && o.max_x >= b.max_x && o.max_y >= b.max_y && (o.max_x - o.min_x) * (o.max_y - o.min_y) > (b.max_x - b.min_x) * (b.max_y - b.min_y))
        .count()
}

/// Plan a layer's cuts: the deepest inside first, then the nearest, each a cut of its own (the blade lifts between),
/// and the weeding box last.
pub(crate) fn plan(b: &mut Builder, paths: &[Path], layer: &Layer) {
    let s = &layer.blade;
    let feed = layer.speed * 60.0;
    let mut cuts: Vec<Path> = paths.to_vec();
    let boxes: Vec<BBox> = cuts.iter().map(path_bbox).collect();
    let depths: Vec<usize> = (0..cuts.len()).map(|i| depth(i, &boxes)).collect();
    let mut left: Vec<usize> = (0..cuts.len()).collect();
    let min_turn = s.corner_angle.to_radians();
    while !left.is_empty() {
        let deepest = left.iter().map(|&i| depths[i]).max().unwrap_or(0);
        let near = |i: usize| cuts[i].pts.iter().map(|p| p.dist(b.pos)).fold(f64::INFINITY, f64::min);
        let k = (0..left.len()).filter(|&k| depths[left[k]] == deepest).min_by(|&x, &y| near(left[x]).total_cmp(&near(left[y]))).unwrap_or(0);
        let path = std::mem::take(&mut cuts[left.remove(k)]);
        let seq = if path.closed {
            // start at the corner nearest the head, round and back to it, then on past it
            let n = path.pts.len();
            let at = (0..n).min_by(|&x, &y| path.pts[x].dist(b.pos).total_cmp(&path.pts[y].dist(b.pos))).unwrap_or(0);
            let mut seq: Vec<Pt> = (0..=n).map(|i| path.pts[(at + i) % n]).collect();
            if s.overcut > 0.0 {
                seq = with_overcut(seq, s.overcut);
            }
            seq
        } else {
            let back = path.pts[path.pts.len() - 1].dist(b.pos) < path.pts[0].dist(b.pos);
            if back { path.pts.iter().rev().copied().collect() } else { path.pts.clone() }
        };
        cut(b, &swivel_marked(&seq, s.offset, min_turn), feed);
    }
    if s.weed_box && !paths.is_empty() {
        let mut bb = BBox::empty();
        paths.iter().flat_map(|p| &p.pts).for_each(|q| bb.add(*q));
        let m = s.weed_margin;
        let (x0, y0, x1, y1) = (bb.min_x - m, bb.min_y - m, bb.max_x + m, bb.max_y + m);
        let mut seq = vec![Pt::new(x0, y0), Pt::new(x1, y0), Pt::new(x1, y1), Pt::new(x0, y1), Pt::new(x0, y0)];
        if s.overcut > 0.0 {
            seq = with_overcut(seq, s.overcut);
        }
        cut(b, &swivel_marked(&seq, s.offset, min_turn), feed);
    }
}

fn cut(b: &mut Builder, seq: &[(Pt, bool)], feed: f64) {
    if seq.len() < 2 {
        return;
    }
    b.pierce(seq[0].0);
    seq[1..].iter().for_each(|&(q, swings)| b.cut(q, if swings { SWING } else { 1.0 }, feed));
}

/// Point the blade along each cut before it starts (the user, 2026-12-25). It lands pointing the way the last cut
/// ended, so its tip wouldn't be where the cut begins: lower it with the tip there, then swing it round. What it points
/// at before the first cut isn't known, so that one gets a short straight cut beside the design first (`line_up`), as
/// near as there's room for on the work area. On the finished job, so none of this counts in where it's placed. Returns
/// what the user should know.
pub(crate) fn line_up(job: &mut Job, m: &Machine) -> Option<String> {
    let mut heading: Option<(f64, f64)> = None;
    let mut said = None;
    let mut bb = BBox::empty();
    if m.blade.line_up {
        job.sections.iter().flat_map(|s| s.moves.list().into_owned()).for_each(|v| bb.add(Pt::new(v.x, v.y)));
    }
    for sec in &mut job.sections {
        let (r, min_turn) = (sec.layer.blade.offset, sec.layer.blade.corner_angle.to_radians());
        let old = sec.moves.list().into_owned();
        let mut new: Vec<Mv> = Vec::with_capacity(old.len() + 16);
        for (i, mv) in old.iter().enumerate() {
            let here = Pt::new(mv.x, mv.y);
            let next = old.get(i + 1).filter(|n| !n.rapid);
            let dir = next.and_then(|n| unit(here, Pt::new(n.x, n.y)));
            let (true, Some(n), Some(d), true) = (mv.rapid, next, dir, r > 0.0) else {
                if let Some(d) = i.checked_sub(1).filter(|_| !mv.rapid).and_then(|k| unit(Pt::new(old[k].x, old[k].y), here)) {
                    heading = Some(d);
                }
                new.push(*mv);
                continue;
            };
            if heading.is_none() && m.blade.line_up {
                match beside(&bb, here, d, r, m) {
                    Some((from, to)) => {
                        new.push(Mv { x: from.x, y: from.y, ..*mv });
                        new.push(Mv { x: to.x, y: to.y, ..*n });
                    }
                    None => said = Some("There's no room on the work area beside the design to line the blade up, so its first cut may start a little off. Leave some space round the design.".to_string()),
                }
                heading = Some(d);
            }
            match heading.map(|h| (h, turn_between(h, d))) {
                Some((h, turn)) if turn.abs() > min_turn => {
                    let tip = Pt::new(here.x - r * d.0, here.y - r * d.1);
                    new.push(Mv { x: tip.x + r * h.0, y: tip.y + r * h.1, ..*mv });
                    new.extend(swing(tip, r, h, turn).into_iter().map(|q| Mv { x: q.x, y: q.y, power: SWING, ..*n }));
                }
                _ => new.push(*mv),
            }
        }
        if new.len() != old.len() {
            let mut moves = Moves::default();
            moves.push_list(new);
            sec.moves = moves;
        }
    }
    said
}

/// A straight cut along `d` outside `bb` (where the whole job goes) and on the work area, the one nearest `near`: long
/// enough to turn the blade round from any side.
fn beside(bb: &BBox, near: Pt, d: (f64, f64), r: f64, m: &Machine) -> Option<(Pt, Pt)> {
    let len = (6.0 * r).max(2.0);
    let (w, h) = (d.0.abs() * len / 2.0, d.1.abs() * len / 2.0);
    // the tip may be anywhere round the pivot when it lands
    let gap = 2.0 * r + 1.0;
    // along each side of the job, kept on the work area
    let keep = |v: f64, half: f64, size: f64| (size >= 2.0 * (half + r)).then(|| v.clamp(half + r, size - half - r));
    let (x, y) = (keep(near.x, w, m.bed_w)?, keep(near.y, h, m.bed_h)?);
    let fits = |c: &Pt| c.x - w >= r && c.x + w <= m.bed_w - r && c.y - h >= r && c.y + h <= m.bed_h - r;
    let c = [Pt::new(bb.min_x - gap - w, y), Pt::new(bb.max_x + gap + w, y), Pt::new(x, bb.min_y - gap - h), Pt::new(x, bb.max_y + gap + h)]
        .into_iter()
        .filter(fits)
        .min_by(|a, b| a.dist(near).total_cmp(&b.dist(near)))?;
    let half = len / 2.0;
    Some((Pt::new(c.x - d.0 * half, c.y - d.1 * half), Pt::new(c.x + d.0 * half, c.y + d.1 * half)))
}

/// The job as HPGL (`Hpgl`) or G-code (`Gcode`). G-code's Z0 is wherever the blade was zeroed.
pub fn emit(job: &Job, m: &Machine) -> String {
    match m.blade.format {
        BladeFormat::Hpgl => hpgl(job, m),
        BladeFormat::Gcode => gcode(job, m),
    }
}

fn hpgl(job: &Job, m: &Machine) -> String {
    let p = &m.blade;
    // on one line, closed off, or the cutter would read on into the next command
    let own = |s: &str, usual: &str| {
        let s: String = s.split_whitespace().collect::<Vec<_>>().join(" ");
        if s.is_empty() { usual.to_string() } else if s.ends_with(';') { s } else { s + ";" }
    };
    let mut out = own(&p.hpgl_start, HPGL_START);
    if p.force > 0.0 {
        let _ = write!(out, "FS{};", num(p.force));
    }
    let u = |v: f64| (v * PER_MM).round() as i64;
    for sec in &job.sections {
        // HPGL speed is in cm/s
        let _ = write!(out, "VS{};", num((sec.layer.speed / 10.0).max(0.1)));
        let mut down = false;
        let mut last = (i64::MIN, i64::MIN);
        for mv in &sec.moves {
            let (x, y) = m.to_machine(mv.x, mv.y);
            let at = if p.swap_xy { (u(y), u(x)) } else { (u(x), u(y)) };
            if mv.rapid {
                let _ = write!(out, "PU{},{};", at.0, at.1);
                down = false;
            } else if at != last {
                if !down {
                    out.push_str("PD");
                    down = true;
                } else {
                    // one PD per cut, its points one after another
                    out.pop();
                    out.push(',');
                }
                let _ = write!(out, "{},{};", at.0, at.1);
            }
            last = at;
        }
    }
    let _ = writeln!(out, "PU;{}", own(&p.hpgl_end, HPGL_END));
    out
}

fn gcode(job: &Job, m: &Machine) -> String {
    let p = &m.blade;
    let mut out = String::new();
    let _ = writeln!(out, "{MARK} for {}", m.name.replace(['\n', '\r'], " "));
    let servo = !p.down_cmd.trim().is_empty();
    let (down, up) = if servo {
        (p.down_cmd.trim().to_uppercase(), p.up_cmd.trim().to_uppercase())
    } else {
        (format!("G1 Z{} F{}", num(p.z_down), num(p.plunge_feed)), format!("G0 Z{}", num(p.z_up)))
    };
    let block = |out: &mut String, b: &str| GcodeBlocks::lines(b).iter().for_each(|l| { let _ = writeln!(out, "{l}"); });
    block(&mut out, &m.gcode.header);
    block(&mut out, &m.gcode.start);
    let _ = writeln!(out, "G21\nG90\nG17\n{up}");
    for sec in &job.sections {
        let l = &sec.layer;
        let _ = writeln!(out, "; Layer '{}': {} mm/min, blade offset {} mm", l.name.replace(['\n', '\r'], " "), num(l.speed * 60.0), num(l.blade.offset));
        // where the blade is: up, cutting, or lifted a little to swing round a corner
        let lift = if servo { 0.0 } else { p.corner_lift };
        let (mut is_down, mut lifted) = (false, false);
        let mut feed = String::new();
        let mut last = (String::new(), String::new());
        for mv in &sec.moves {
            let (x, y) = m.to_machine(mv.x, mv.y);
            let at = (num(x), num(y));
            if mv.rapid {
                if is_down {
                    let _ = writeln!(out, "{up}");
                    (is_down, lifted) = (false, false);
                }
                let _ = writeln!(out, "G0 X{} Y{}", at.0, at.1);
                last = at;
                continue;
            }
            if at == last {
                continue;
            }
            let swings = lift > 0.0 && mv.power < 1.0;
            if swings && !lifted {
                // up from the cut, or down to it from the travel height
                let _ = if is_down { writeln!(out, "G0 Z{}", num(p.z_down + lift)) } else { writeln!(out, "G1 Z{} F{}", num(p.z_down + lift), num(p.plunge_feed)) };
                (is_down, lifted) = (true, true);
                feed.clear();
            } else if !swings && (!is_down || lifted) {
                let _ = writeln!(out, "{down}");
                (is_down, lifted) = (true, false);
                feed.clear();
            }
            let f = num(mv.feed);
            let _ = write!(out, "G1 X{} Y{}", at.0, at.1);
            if f != feed {
                let _ = write!(out, " F{f}");
                feed = f;
            }
            out.push('\n');
            last = at;
        }
        if is_down {
            let _ = writeln!(out, "{up}");
        }
    }
    if m.gcode.end.trim().is_empty() {
        if let Some((x, y)) = m.rest_at(job.start) {
            let _ = writeln!(out, "G0 X{} Y{}", num(x), num(y));
        }
        out.push_str("M2\n");
    } else {
        block(&mut out, &m.gcode.end);
    }
    out
}
