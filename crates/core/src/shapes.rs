//! Shape operations: boolean (union / subtract / intersect / exclude) and
//! offset (outset / inset), built on the pure-Rust iOverlay engine.

use i_overlay::core::fill_rule::FillRule;
use i_overlay::core::overlay_rule::OverlayRule;
use i_overlay::float::clip::FloatClip;
use i_overlay::float::simplify::SimplifyShape;
use i_overlay::float::single::SingleFloatOverlay;
use i_overlay::mesh::float::outline::offset::OutlineOffset;
use i_overlay::mesh::float::stroke::offset::StrokeOffset;
use i_overlay::mesh::float::style::{LineCap, LineJoin, OutlineStyle, StrokeStyle};
use i_overlay::string::clip::ClipRule;
use serde::{Deserialize, Serialize};

use crate::geom::{polygon_area, rdp_closed};
use crate::model::{Path, Pt};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum BoolOp {
    Union,
    Subtract,
    Intersect,
    Exclude,
}

type Contour = Vec<[f64; 2]>;

fn contours(paths: &[Path]) -> Vec<Contour> {
    paths
        .iter()
        .filter(|p| p.closed)
        .map(|p| p.resolved(0.01))
        .filter(|p| p.pts.len() >= 3)
        .map(|p| p.pts.iter().map(|q| [q.x, q.y]).collect())
        .collect()
}

/// The open lines among `paths` (the ones with any length).
fn open_lines(paths: &[Path]) -> Vec<Contour> {
    paths
        .iter()
        .filter(|p| !p.closed)
        .map(|p| {
            let mut c: Contour = p.resolved(0.01).pts.iter().map(|q| [q.x, q.y]).collect();
            c.dedup_by(|a, b| (a[0] - b[0]).hypot(a[1] - b[1]) < 1e-9);
            c
        })
        .filter(|c| c.len() >= 2)
        .collect()
}

fn to_paths(shapes: Vec<Vec<Contour>>) -> Vec<Path> {
    shapes
        .into_iter()
        .flatten()
        .filter(|c| c.len() >= 3)
        .map(|c| Path::new(c.into_iter().map(|[x, y]| Pt::new(x, y)).collect(), true))
        .collect()
}

fn flat(shapes: Vec<Vec<Contour>>) -> Vec<Contour> {
    shapes.into_iter().flatten().collect()
}

/// Combine objects. `items[0]` is the subject; for `Subtract` every other
/// object is cut out of it, otherwise the operation is applied left to right.
/// Each object is read with the even-odd rule so holes in letters survive.
pub fn boolean(items: &[Vec<Path>], op: BoolOp) -> Vec<Path> {
    let mut iter = items.iter().map(|p| contours(p)).filter(|c| !c.is_empty());
    let Some(first) = iter.next() else { return Vec::new() };
    let mut acc: Vec<Contour> = flat(first.simplify_shape(FillRule::EvenOdd));
    for next in iter {
        let rule = match op {
            BoolOp::Union => OverlayRule::Union,
            BoolOp::Subtract => OverlayRule::Difference,
            BoolOp::Intersect => OverlayRule::Intersect,
            BoolOp::Exclude => OverlayRule::Xor,
        };
        acc = flat(acc.overlay(&next, rule, FillRule::EvenOdd));
    }
    to_paths(vec![acc])
}

/// The parts of open lines inside (or outside) closed shapes, each line on its own, so lines that cross stay whole.
fn clip_lines(lines: &[Contour], area: &[Contour], inside: bool) -> Vec<Contour> {
    if area.is_empty() {
        return if inside { Vec::new() } else { lines.to_vec() };
    }
    let area = area.to_vec();
    let reach = bounds(&area);
    let rule = ClipRule { invert: !inside, boundary_included: inside };
    lines
        .iter()
        .flat_map(|l| {
            let b = bounds(std::slice::from_ref(l));
            if b[2] < reach[0] || b[0] > reach[2] || b[3] < reach[1] || b[1] > reach[3] {
                return if inside { Vec::new() } else { vec![l.clone()] };
            }
            l.clip_by(&area, FillRule::EvenOdd, rule)
        })
        .filter(|l| l.len() >= 2)
        .collect()
}

