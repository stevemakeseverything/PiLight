//! Plasma cutters on GRBL boards: the torch is a relay (M3 on, M5 off, or the cutter's own commands), so it's switched for every single cut, never by
//! S0, and each cut has its own pierce: travel high, down to the pierce height, torch on, wait, down to the cut height,
//! cut, torch off, up.
//!
//! PiLight only writes these jobs to a file; it doesn't run them (`src-tauri/src/connect.rs` refuses to connect).
//!
//! Langmuir's tables take the same cuts written for their own program, FireControl (`firecontrol`).
use std::fmt::Write;

use serde::{Deserialize, Serialize};

use crate::arcs::{fit_arcs, Seg};
use crate::gcode::{num, ARC_TOL};
use crate::geom::polygon_area;
use crate::machine::{GcodeBlocks, LaserKind, Machine};
use crate::model::{Item, Layer, LayerMode, Path, Pt};
use crate::plan::{with_overcut, Builder, Job, Mv};

/// The line every plasma file starts with. The app never streams G-code that has it.
pub const MARK: &str = "; PiLight plasma job";

/// Which side of the drawn line the torch runs on.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    /// outside outlines, inside holes
    #[default]
    Auto,
    Outside,
    Inside,
    /// on the line
    On,
}

/// How the torch comes from the pierce to the cut.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LeadShape {
    /// square to the edge
    #[default]
    Straight,
    /// already going the cut's own way when it gets there: in line with a corner's side, or round a quarter circle
    Along,
}

/// Is this a plasma job, for either kind of table?
pub fn is_job(gcode: &str) -> bool {
    gcode.starts_with(MARK) || gcode.starts_with(FIRECONTROL)
}

/// FireControl only opens a file that starts with one of two tags; Langmuir tells other programs to use one of them.
const FIRECONTROL: &str = "(v1.6-sc)";

/// The program that runs the file.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RunsOn {
    /// any GRBL board's
    #[default]
    Grbl,
    /// Langmuir's
    FireControl,
}

/// A layer's plasma settings; its speed is the layer's own.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PlasmaCut {
    /// the full width the arc cuts away, mm
    pub kerf: f64,
    pub side: Side,
    /// torch height while it pierces, and the seconds it waits there
    pub pierce_height: f64,
    pub pierce_delay: f64,
    /// torch height while it cuts
    pub cut_height: f64,
    /// pierce this far out in the scrap, mm
    pub lead_in: f64,
    /// carry closed cuts on past their start, mm
    pub overcut: f64,
    pub lead_shape: LeadShape,
    /// go round the other way: outlines counter-clockwise and holes clockwise, for a torch whose swirl leaves the good
    /// edge on its left
    pub reverse: bool,
    /// what the cutter is set to, as a note for the user (0 = not said). Nothing is sent to the cutter
    pub amps: f64,
}

impl Default for PlasmaCut {
    fn default() -> Self {
        PlasmaCut { kerf: 1.8, side: Side::Auto, pierce_height: 1.0, pierce_delay: 1.0, cut_height: 0.1, lead_in: 2.0, overcut: 0.0, lead_shape: LeadShape::Straight, reverse: false, amps: 0.0 }
    }
}

/// What a layer without settings of its own is cut with. A Langmuir table's torch cuts well clear of the sheet, so GRBL's
/// default of 0.1 mm would drag it: these are from files that cut 11 gauge steel well on one.
pub fn cut_for(layer: &Layer, m: &Machine) -> PlasmaCut {
    layer.plasma.unwrap_or(match m.plasma.runs_on {
        RunsOn::Grbl => PlasmaCut::default(),
        RunsOn::FireControl => PlasmaCut { kerf: 1.5, side: Side::Auto, pierce_height: 3.8, pierce_delay: 0.5, cut_height: 1.5, lead_in: 3.0, ..Default::default() },
    })
}