/// Weld, Subtract, Intersect and Exclude as the user asks for them (PiLight#332). Items with the same number in `groups`
/// count as one object (a pattern made of many parts), and open lines are kept where the result has room for them:
/// Intersect keeps what's inside the other shapes, Subtract and Exclude what's outside, Weld all of it. Objects of only
/// open lines count as one, as they have no area to share with each other.
pub fn combine(items: &[Vec<Path>], groups: &[usize], op: BoolOp) -> Vec<Path> {
    struct Object {
        area: Vec<Contour>,
        lines: Vec<Contour>,
    }
    let mut keys: Vec<usize> = Vec::new();
    let mut members: Vec<Vec<&Vec<Path>>> = Vec::new();
    for (i, it) in items.iter().enumerate() {
        let key = groups.get(i).copied().unwrap_or(items.len() + i);
        match keys.iter().position(|k| *k == key) {
            Some(at) => members[at].push(it),
            None => {
                keys.push(key);
                members.push(vec![it]);
            }
        }
    }
    let mut objects: Vec<Object> = Vec::new();
    for m in members {
        let lines: Vec<Contour> = m.iter().flat_map(|p| open_lines(p)).collect();
        let areas: Vec<Vec<Path>> = m.iter().filter(|p| p.iter().any(|q| q.closed)).map(|p| (*p).clone()).collect();
        let area = contours(&boolean(&areas, BoolOp::Union));
        if area.is_empty() && lines.is_empty() {
            continue;
        }
        let only_lines = |o: &Object| o.area.is_empty();
        match objects.iter_mut().find(|o| area.is_empty() && only_lines(o)) {
            // (Subtract: the first object stays itself)
            Some(o) if op != BoolOp::Subtract => o.lines.extend(lines),
            _ => objects.push(Object { area, lines }),
        }
    }
    if objects.iter().all(|o| o.area.is_empty()) {
        return Vec::new();
    }
    let mut acc = objects[0].area.clone();
    for o in &objects[1..] {
        acc = match op {
            BoolOp::Union => flat(acc.overlay(&o.area, OverlayRule::Union, FillRule::EvenOdd)),
            BoolOp::Subtract => flat(acc.overlay(&o.area, OverlayRule::Difference, FillRule::EvenOdd)),
            BoolOp::Intersect => flat(acc.overlay(&o.area, OverlayRule::Intersect, FillRule::EvenOdd)),
            BoolOp::Exclude => flat(acc.overlay(&o.area, OverlayRule::Xor, FillRule::EvenOdd)),
        };
    }
    let mut out = to_paths(vec![acc]);
    for (i, o) in objects.iter().enumerate() {
        if op == BoolOp::Subtract && i > 0 {
            break;
        }
        let mut lines = o.lines.clone();
        for (k, other) in objects.iter().enumerate() {
            if k != i && op != BoolOp::Union && !lines.is_empty() {
                lines = clip_lines(&lines, &other.area, op == BoolOp::Intersect);
            }
        }
        out.extend(lines.into_iter().map(|l| Path::new(l.into_iter().map(|[x, y]| Pt::new(x, y)).collect(), false)));
    }
    out
}

/// The outer edges of everything these closed shapes cover: shapes that touch become one, and holes and whatever lies
/// inside another shape are gone.
pub fn outer_edges(paths: &[Path]) -> Vec<Path> {
    let mut cs = contours(paths);
    // all the same way round, so none takes another away
    for c in cs.iter_mut() {
        let n = c.len();
        let turn: f64 = (0..n).map(|i| c[i][0] * c[(i + 1) % n][1] - c[(i + 1) % n][0] * c[i][1]).sum();
        if turn < 0.0 {
            c.reverse();
        }
    }
    // twice: the first goes round each group, the second swallows a group inside another's hole
    for _ in 0..2 {
        cs = cs.simplify_shape(FillRule::NonZero).into_iter().filter_map(|s| s.into_iter().next()).collect();
    }
    to_paths(vec![cs])
}

/// Offset closed shapes by `distance` mm (positive grows, negative shrinks).
pub fn offset(paths: &[Path], distance: f64, round: bool) -> Vec<Path> {
    let cs = contours(paths);
    if cs.is_empty() || distance == 0.0 {
        return paths.to_vec();
    }
    let shapes = cs.simplify_shape(FillRule::EvenOdd);
    let join = if round { LineJoin::Round(0.05) } else { LineJoin::Miter(0.05 * std::f64::consts::PI) };
    let style = OutlineStyle::new(distance).line_join(join);
    to_paths(shapes.outline(&style))
}

/// How an offset turns a corner.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Corners {
    Round,
    Bevel,
    Sharp,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OffsetOptions {
    /// mm, more than 0
    pub distance: f64,
    pub outward: bool,
    pub inward: bool,
    pub corners: Corners,
    /// leave out holes, and objects lying wholly inside another one
    pub outer_only: bool,
}

/// One object's offsets (empty: not asked for, or nothing left).
#[derive(Clone, Debug, Default, Serialize)]
pub struct OffsetItem {
    pub outward: Vec<Path>,
    pub inward: Vec<Path>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OffsetResult {
    pub items: Vec<OffsetItem>,
    /// there are holes or objects inside others, so `outer_only` makes a difference
    pub has_inner: bool,
}

/// How far a simplified offset may stray from the exact one, mm: far under any laser's spot.
const OFFSET_TOL: f64 = 0.005;

/// An offset outline without what the offset can leave behind: a hair-thin spike as long as the distance, where the line
/// goes in and straight back out, and points halfway along a straight edge (which make the next offset's spikes).
fn no_spikes(mut pts: Vec<Pt>) -> Vec<Pt> {
    let off = |p: Pt, a: Pt, b: Pt| -> f64 {
        let (dx, dy) = (b.x - a.x, b.y - a.y);
        let l2 = dx * dx + dy * dy;
        let t = if l2 > 0.0 { (((p.x - a.x) * dx + (p.y - a.y) * dy) / l2).clamp(0.0, 1.0) } else { 0.0 };
        p.dist(Pt::new(a.x + t * dx, a.y + t * dy))
    };
    // round the outline until a whole turn finds nothing more to take out
    let (mut i, mut clean) = (0, 0);
    while pts.len() > 3 && clean < pts.len() {
        let n = pts.len();
        i %= n;
        let (a, b, c) = (pts[(i + n - 1) % n], pts[i], pts[(i + 1) % n]);
        // b halfway from a to c, or the tip of a spike: c back on the way from a to b, or a on the way from b to c
        if off(b, a, c) < OFFSET_TOL / 5.0 || off(c, a, b) < OFFSET_TOL || off(a, b, c) < OFFSET_TOL {
            pts.remove(i);
            i = (i + n - 2) % (n - 1);
            clean = 0;
        } else {
            i += 1;
            clean += 1;
        }
    }
    pts
}

fn bounds(cs: &[Contour]) -> [f64; 4] {
    cs.iter().flatten().fold([f64::MAX, f64::MAX, f64::MIN, f64::MIN], |b, p| [b[0].min(p[0]), b[1].min(p[1]), b[2].max(p[0]), b[3].max(p[1])])
}

fn total_area(cs: &[Contour]) -> f64 {
    cs.iter().map(|c| polygon_area(&c.iter().map(|p| Pt::new(p[0], p[1])).collect::<Vec<_>>())).sum::<f64>().abs()
}

/// Offset several objects, each on its own, for the Offset form. An open line has no inside: whichever way is asked for,
/// it gets one outline round it, `distance` on each side (PiLight#302), and lines of one object that cross share theirs.
pub fn offset_items(items: &[Vec<Path>], o: &OffsetOptions) -> OffsetResult {
    let shapes: Vec<Vec<Vec<Contour>>> = items.iter().map(|p| contours(p).simplify_shape(FillRule::EvenOdd)).collect();
    let step = {
        // segments short enough to stay within the tolerance at any size
        let step = 2.0 * (1.0 - (OFFSET_TOL / o.distance.max(OFFSET_TOL)).min(1.0)).acos();
        step.clamp(0.01, 0.4)
    };
    let join = || match o.corners {
        Corners::Round => LineJoin::Round(step),
        Corners::Bevel => LineJoin::Bevel,
        Corners::Sharp => LineJoin::Miter(0.05 * std::f64::consts::PI),
    };
    // what each object's open lines cover once they're `distance` wide on each side; square ends unless corners are round
    let bands: Vec<Vec<Vec<Contour>>> = items
        .iter()
        .map(|p| {
            let lines = open_lines(p);
            if lines.is_empty() || !(o.distance > 0.0) {
                return vec![];
            }
            let cap = || if o.corners == Corners::Round { LineCap::Round(step) } else { LineCap::Butt };
            lines.stroke(StrokeStyle::new(2.0 * o.distance).line_join(join()).start_cap(cap()).end_cap(cap()), false)
        })
        .collect();
    // each object with its holes filled in
    let filled: Vec<Vec<Contour>> = shapes
        .iter()
        .zip(&bands)
        .map(|(s, b)| flat(s.iter().chain(b).filter_map(|x| x.first().cloned()).collect::<Vec<Contour>>().simplify_shape(FillRule::NonZero)))
        .collect();
    let boxes: Vec<[f64; 4]> = filled.iter().map(|f| bounds(f)).collect();
    let areas: Vec<f64> = filled.iter().map(|f| total_area(f)).collect();
    let inside = |i: usize| {
        !filled[i].is_empty()
            && (0..filled.len()).any(|j| {
                let (a, b) = (boxes[i], boxes[j]);
                j != i
                    && areas[j] > areas[i]
                    && a[0] >= b[0] && a[1] >= b[1] && a[2] <= b[2] && a[3] <= b[3]
                    && total_area(&flat(filled[i].overlay(&filled[j], OverlayRule::Difference, FillRule::NonZero))) < areas[i] * 1e-6
            })
    };
    let within: Vec<bool> = (0..items.len()).map(inside).collect();
    let has_inner = within.iter().any(|w| *w) || shapes.iter().chain(&bands).flatten().any(|s| s.len() > 1);
    // one object's closed shapes, without their holes if only the outer outlines are wanted
    let closed: Vec<Vec<Vec<Contour>>> = shapes
        .iter()
        .map(|s| if o.outer_only { s.iter().filter_map(|x| x.first().cloned()).collect::<Vec<Contour>>().simplify_shape(FillRule::NonZero) } else { s.clone() })
        .collect();
    let go = |i: usize, d: f64| -> Vec<Vec<Contour>> { closed[i].outline(&OutlineStyle::new(d).line_join(join())) };
    // the outlines of an object's open lines, joined with `with` (its closed shapes grown) where they meet
    let round_lines = |i: usize, with: Vec<Vec<Contour>>| -> Vec<Vec<Contour>> {
        if bands[i].is_empty() {
            return with;
        }
        let all = if with.is_empty() { bands[i].clone() } else { flat(bands[i].clone()).overlay(&flat(with), OverlayRule::Union, FillRule::NonZero) };
        if o.outer_only { all.into_iter().filter_map(|s| s.into_iter().next()).map(|c| vec![c]).collect() } else { all }
    };
    let tidy = |out: Vec<Vec<Contour>>| -> Vec<Path> {
        to_paths(out)
            .into_iter()
            .map(|p| Path::new(no_spikes(rdp_closed(&p.pts, OFFSET_TOL)), true))
            .filter(|p| p.pts.len() >= 3 && polygon_area(&p.pts).abs() > 1e-4)
            .collect()
    };
    let items = (0..items.len())
        .map(|i| {
            if (shapes[i].is_empty() && bands[i].is_empty()) || !(o.distance > 0.0) || (o.outer_only && within[i]) {
                return OffsetItem::default();
            }
            OffsetItem {
                outward: tidy(round_lines(i, if o.outward { go(i, o.distance) } else { vec![] })),
                inward: tidy(if o.inward { go(i, -o.distance) } else { vec![] }),
            }
        })
        .collect();
    OffsetResult { items, has_inner }
}

/// One cut line round everything these objects cover, `distance` mm outside their edge (negative: inside; 0: on it), for
/// Print & Cut. Objects that touch, or whose lines would cross, are cut out together. `holes`: cut the holes inside too.
pub fn cut_line(items: &[Vec<Path>], distance: f64, corners: Corners, holes: bool) -> Vec<Path> {
    let edges = |ps: Vec<Path>| if holes { ps } else { outer_edges(&ps) };
    let joined = edges(if holes { boolean(items, BoolOp::Union) } else { items.concat() });
    let tidy = |ps: Vec<Path>| -> Vec<Path> {
        ps.into_iter()
            .map(|p| Path::new(no_spikes(rdp_closed(&p.pts, OFFSET_TOL)), true))
            .filter(|p| p.pts.len() >= 3 && polygon_area(&p.pts).abs() > 1e-4)
            .collect()
    };
    if distance.abs() < 1e-6 {
        return tidy(joined);
    }
    let o = OffsetOptions { distance: distance.abs(), outward: distance > 0.0, inward: distance < 0.0, corners, outer_only: false };
    let r = offset_items(&[joined], &o).items.remove(0);
    // lines that meet round a gap would leave the gap as a hole
    tidy(edges(if distance > 0.0 { r.outward } else { r.inward }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sq(x: f64, y: f64, s: f64) -> Path {
        Path::new(vec![Pt::new(x, y), Pt::new(x + s, y), Pt::new(x + s, y + s), Pt::new(x, y + s)], true)
    }
    fn area(p: &[Path]) -> f64 {
        p.iter().map(|q| polygon_area(&q.pts)).sum::<f64>().abs()
    }

    #[test]
    fn cut_line_goes_round_everything() {
        let two = [vec![sq(0.0, 0.0, 10.0)], vec![sq(12.0, 0.0, 10.0)]];
        // on the edge: each its own; 2 mm out they meet and become one
        assert_eq!(cut_line(&two, 0.0, Corners::Round, false).len(), 2);
        assert!((area(&cut_line(&two, 0.0, Corners::Round, false)) - 200.0).abs() < 1e-6);
        let one = cut_line(&two, 2.0, Corners::Sharp, false);
        assert_eq!(one.len(), 1);
        assert!((area(&one) - 26.0 * 14.0).abs() < 0.1, "{}", area(&one));
        // inside: 1 mm in on every side
        assert!((area(&cut_line(&two, -1.0, Corners::Sharp, false)) - 128.0).abs() < 0.1);
        assert!(cut_line(&two, -6.0, Corners::Sharp, false).is_empty());
        // a ring: its hole only when asked for, and shapes round a gap leave no line in it
        let ring = [vec![sq(0.0, 0.0, 20.0), sq(5.0, 5.0, 10.0)]];
        assert_eq!(cut_line(&ring, 1.0, Corners::Round, false).len(), 1);
        assert_eq!(cut_line(&ring, 1.0, Corners::Round, true).len(), 2);
        assert_eq!(cut_line(&ring, 0.0, Corners::Round, true).len(), 2);
        let r = |x: f64, y: f64, w: f64, h: f64| vec![Path::new(vec![Pt::new(x, y), Pt::new(x + w, y), Pt::new(x + w, y + h), Pt::new(x, y + h)], true)];
        let frame = [r(0.0, 0.0, 30.0, 4.0), r(0.0, 26.0, 30.0, 4.0), r(0.0, 5.0, 4.0, 20.0), r(26.0, 5.0, 4.0, 20.0)];
        assert_eq!(cut_line(&frame, 1.0, Corners::Round, false).len(), 1);
        // open lines have no inside to cut round
        assert!(cut_line(&[vec![Path::new(vec![Pt::new(0.0, 0.0), Pt::new(5.0, 5.0)], false)]], 1.0, Corners::Round, false).is_empty());
    }

    #[test]
    fn open_lines_get_an_outline_round_them() {
        let line = |pts: &[(f64, f64)]| Path::new(pts.iter().map(|p| Pt::new(p.0, p.1)).collect(), false);
        let opt = |corners, outward, inward, outer_only| OffsetOptions { distance: 2.0, outward, inward, corners, outer_only };
        let straight = [vec![line(&[(0.0, 0.0), (30.0, 0.0)])]];
        // square ends stop where the line does; round ones go round it. The way asked for makes no difference
        for (out, inn) in [(true, false), (false, true), (true, true)] {
            let r = offset_items(&straight, &opt(Corners::Sharp, out, inn, false));
            assert_eq!((r.items[0].outward.len(), r.items[0].inward.len(), r.has_inner), (1, 0, false));
            assert!(r.items[0].outward[0].closed && (area(&r.items[0].outward) - 120.0).abs() < 0.01);
        }
        let r = offset_items(&straight, &opt(Corners::Round, true, false, false));
        assert!((area(&r.items[0].outward) - 120.0 - std::f64::consts::PI * 4.0).abs() < 0.1, "{}", area(&r.items[0].outward));
        // and the outline can be offset again
        let again = offset_items(&[r.items[0].outward.clone()], &opt(Corners::Round, true, false, false));
        assert!((area(&again.items[0].outward) - 240.0 - std::f64::consts::PI * 16.0).abs() < 0.2);
        // a corner, sharp: 4 wide all along
        let bend = offset_items(&[vec![line(&[(0.0, 0.0), (20.0, 0.0), (20.0, 20.0)])]], &opt(Corners::Sharp, true, false, false));
        assert!((area(&bend.items[0].outward) - 160.0).abs() < 0.01);
        // crossing lines of one object share an outline; round a gap there's an inner one, unless it's left out
        let cross = offset_items(&[vec![line(&[(0.0, 10.0), (20.0, 10.0)]), line(&[(10.0, 0.0), (10.0, 20.0)])]], &opt(Corners::Sharp, true, false, false));
        assert_eq!(cross.items[0].outward.len(), 1);
        assert!((area(&cross.items[0].outward) - 144.0).abs() < 0.01);
        let round_gap = [vec![line(&[(0.0, 0.0), (20.0, 0.0), (20.0, 20.0), (0.0, 20.0), (0.0, 0.0)])]];
        let r = offset_items(&round_gap, &opt(Corners::Sharp, true, false, false));
        assert!(r.has_inner && r.items[0].outward.len() == 2);
        assert_eq!(offset_items(&round_gap, &opt(Corners::Sharp, true, false, true)).items[0].outward.len(), 1);
        // a closed shape and a line in one object: inward, each in its own way; outward, one outline where they meet
        let both = [vec![sq(0.0, 0.0, 20.0), line(&[(20.0, 10.0), (40.0, 10.0)])]];
        let r = offset_items(&both, &opt(Corners::Sharp, false, true, false));
        assert!((area(&r.items[0].inward) - 256.0).abs() < 0.1 && (area(&r.items[0].outward) - 80.0).abs() < 0.1);
        let r = offset_items(&both, &opt(Corners::Sharp, true, false, false));
        assert_eq!(r.items[0].outward.len(), 1);
        assert!((area(&r.items[0].outward) - 576.0 - 72.0).abs() < 0.1, "{}", area(&r.items[0].outward));
        // nothing to go round
        assert!(offset_items(&[vec![line(&[(5.0, 5.0), (5.0, 5.0)])]], &opt(Corners::Round, true, false, false)).items[0].outward.is_empty());
    }

    #[test]
    fn offsetting_again_leaves_no_spikes() {
        // bars at every angle, offset again and again: some sharp ones had a hair-thin spike in an edge, as long as the distance
        for c in [Corners::Sharp, Corners::Bevel, Corners::Round] {
            for i in 0..700 {
                let (sin, cos) = (i as f64 * 0.009).sin_cos();
                let l = 20.0 + (i % 37) as f64;
                let at = |x: f64, y: f64| Pt::new(50.0 + x * cos - y * sin, 50.0 + x * sin + y * cos);
                let mut ps = vec![Path::new(vec![at(0.0, -1.5), at(l, -1.5), at(l, 1.5), at(0.0, 1.5)], true)];
                for _ in 0..3 {
                    let o = OffsetOptions { distance: 1.5, outward: true, inward: false, corners: c, outer_only: false };
                    ps = offset_items(&[ps], &o).items.remove(0).outward;
                }
                assert_eq!(ps.len(), 1);
                let p = &ps[0].pts;
                if c == Corners::Sharp {
                    assert_eq!(p.len(), 4, "{i}: {p:?}");
                    assert!((area(&ps) - (l + 9.0) * 12.0).abs() < 0.2);
                }
                for k in 0..p.len() {
                    let (a, b, d) = (p[k], p[(k + 1) % p.len()], p[(k + 2) % p.len()]);
                    let (u, v) = ((b.x - a.x, b.y - a.y), (d.x - b.x, d.y - b.y));
                    assert!((u.0 * v.0 + u.1 * v.1) / (u.0.hypot(u.1) * v.0.hypot(v.1)) > -0.9, "{c:?} {i}");
                }
            }
        }
    }

    #[test]
    fn union_and_subtract() {
        let a = vec![sq(0.0, 0.0, 10.0)];
        let b = vec![sq(5.0, 5.0, 10.0)];
        assert!((area(&boolean(&[a.clone(), b.clone()], BoolOp::Union)) - 175.0).abs() < 1e-6);
        assert!((area(&boolean(&[a.clone(), b.clone()], BoolOp::Subtract)) - 75.0).abs() < 1e-6);
        assert!((area(&boolean(&[a, b], BoolOp::Intersect)) - 25.0).abs() < 1e-6);
    }

    fn line(pts: &[(f64, f64)]) -> Path {
        Path::new(pts.iter().map(|&(x, y)| Pt::new(x, y)).collect(), false)
    }
    fn lengths(p: &[Path]) -> Vec<f64> {
        let mut l: Vec<f64> = p.iter().filter(|q| !q.closed).map(|q| q.pts.windows(2).map(|w| (w[0].x - w[1].x).hypot(w[0].y - w[1].y)).sum()).collect();
        l.sort_by(f64::total_cmp);
        l
    }

    #[test]
    fn open_lines_are_kept_inside_or_outside() {
        let shape = vec![sq(0.0, 0.0, 10.0)];
        // a pattern of crossing lines, in two objects: one piece each, not cut where they cross
        let a = vec![line(&[(-5.0, 2.0), (15.0, 2.0)]), line(&[(3.0, -5.0), (3.0, 5.0)])];
        let b = vec![line(&[(-5.0, 4.0), (15.0, 4.0)]), line(&[(20.0, 0.0), (30.0, 0.0)])];
        let all = [shape.clone(), a.clone(), b.clone()];
        let near = |l: Vec<f64>, want: &[f64]| assert!(l.len() == want.len() && l.iter().zip(want).all(|(a, b)| (a - b).abs() < 1e-4), "{l:?} {want:?}");
        let inside = combine(&all, &[], BoolOp::Intersect);
        assert!(inside.iter().all(|p| !p.closed), "only the lines");
        near(lengths(&inside), &[5.0, 10.0, 10.0]);
        // the pattern picked first
        near(lengths(&combine(&[a.clone(), shape.clone()], &[], BoolOp::Intersect)), &[5.0, 10.0]);
        near(lengths(&combine(&[a.clone(), shape.clone()], &[], BoolOp::Subtract)), &[5.0, 5.0, 5.0]);
        // the square stays a square; the lines taken from it have no area
        let cut = combine(&all, &[], BoolOp::Subtract);
        assert!((area(&cut) - 100.0).abs() < 1e-6 && lengths(&cut).is_empty());
        let welded = combine(&[shape.clone(), a.clone()], &[], BoolOp::Union);
        assert_eq!(welded.len(), 3);
        near(lengths(&welded), &[10.0, 20.0]);
        assert!(combine(&[a, b], &[], BoolOp::Intersect).is_empty());
        // a line that zigzags out and back in
        near(lengths(&combine(&[shape, vec![line(&[(5.0, 5.0), (15.0, 5.0), (15.0, 8.0), (5.0, 8.0)])]], &[], BoolOp::Intersect)), &[5.0, 5.0]);
    }

    #[test]
    fn a_group_counts_as_one_object() {
        let shape = vec![sq(0.0, 0.0, 10.0)];
        let dots = [vec![sq(1.0, 1.0, 2.0)], vec![sq(5.0, 1.0, 2.0)], vec![sq(9.0, 5.0, 2.0)]];
        let items = [shape, dots[0].clone(), dots[1].clone(), dots[2].clone()];
        assert!(combine(&items, &[], BoolOp::Intersect).is_empty(), "nothing is in all four");
        let out = combine(&items, &[0, 1, 1, 1], BoolOp::Intersect);
        assert_eq!(out.len(), 3);
        assert!((area(&out) - 10.0).abs() < 1e-6);
        // a dot in a shape's hole, and overlapping parts of one group, count once
        let over = combine(&[vec![sq(0.0, 0.0, 10.0)], vec![sq(1.0, 1.0, 4.0)], vec![sq(3.0, 1.0, 4.0)]], &[0, 1, 1], BoolOp::Intersect);
        assert!((area(&over) - 24.0).abs() < 1e-6);
    }

    #[test]
    fn kerf_offset_grows_outline_and_shrinks_slots() {
        // 20×20 panel with a 5×5 slot; +0.5 mm → outline 21×21, slot 4×4
        let panel = vec![sq(0.0, 0.0, 20.0), sq(7.5, 7.5, 5.0)];
        let out = offset(&panel, 0.5, false);
        assert_eq!(out.len(), 2);
        let mut areas: Vec<f64> = out.iter().map(|p| polygon_area(&p.pts).abs()).collect();
        areas.sort_by(|a, b| a.partial_cmp(b).unwrap());
        assert!((areas[0] - 16.0).abs() < 0.2, "slot {}", areas[0]);
        assert!((areas[1] - 441.0).abs() < 0.5, "outline {}", areas[1]);
    }

    #[test]
    fn offset_grows_and_shrinks() {
        let a = vec![sq(0.0, 0.0, 10.0)];
        let out = offset(&a, 1.0, false);
        assert!((area(&out) - 144.0).abs() < 0.5, "{}", area(&out));
        let inn = offset(&a, -1.0, false);
        assert!((area(&inn) - 64.0).abs() < 0.5, "{}", area(&inn));
    }

    fn opts(distance: f64, outward: bool, inward: bool, corners: Corners, outer_only: bool) -> OffsetOptions {
        OffsetOptions { distance, outward, inward, corners, outer_only }
    }

    #[test]
    fn offsets_both_ways_with_each_corner() {
        let a = [vec![sq(0.0, 0.0, 10.0)]];
        // the corners: full squares, cut across, or quarter circles
        let pi = std::f64::consts::PI;
        for (c, extra) in [(Corners::Sharp, 4.0), (Corners::Bevel, 2.0), (Corners::Round, pi)] {
            let r = offset_items(&a, &opts(1.0, true, true, c, false));
            assert!((area(&r.items[0].outward) - 140.0 - extra).abs() < 0.05, "{c:?} {}", area(&r.items[0].outward));
            assert!((area(&r.items[0].inward) - 64.0).abs() < 0.05, "{c:?} {}", area(&r.items[0].inward));
            assert!(!r.has_inner);
        }
        let one = offset_items(&a, &opts(1.0, true, false, Corners::Sharp, false));
        assert!(one.items[0].inward.is_empty() && one.items[0].outward[0].pts.len() == 4);
        // further in than there is room: nothing inside, the outside still there
        let r = offset_items(&a, &opts(6.0, true, true, Corners::Round, false));
        assert!(r.items[0].inward.is_empty() && !r.items[0].outward.is_empty());
    }

    #[test]
    fn outer_outlines_only_leaves_out_holes_and_what_lies_inside() {
        let ring = vec![sq(0.0, 0.0, 20.0), sq(5.0, 5.0, 10.0)];
        let r = offset_items(&[ring.clone()], &opts(1.0, true, false, Corners::Sharp, false));
        assert!(r.has_inner && r.items[0].outward.len() == 2);
        let r = offset_items(&[ring], &opts(1.0, true, false, Corners::Sharp, true));
        assert!(r.items[0].outward.len() == 1 && (area(&r.items[0].outward) - 484.0).abs() < 0.1);
        // separate objects: one inside another is left out, one beside it or only overlapping isn't
        let objs = [vec![sq(5.0, 5.0, 4.0)], vec![sq(0.0, 0.0, 20.0)], vec![sq(18.0, 0.0, 6.0)]];
        let r = offset_items(&objs, &opts(1.0, true, false, Corners::Sharp, true));
        assert!(r.has_inner && r.items[0].outward.is_empty() && !r.items[1].outward.is_empty() && !r.items[2].outward.is_empty());
        // two the same: neither counts as inside the other
        let r = offset_items(&[vec![sq(0.0, 0.0, 5.0)], vec![sq(0.0, 0.0, 5.0)]], &opts(1.0, true, false, Corners::Sharp, true));
        assert!(!r.has_inner && r.items.iter().all(|i| !i.outward.is_empty()));
    }

    #[test]
    fn an_offset_keeps_few_points_and_its_shape() {
        // a circle drawn with far more points than it needs
        let n = 4000;
        let c = Path::new((0..n).map(|i| { let a = i as f64 / n as f64 * std::f64::consts::TAU; Pt::new(20.0 * a.cos(), 20.0 * a.sin()) }).collect(), true);
        let r = offset_items(&[vec![c]], &opts(2.0, true, false, Corners::Round, false));
        let p = &r.items[0].outward[0].pts;
        assert!(p.len() < 400, "{}", p.len());
        assert!(p.iter().all(|q| (q.x.hypot(q.y) - 22.0).abs() < 0.02));
    }
}