/// The cutter's own plasma settings, the same for every layer.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PlasmaMachine {
    pub runs_on: RunsOn,
    /// FireControl: the torch height control holds the height while it cuts (H1)
    pub height_control: bool,
    /// travel height, mm above the sheet
    pub safe_z: f64,
    /// from the pierce height to the cut height, mm/min
    pub plunge_feed: f64,
    /// find the sheet with a probe (G38.2) before every pierce
    pub probe: bool,
    /// how far the torch is pushed up before the switch trips, mm (FireControl: how far it goes up again, once the switch
    /// has let go, before that's zero)
    pub probe_offset: f64,
    /// mm/min, and how far down it looks (a Z position, mm below zero)
    pub probe_feed: f64,
    pub probe_depth: f64,
    /// what switches the torch, for a relay that isn't on the spindle output (both empty: M3 and M5)
    pub torch_on: String,
    pub torch_off: String,
    /// seconds the torch stays where it is once it's switched off, before it goes up
    pub off_delay: f64,
}

impl Default for PlasmaMachine {
    fn default() -> Self {
        PlasmaMachine { runs_on: RunsOn::Grbl, height_control: true, safe_z: 8.0, plunge_feed: 60.0, probe: false, probe_offset: 3.0, probe_feed: 500.0, probe_depth: 30.0, torch_on: String::new(), torch_off: String::new(), off_delay: 0.0 }
    }
}

pub fn is_plasma(m: &Machine) -> bool {
    m.kind == LaserKind::Plasma
}

/// A torch command as it goes into the file: capitals, one space between words.
fn command(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ").to_uppercase()
}

/// Why the cutter's own torch commands can't be used. Only one of them, or the wrong one, would leave the torch lit.
fn check_torch(p: &PlasmaMachine) -> Result<(), String> {
    let (on, off) = (command(&p.torch_on), command(&p.torch_off));
    if on.is_empty() && off.is_empty() {
        return Ok(());
    }
    if on.is_empty() || off.is_empty() {
        return Err("Fill in both torch commands, on and off, or leave both empty for M3 and M5.".into());
    }
    let code = |c: &str| -> Option<u32> {
        let mut words = c.split(' ');
        let m = words.next()?.strip_prefix('M')?;
        let value = |w: &str| w.len() > 1 && matches!(w.as_bytes()[0], b'P' | b'S' | b'Q' | b'E') && w[1..].bytes().all(|b| b.is_ascii_digit() || b == b'.') && w[1..].parse::<f64>().is_ok();
        (m.bytes().all(|b| b.is_ascii_digit()) && words.all(value)).then(|| m.parse().ok()).flatten()
    };
    let (Some(a), Some(b)) = (code(&on), code(&off)) else {
        return Err("A torch command is one M code with its values, such as M8 or M64 P0.".into());
    };
    if on == off {
        return Err("The torch's on and off commands are the same.".into());
    }
    // these wait for the next move: the torch would light after the pierce, and go out on the way up
    if [a, b].iter().any(|c| matches!(c, 62 | 63)) {
        return Err("M62 and M63 only switch with the next move. Use M64 and M65 for the torch.".into());
    }
    let zero = on.split(' ').any(|w| w.strip_prefix('S').and_then(|v| v.parse::<f64>().ok()) == Some(0.0));
    if zero || matches!(a, 0..=2 | 5 | 9 | 30 | 65 | 107) || matches!(b, 0..=4 | 7 | 8 | 30 | 64) {
        return Err(format!("The torch commands look wrong: on is {on} and off is {off}."));
    }
    // a pair that switches two different things would leave the torch lit
    let pair = match a {
        3 | 4 => b == 5,
        7 | 8 => b == 9,
        64 => b == 65 && on.split(' ').skip(1).eq(off.split(' ').skip(1)),
        106 => b == 107 || off == "M106 S0",
        _ => true,
    };
    if !pair {
        return Err(format!("{off} doesn't turn off what {on} turns on."));
    }
    Ok(())
}

/// Why a layer can't be cut as it's set. A wrong height would drive the torch into the sheet, so no job is made.
pub fn check(layer: &Layer, items: &[&Item], m: &Machine) -> Result<(), String> {
    let (c, p, name) = (&cut_for(layer, m), &m.plasma, &layer.name);
    if m.controller != crate::machine::Controller::Grbl || m.motion != crate::machine::Motion::Gantry {
        return Err("A plasma cutter needs a GRBL controller and a gantry. Change them in Device Settings.".into());
    }
    if layer.mode != LayerMode::Line || items.iter().any(|i| matches!(i, Item::Image(_))) {
        return Err(format!("Layer '{name}': a plasma cutter only cuts lines. Set the layer to Cut or Line, or turn its output off."));
    }
    if [c.kerf, c.pierce_height, c.pierce_delay, c.cut_height, c.lead_in, c.overcut, c.amps, p.off_delay, p.safe_z, p.plunge_feed, p.probe_offset, p.probe_feed, p.probe_depth, layer.speed].iter().any(|v| !v.is_finite()) {
        return Err(format!("Layer '{name}': one of the plasma settings isn't a number."));
    }
    if c.cut_height > c.pierce_height {
        return Err(format!("Layer '{name}': the pierce height has to be at least the cut height."));
    }
    if c.pierce_height >= p.safe_z {
        return Err(format!("Layer '{name}': the safe height has to be above the pierce height."));
    }
    if layer.speed * 60.0 < 1.0 || p.plunge_feed < 1.0 || c.kerf < 0.0 || c.pierce_delay < 0.0 || c.lead_in < 0.0 || c.overcut < 0.0 {
        return Err(format!("Layer '{name}': the speeds have to be above 0, and the kerf, delay, lead-in and overcut can't be negative."));
    }
    if p.off_delay < 0.0 {
        return Err("The delay after the torch goes off can't be negative.".into());
    }
    if p.runs_on == RunsOn::Grbl {
        check_torch(p)?;
    } else if c.cut_height <= 0.0 {
        return Err(format!("Layer '{name}': the cut height has to be above 0. The torch would be on the sheet."));
    }
    if (p.probe || p.runs_on == RunsOn::FireControl) && (p.probe_feed < 1.0 || p.probe_depth <= 0.0 || p.probe_offset < 0.0) {
        return Err("The probe's speed and depth have to be above 0, and its switch offset can't be negative.".into());
    }
    Ok(())
}

/// One cut: the line the torch follows, and for a closed one whether its scrap is inside.
pub struct Cut {
    pub path: Path,
    pub scrap_inside: bool,
    /// the closed shape it comes from is inside this many others
    pub inside: usize,
}

fn to_segment(p: Pt, a: Pt, b: Pt) -> f64 {
    let (dx, dy) = (b.x - a.x, b.y - a.y);
    let l2 = dx * dx + dy * dy;
    let t = if l2 > 0.0 { (((p.x - a.x) * dx + (p.y - a.y) * dy) / l2).clamp(0.0, 1.0) } else { 0.0 };
    p.dist(Pt::new(a.x + t * dx, a.y + t * dy))
}

/// How near a point is to any of the cuts.
fn clearance(p: Pt, cuts: &[Cut]) -> f64 {
    cuts.iter()
        .flat_map(|c| {
            let n = c.path.pts.len();
            let last = if c.path.closed { n } else { n - 1 };
            (0..last).map(move |i| to_segment(p, c.path.pts[i], c.path.pts[(i + 1) % n]))
        })
        .fold(f64::INFINITY, f64::min)
}

/// Is this point inside the closed line?
fn within(p: Pt, line: &[Pt]) -> bool {
    let n = line.len();
    (0..n).filter(|&i| {
        let (a, b) = (line[i], line[(i + 1) % n]);
        (a.y > p.y) != (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x
    }).count() % 2 == 1
}

/// Does the line from p to q go through any of the cuts?
fn crosses(p: Pt, q: Pt, cuts: &[Cut]) -> bool {
    let side = |a: Pt, b: Pt, c: Pt| (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) > 0.0;
    cuts.iter().any(|c| {
        let n = c.path.pts.len();
        let last = if c.path.closed { n } else { n - 1 };
        (0..last).any(|i| {
            let (a, b) = (c.path.pts[i], c.path.pts[(i + 1) % n]);
            side(p, q, a) != side(p, q, b) && side(a, b, p) != side(a, b, q)
        })
    })
}

/// A lead-in that joins the cut at `at` going the way `next` goes: straight on where the scrap is behind it (a corner), or
/// else a quarter circle from the scrap side (`out`, square to `next`). The points before `at`, if there's room.
fn along(cut: &Cut, cuts: &[Cut], at: Pt, next: (f64, f64), out: (f64, f64), corner: bool, lead: f64) -> Option<Vec<Pt>> {
    const STEPS: usize = 12;
    let line = vec![Pt::new(at.x - next.0 * lead, at.y - next.1 * lead)];
    let arc: Vec<Pt> = (0..STEPS)
        .map(|i| {
            let (s, c) = (std::f64::consts::FRAC_PI_2 * (1.0 - i as f64 / STEPS as f64)).sin_cos();
            Pt::new(at.x - next.0 * lead * s + out.0 * lead * (1.0 - c), at.y - next.1 * lead * s + out.1 * lead * (1.0 - c))
        })
        .collect();
    [corner.then_some(line), Some(arc)].into_iter().flatten().find(|way| {
        if within(way[0], &cut.path.pts) != cut.scrap_inside || clearance(way[0], cuts) < 0.7 * lead {
            return false;
        }
        // it ends on the cut itself, so its last bit is left out
        let l = way[way.len() - 1];
        let near = Pt::new(at.x + (l.x - at.x) * 0.02, at.y + (l.y - at.y) * 0.02);
        !way.windows(2).any(|w| crosses(w[0], w[1], cuts)) && !crosses(l, near, cuts)
    })
}

/// Where a closed cut starts: the loop from there (first point again at the end) and the way in from the pierce, with the
/// lead really used. The nearest start whose pierce point is clear of every cut; a shorter lead where nothing has room.
fn start_of(cut: &Cut, cuts: &[Cut], from: Pt, lead: f64, shape: LeadShape) -> (Vec<Pt>, Vec<Pt>, f64) {
    let pts = &cut.path.pts;
    let n = pts.len();
    // every corner, and the middle of each side long enough to take a lead there
    let mut starts: Vec<(usize, bool, Pt)> = Vec::with_capacity(n);
    for k in 0..n {
        let (a, b) = (pts[k], pts[(k + 1) % n]);
        starts.push((k, false, a));
        if a.dist(b) > 2.0 * lead.max(0.5) {
            starts.push((k, true, Pt::new((a.x + b.x) / 2.0, (a.y + b.y) / 2.0)));
        }
    }
    starts.sort_by(|a, b| a.2.dist(from).total_cmp(&b.2.dist(from)));
    let turn = polygon_area(pts).signum();
    let unit = |a: Pt, b: Pt| { let l = a.dist(b).max(1e-12); ((b.x - a.x) / l, (b.y - a.y) / l) };
    // square to a direction, away from the loop's inside (or into it)
    let s = if cut.scrap_inside { -turn } else { turn };
    let ways = |&(k, mid, _): &(usize, bool, Pt)| {
        let next = unit(pts[k], pts[(k + 1) % n]);
        (next, if mid { next } else { unit(pts[(k + n - 1) % n], pts[k]) })
    };
    let pierce = |at: &(usize, bool, Pt), lead: f64| {
        let (next, prev) = ways(at);
        let at = at.2;
        let (tx, ty) = (prev.0 + next.0, prev.1 + next.1);
        let l = tx.hypot(ty).max(1e-12);
        Pt::new(at.x + s * ty / l * lead, at.y - s * tx / l * lead)
    };
    let run = |&(k, mid, at): &(usize, bool, Pt)| {
        let mut seq = Vec::with_capacity(n + 2);
        if mid {
            seq.push(at);
            seq.extend((1..=n).map(|i| pts[(k + i) % n]));
        } else {
            seq.extend((0..n).map(|i| pts[(k + i) % n]));
        }
        seq.push(at);
        seq
    };
    if lead > 0.0 {
        if shape == LeadShape::Along {
            for l in [1.0, 0.5, 0.25].map(|x| x * lead) {
                for at in &starts {
                    let (next, prev) = ways(at);
                    // how far it turns here: a bend of a curve isn't a corner
                    let bend = (prev.0 * next.1 - prev.1 * next.0).atan2(prev.0 * next.0 + prev.1 * next.1);
                    if let Some(way) = along(cut, cuts, at.2, next, (s * next.1, -s * next.0), bend.abs() > 0.5, l) {
                        return (run(at), way, l);
                    }
                }
            }
        }
        for share in [1.0, 0.5, 0.25] {
            let l = lead * share;
            if let Some(s) = starts.iter().find(|s| clearance(pierce(s, l), cuts) >= 0.9 * l) {
                return (run(s), vec![pierce(s, l)], l);
            }
        }
    }
    (run(&starts[0]), vec![], 0.0)
}

/// Plan a layer's cuts: moved for the kerf, holes before the shapes round them, each with its lead-in.
pub(crate) fn plan(b: &mut Builder, paths: &[Path], layer: &Layer, notes: &mut Vec<String>) {
    let s = &layer.plasma.unwrap_or_default();
    let (cuts, said) = crate::kerf::for_plasma(paths, layer);
    notes.extend(said);
    let feed = layer.speed * 60.0;
    let mut left: Vec<usize> = (0..cuts.len()).collect();
    let (mut short, mut none) = (0, 0);
    while !left.is_empty() {
        // the deepest inside first, so nothing comes loose before its holes are cut; then the nearest
        let deepest = left.iter().map(|&i| cuts[i].inside).max().unwrap_or(0);
        let near = |i: usize| cuts[i].path.pts.iter().map(|p| p.dist(b.pos)).fold(f64::INFINITY, f64::min);
        let at = (0..left.len()).filter(|&k| cuts[left[k]].inside == deepest).min_by(|&x, &y| near(left[x]).total_cmp(&near(left[y]))).unwrap_or(0);
        let cut = &cuts[left.remove(at)];
        if !cut.path.closed {
            let pts = &cut.path.pts;
            let back = pts[pts.len() - 1].dist(b.pos) < pts[0].dist(b.pos);
            let seq: Vec<Pt> = if back { pts.iter().rev().copied().collect() } else { pts.clone() };
            b.pierce(seq[0]);
            seq[1..].iter().for_each(|q| b.cut(*q, 1.0, feed));
            continue;
        }
        let (mut seq, way, lead) = start_of(cut, &cuts, b.pos, s.lead_in, s.lead_shape);
        if s.lead_in > 0.0 {
            none += (lead == 0.0) as usize;
            short += (lead > 0.0 && lead < s.lead_in) as usize;
        }
        if s.overcut > 0.0 {
            seq = with_overcut(seq, s.overcut);
        }
        seq.splice(0..0, way);
        b.pierce(seq[0]);
        seq[1..].iter().for_each(|q| b.cut(*q, 1.0, feed));
    }
    let name = &layer.name;
    if short > 0 {
        notes.push(format!("Layer '{name}': {short} cut(s) start with a shorter lead-in, as there's no room for all of it."));
    }
    if none > 0 {
        notes.push(format!("Layer '{name}': no room for a lead-in on {none} cut(s). The torch pierces right on the line there and will mark the edge."));
    }
}

/// The lines and arcs from where the torch is (`xy`, machine mm) through these moves.
fn way(xy: (f64, f64), moves: &[Mv], m: &Machine) -> Vec<Seg> {
    let mut pts = vec![[xy.0, xy.1]];
    pts.extend(moves.iter().map(|q| { let (x, y) = m.to_machine(q.x, q.y); [x, y] }));
    if m.arc_fitting && pts.len() > 3 {
        let mut at = pts[0];
        return fit_arcs(&pts, ARC_TOL).into_iter().flat_map(|seg| {
            let from = std::mem::replace(&mut at, match seg { Seg::Line(end) | Seg::Arc { end, .. } => end });
            quarters(from, seg)
        }).collect();
    }
    pts[1..].iter().map(|p| Seg::Line(*p)).collect()
}

/// An arc in pieces of a quarter circle at most, as in the files that cut well on a CrossFire PRO.
fn quarters(from: [f64; 2], seg: Seg) -> Vec<Seg> {
    let Seg::Arc { end, center, ccw } = seg else { return vec![seg] };
    let angle = |p: [f64; 2]| (p[1] - center[1]).atan2(p[0] - center[0]);
    let (r, a) = ((from[0] - center[0]).hypot(from[1] - center[1]), angle(from));
    let sweep = if ccw { angle(end) - a } else { a - angle(end) }.rem_euclid(std::f64::consts::TAU);
    let n = (sweep / std::f64::consts::FRAC_PI_2 - 0.01).ceil().max(1.0) as usize;
    (1..=n).map(|i| {
        let b = a + if ccw { sweep } else { -sweep } * i as f64 / n as f64;
        Seg::Arc { end: if i == n { end } else { [center[0] + r * b.cos(), center[1] + r * b.sin()] }, center, ccw }
    }).collect()
}

/// One cut's moves with the torch on, each number written by `say` (which knows the file's units), and how many are arcs.
fn cut_lines(out: &mut String, moves: &[Mv], m: &Machine, say: fn(f64) -> String, arcs: &mut usize) {
    let mut cur = m.to_machine(moves[0].x, moves[0].y);
    let mut last = (say(cur.0), say(cur.1));
    for run in moves[1..].chunk_by(|a, b| a.feed == b.feed) {
        let mut f = format!(" F{}", say(run[0].feed));
        for seg in way(cur, run, m) {
            let (Seg::Line(end) | Seg::Arc { end, .. }) = seg;
            let at = (say(end[0]), say(end[1]));
            // too short to show in the file (as an arc it would even read as a whole circle)
            if at == last {
                continue;
            }
            let _ = match seg {
                Seg::Line(_) => write!(out, "G1 X{} Y{}", at.0, at.1),
                Seg::Arc { center, ccw, .. } => {
                    *arcs += 1;
                    write!(out, "G{} X{} Y{} I{} J{}", if ccw { 3 } else { 2 }, at.0, at.1, say(center[0] - cur.0), say(center[1] - cur.1))
                }
            };
            let _ = writeln!(out, "{f}");
            f.clear();
            last = at;
            cur = (end[0], end[1]);
        }
    }
}

/// A section's moves cut by cut: each starts with its fast move to the pierce.
fn each_cut(moves: &[Mv]) -> impl Iterator<Item = &[Mv]> {
    moves.chunk_by(|_, b| !b.rapid).filter(|c| c[0].rapid)
}

/// Seconds the pierces add to a job: the delay and the way down to the cut height.
pub fn pierce_time_s(job: &Job, m: &Machine) -> f64 {
    job.sections
        .iter()
        .map(|s| {
            let c = &cut_for(&s.layer, m);
            let each = c.pierce_delay + m.plasma.off_delay + (c.pierce_height - c.cut_height) / m.plasma.plunge_feed.max(1.0) * 60.0;
            s.moves.iter().filter(|mv| mv.rapid).count() as f64 * each
        })
        .sum()
}

/// The job as G-code. Z0 is the top of the sheet.
pub fn emit(job: &Job, m: &Machine, arcs: &mut usize) -> String {
    let p = &m.plasma;
    if p.runs_on == RunsOn::FireControl {
        return firecontrol(job, m, arcs);
    }
    let mut out = String::new();
    let _ = writeln!(out, "{MARK} for {}", m.name.replace(['\n', '\r'], " "));
    // a board may switch an output of its own (M64) while moves are still waiting: G4 P0 lets them finish first
    let (on_cmd, off_cmd, shown) = match (command(&p.torch_on), command(&p.torch_off)) {
        (a, b) if a.is_empty() || b.is_empty() => (format!("M3 S{}", num(m.s_max)), "M5".to_string(), "M3 on, M5 off".to_string()),
        (a, b) => (format!("G4 P0\n{a}"), format!("G4 P0\n{b}"), format!("{a} on, {b} off")),
    };
    let _ = writeln!(out, "; Z0 is the top of the sheet. Torch: {shown}");
    let block = |out: &mut String, b: &str| GcodeBlocks::lines(b).iter().for_each(|l| { let _ = writeln!(out, "{l}"); });
    block(&mut out, &m.gcode.header);
    block(&mut out, &m.gcode.start);
    let _ = writeln!(out, "G21\nG90\nG17\n{off_cmd}");
    let up = format!("G0 Z{}", num(p.safe_z));
    let _ = writeln!(out, "{up}");
    let mut n = 0;
    for sec in &job.sections {
        let (l, c) = (&sec.layer, &cut_for(&sec.layer, m));
        let amps = if c.amps > 0.0 { format!(", {} A", num(c.amps)) } else { String::new() };
        let _ = writeln!(out, "; Layer '{}': {} mm/min, kerf {} mm, pierce {} mm for {} s, cut at {} mm{amps}", l.name.replace(['\n', '\r'], " "), num(l.speed * 60.0), num(c.kerf), num(c.pierce_height), num(c.pierce_delay), num(c.cut_height));
        for cut in each_cut(&sec.moves.list()) {
            n += 1;
            let (x, y) = m.to_machine(cut[0].x, cut[0].y);
            let _ = writeln!(out, "; Cut {n}\nG0 X{} Y{}", num(x), num(y));
            if p.probe {
                let _ = writeln!(out, "G38.2 Z-{} F{}\nG10 L20 P0 Z-{}", num(p.probe_depth), num(p.probe_feed), num(p.probe_offset));
            }
            let _ = writeln!(out, "G0 Z{}\n{on_cmd}", num(c.pierce_height));
            if c.pierce_delay > 0.0 {
                let _ = writeln!(out, "G4 P{}", num(c.pierce_delay));
            }
            let _ = writeln!(out, "G1 Z{} F{}", num(c.cut_height), num(p.plunge_feed));
            cut_lines(&mut out, cut, m, num, arcs);
            let _ = writeln!(out, "{off_cmd}");
            if p.off_delay > 0.0 {
                let _ = writeln!(out, "G4 P{}", num(p.off_delay));
            }
            let _ = writeln!(out, "{up}");
        }
    }
    let _ = writeln!(out, "{off_cmd}");
    if m.gcode.end.trim().is_empty() {
        // stays at the safe height: the torch never goes down where there may be a cut part
        if let Some((x, y)) = m.rest_at(job.start) {
            let _ = writeln!(out, "G0 X{} Y{}", num(x), num(y));
        }
        out.push_str("M2\n");
    } else {
        block(&mut out, &m.gcode.end);
    }
    out
}

/// mm as inches, for FireControl: four decimals, no trailing zeros.
fn inch(mm: f64) -> String {
    let s = format!("{:.4}", mm / 25.4);
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "-0" { "0".into() } else { s.into() }
}

/// The job for Langmuir's FireControl, shaped like files that cut well on a CrossFire PRO (PiLight#96): inches, comments in
/// brackets, and for every cut the torch finds the sheet, pierces, goes down to the cut height and only then hands its
/// height to the height control. H0 = the program moves Z, H1 = the height control does, so H0 is back before anything else.
fn firecontrol(job: &Job, m: &Machine, arcs: &mut usize) -> String {
    let p = &m.plasma;
    let block = |out: &mut String, b: &str| GcodeBlocks::lines(b).iter().for_each(|l| { let _ = writeln!(out, "{l}"); });
    let mut out = format!("{FIRECONTROL}\nG90 G94\nG17\nG20 (Units: Inches)\nH0\n");
    block(&mut out, &m.gcode.header);
    block(&mut out, &m.gcode.start);
    let mut n = 0;
    for sec in &job.sections {
        let c = &cut_for(&sec.layer, m);
        let amps = if c.amps > 0.0 { format!(", {} A", num(c.amps)) } else { String::new() };
        for cut in each_cut(&sec.moves.list()) {
            n += 1;
            let (x, y) = m.to_machine(cut[0].x, cut[0].y);
            let _ = writeln!(out, "\n(Cut {n}{amps})\nG0 X{} Y{}", inch(x), inch(y));
            // down to the sheet, up until the switch lets go, and a little more: that's zero
            let _ = writeln!(out, "G92 Z0\nG38.2 Z-{} F{}\nG38.4 Z0.5 F20\nG92 Z0", inch(p.probe_depth), inch(p.probe_feed));
            if p.probe_offset > 0.0 {
                let _ = writeln!(out, "G0 Z{}\nG92 Z0", inch(p.probe_offset));
            }
            let _ = writeln!(out, "G0 Z{} (Pierce Height)\nM3", inch(c.pierce_height));
            if c.pierce_delay > 0.0 {
                let _ = writeln!(out, "G4 P{}", num(c.pierce_delay));
            }
            let _ = writeln!(out, "G1 Z{} F{} (Cut Height)", inch(c.cut_height), inch(p.plunge_feed));
            if p.height_control {
                out.push_str("H1\n");
            }
            cut_lines(&mut out, cut, m, inch, arcs);
            out.push_str("H0\nM5\n");
            if p.off_delay > 0.0 {
                let _ = writeln!(out, "G4 P{}", num(p.off_delay));
            }
            let _ = writeln!(out, "G0 Z{}", inch(p.safe_z));
        }
    }
    if m.gcode.end.trim().is_empty() {
        out.push_str("M5 M30\n");
    } else {
        out.push_str("M5\n");
        block(&mut out, &m.gcode.end);
    }
    // the files it's modeled on all end with their cutting speed
    if let Some(sec) = job.sections.first() {
        let _ = writeln!(out, "(PS{})", inch(sec.layer.speed * 60.0));
    }
    out
}
