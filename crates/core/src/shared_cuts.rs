//! Cut shared lines once (Cut Optimization, the user, 2027-01-01): where a line of one shape lies on a line of another,
//! only the first is sent to the laser. The design keeps every shape whole; Remove Overlapping Lines changes the design.

use crate::model::{Path, Pt};
use std::collections::HashMap;

/// How much two lines side by side can be out of parallel (sine): the short sides of a curve and its copy are, where
/// they were divided at different places. Lines that cross this flat only meet over less than `SHORTEST`.
const PARALLEL: f64 = 0.2;
/// A shorter stretch isn't worth stopping for, mm: it's cut twice, as before.
const SHORTEST: f64 = 1.0;

/// What's left to cut of one path.
pub struct Piece {
    pub path: Path,
    /// which path it's from
    pub of: usize,
}

pub struct Shared {
    pub pieces: Vec<Piece>,
    /// for each path with nothing left to cut: the paths its lines are cut with
    pub gone: HashMap<usize, Vec<usize>>,
}

struct Seg {
    a: Pt,
    b: Pt,
    of: usize,
}

/// The lines that are cut so far, by where they are.
struct Grid {
    cell: f64,
    map: HashMap<(i64, i64), Vec<usize>>,
    segs: Vec<Seg>,
}

impl Grid {
    /// The cells within `pad` of a→b, column by column so a long slanted line doesn't take its whole box.
    fn cells(&self, a: Pt, b: Pt, pad: f64) -> Vec<(i64, i64)> {
        let c = self.cell;
        let (l, r) = if a.x <= b.x { (a, b) } else { (b, a) };
        let at = |x: f64| if r.x - l.x < 1e-12 { l.y } else { l.y + (r.y - l.y) * ((x - l.x) / (r.x - l.x)).clamp(0.0, 1.0) };
        let mut out = Vec::new();
        for x in ((l.x - pad) / c).floor() as i64..=((r.x + pad) / c).floor() as i64 {
            let (mut y0, mut y1) = if r.x - l.x < 1e-12 { (l.y, r.y) } else { (at(x as f64 * c - pad), at((x + 1) as f64 * c + pad)) };
            if y0 > y1 {
                std::mem::swap(&mut y0, &mut y1);
            }
            out.extend((((y0 - pad) / c).floor() as i64..=((y1 + pad) / c).floor() as i64).map(|y| (x, y)));
        }
        out
    }

    fn add(&mut self, a: Pt, b: Pt, of: usize) {
        let i = self.segs.len();
        self.segs.push(Seg { a, b, of });
        for k in self.cells(a, b, 0.0) {
            self.map.entry(k).or_default().push(i);
        }
    }

    /// The stretches of a→b (mm from `a`) that lie on lines already there, and whose lines those are.
    fn covered(&self, a: Pt, b: Pt, tol: f64) -> Vec<(f64, f64, usize)> {
        let len = a.dist(b);
        if len < 1e-9 {
            return vec![];
        }
        let (ux, uy) = ((b.x - a.x) / len, (b.y - a.y) / len);
        let mut near: Vec<usize> = self.cells(a, b, tol).iter().filter_map(|k| self.map.get(k)).flatten().copied().collect();
        near.sort_unstable();
        near.dedup();
        let mut out = Vec::new();
        for s in near.into_iter().map(|i| &self.segs[i]) {
            let sl = s.a.dist(s.b);
            let (vx, vy) = ((s.b.x - s.a.x) / sl, (s.b.y - s.a.y) / sl);
            if (ux * vy - uy * vx).abs() > PARALLEL {
                continue;
            }
            let t = |p: Pt| (p.x - a.x) * ux + (p.y - a.y) * uy;
            let (t0, t1) = (t(s.a), t(s.b));
            let (lo, hi) = (t0.min(t1).max(0.0), t0.max(t1).min(len));
            if hi - lo <= (len.min(sl) * 0.2).min(tol * 0.5).max(1e-9) {
                continue;
            }
            // how far apart they are where they lie side by side, not at ends far away
            let off = |d: f64| ((a.x + ux * d - s.a.x) * vy - (a.y + uy * d - s.a.y) * vx).abs();
            if off(lo) <= tol && off(hi) <= tol {
                out.push((lo, hi, s.of));
            }
        }
        out.sort_by(|p, q| p.0.total_cmp(&q.0));
        out
    }
}

/// Join stretches that meet or are `gap` apart (sorted by where they start).
fn joined(list: impl IntoIterator<Item = (f64, f64)>, gap: f64) -> Vec<(f64, f64)> {
    let mut out: Vec<(f64, f64)> = Vec::new();
    for (lo, hi) in list {
        match out.last_mut() {
            Some(l) if lo <= l.1 + gap => l.1 = l.1.max(hi),
            _ => out.push((lo, hi)),
        }
    }
    out
}

/// The part of a line (its corners and how far along each is) from `lo` to `hi`.
fn stretch(pts: &[Pt], at: &[f64], lo: f64, hi: f64) -> Vec<Pt> {
    let point = |d: f64| {
        let i = at.partition_point(|&x| x <= d).clamp(1, pts.len() - 1);
        let (a, b, l) = (pts[i - 1], pts[i], at[i] - at[i - 1]);
        let t = if l > 0.0 { ((d - at[i - 1]) / l).clamp(0.0, 1.0) } else { 0.0 };
        Pt::new(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t)
    };
    let mut out = vec![point(lo)];
    out.extend((0..pts.len()).filter(|&i| at[i] > lo + 1e-9 && at[i] < hi - 1e-9).map(|i| pts[i]));
    out.push(point(hi));
    out
}

/// Every line once: a stretch within `tol` mm of a line of an earlier path (or of the same one) is left out.
pub fn once(paths: &[Path], tol: f64) -> Shared {
    let tol = tol.max(1e-4);
    let ring = |p: &Path| -> Vec<Pt> {
        let mut pts = p.pts.clone();
        if p.closed {
            pts.extend(p.pts.first().copied());
        }
        pts
    };
    // cells about as big as the lines are long
    let (mut total, mut count, mut lo, mut hi) = (0.0, 0usize, Pt::new(f64::MAX, f64::MAX), Pt::new(f64::MIN, f64::MIN));
    for p in paths {
        for w in ring(p).windows(2) {
            total += w[0].dist(w[1]);
            count += 1;
        }
        for q in &p.pts {
            lo = Pt::new(lo.x.min(q.x), lo.y.min(q.y));
            hi = Pt::new(hi.x.max(q.x), hi.y.max(q.y));
        }
    }
    let span = (hi.x - lo.x).max(hi.y - lo.y).max(1.0);
    let cell = (2.0 * total / count.max(1) as f64).max(span / 1024.0).max(4.0 * tol);
    let mut grid = Grid { cell, map: HashMap::new(), segs: Vec::new() };
    let mut out = Shared { pieces: Vec::new(), gone: HashMap::new() };
    for (of, p) in paths.iter().enumerate() {
        let pts = ring(p);
        let mut at = vec![0.0];
        let mut cover: Vec<(f64, f64)> = Vec::new();
        let mut with: Vec<usize> = Vec::new();
        for w in pts.windows(2) {
            let (d, len) = (at[at.len() - 1], w[0].dist(w[1]));
            at.push(d + len);
            if len < 1e-9 {
                continue;
            }
            let found = grid.covered(w[0], w[1], tol);
            with.extend(found.iter().map(|f| f.2));
            let here = joined(found.iter().map(|f| (f.0, f.1)), tol);
            // only what's cut here counts for the lines after it
            let mut from = 0.0;
            for (a, b) in here.iter().copied().chain([(len, len)]) {
                if a - from > 1e-6 {
                    let q = |t: f64| Pt::new(w[0].x + (w[1].x - w[0].x) * t / len, w[0].y + (w[1].y - w[0].y) * t / len);
                    grid.add(q(from), q(a), of);
                }
                from = b;
            }
            cover.extend(here.iter().map(|(a, b)| (d + a, d + b)));
        }
        let len = at[at.len() - 1];
        let mut cover = joined(cover, tol);
        // a loop's first and last stretch are one where they meet
        let wraps = p.closed && cover.len() > 1 && cover[0].0 <= tol && cover[cover.len() - 1].1 >= len - tol;
        let (first, last) = (cover.first().copied(), cover.last().copied());
        cover.retain(|c| {
            let l = match (first, last) {
                (Some(f), Some(z)) if wraps && (*c == f || *c == z) => f.1 - f.0 + z.1 - z.0,
                _ => c.1 - c.0,
            };
            l >= SHORTEST.min(len * 0.5)
        });
        if cover.is_empty() || len <= 0.0 {
            out.pieces.push(Piece { path: p.clone(), of });
            continue;
        }
        let mut free: Vec<(f64, f64)> = Vec::new();
        let mut from = 0.0;
        for (a, b) in cover.into_iter().chain([(len, len)]) {
            if a - from > tol {
                free.push((from, a));
            }
            from = b;
        }
        if free.is_empty() {
            with.sort_unstable();
            with.dedup();
            out.gone.insert(of, with);
            continue;
        }
        let mut left: Vec<Vec<Pt>> = free.iter().map(|&(a, b)| stretch(&pts, &at, a, b)).collect();
        // and so are the first and last piece of a loop
        if p.closed && left.len() > 1 && free[0].0 <= 1e-9 && free[free.len() - 1].1 >= len - 1e-9 {
            let start = left.remove(0);
            if let Some(end) = left.last_mut() {
                end.extend(&start[1..]);
            }
        }
        out.pieces.extend(left.into_iter().map(|pts| Piece { path: Path { pts, closed: false, nodes: None, own_tabs: p.own_tabs.clone() }, of }));
    }
    out
}

/// The holding tabs that lie on this piece of the path they were placed on.
pub fn tabs_on(piece: &[Pt], tabs: &[Pt]) -> Vec<Pt> {
    let near = |q: &Pt| {
        piece.windows(2).any(|w| {
            let l = w[0].dist(w[1]);
            let t = if l > 0.0 { (((q.x - w[0].x) * (w[1].x - w[0].x) + (q.y - w[0].y) * (w[1].y - w[0].y)) / (l * l)).clamp(0.0, 1.0) } else { 0.0 };
            Pt::new(w[0].x + (w[1].x - w[0].x) * t, w[0].y + (w[1].y - w[0].y) * t).dist(*q) < 0.05
        })
    };
    tabs.iter().filter(|q| near(q)).copied().collect()
}

/// Where a layer's automatic tabs go on a whole path (as `plan::tab_runs` spaces them).
pub fn auto_tabs(p: &Path, count: usize, size: f64) -> Vec<Pt> {
    let mut pts = p.pts.clone();
    if p.closed {
        pts.push(p.pts[0]);
    }
    let mut at = vec![0.0];
    for w in pts.windows(2) {
        at.push(at[at.len() - 1] + w[0].dist(w[1]));
    }
    let len = at[at.len() - 1];
    if len <= 0.0 || count == 0 || size * count as f64 * 2.0 >= len {
        return vec![];
    }
    (0..count).map(|i| (i as f64 + 0.5) * len / count as f64).map(|d| stretch(&pts, &at, d, d)[0]).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: f64, y: f64, w: f64, h: f64) -> Path {
        Path::new(vec![Pt::new(x, y), Pt::new(x + w, y), Pt::new(x + w, y + h), Pt::new(x, y + h)], true)
    }
    fn circle(x: f64, y: f64, r: f64, n: usize, turn: f64) -> Path {
        Path::new((0..n).map(|i| { let a = turn + i as f64 / n as f64 * std::f64::consts::TAU; Pt::new(x + r * a.cos(), y + r * a.sin()) }).collect(), true)
    }
    fn length(s: &Shared) -> f64 {
        s.pieces.iter().map(|p| {
            let w: f64 = p.path.pts.windows(2).map(|w| w[0].dist(w[1])).sum();
            w + if p.path.closed { p.path.pts[0].dist(p.path.pts[p.path.pts.len() - 1]) } else { 0.0 }
        }).sum()
    }

    #[test]
    fn touching_shapes_share_their_line() {
        for gap in [0.0, 0.02] {
            let s = once(&[rect(0.0, 0.0, 20.0, 20.0), rect(20.0 + gap, 0.0, 20.0, 20.0)], 0.025);
            assert_eq!(s.pieces.len(), 2);
            assert!(s.pieces[0].path.closed && !s.pieces[1].path.closed);
            assert!((length(&s) - 140.0).abs() < 0.1, "{}", length(&s));
        }
        // farther apart than the distance, or only crossing: nothing changes
        for p in [rect(20.05, 0.0, 20.0, 20.0), rect(10.0, 10.0, 20.0, 20.0)] {
            let s = once(&[rect(0.0, 0.0, 20.0, 20.0), p], 0.025);
            assert!(s.pieces.iter().all(|p| p.path.closed));
        }
    }

    #[test]
    fn a_shorter_side_and_a_line_on_its_own() {
        // the small one's side lies in the middle of the long one's
        let s = once(&[rect(0.0, 0.0, 20.0, 60.0), rect(20.0, 20.0, 10.0, 10.0)], 0.025);
        assert!((length(&s) - 190.0).abs() < 1e-6);
        // the other way round the long side is left in one piece, round its first point
        let s = once(&[rect(20.0, 20.0, 10.0, 10.0), rect(0.0, 0.0, 20.0, 60.0)], 0.025);
        assert!((length(&s) - 190.0).abs() < 1e-6);
        assert_eq!(s.pieces.len(), 2);
        // out and back on one line
        let s = once(&[Path::new(vec![Pt::new(0.0, 0.0), Pt::new(30.0, 0.0), Pt::new(0.0, 0.0)], false)], 0.025);
        assert!((length(&s) - 30.0).abs() < 0.1, "{}", length(&s));
    }

    #[test]
    fn a_grid_of_squares_is_cut_once() {
        let all: Vec<Path> = (0..9).map(|i| rect((i % 3) as f64 * 10.0, (i / 3) as f64 * 10.0, 10.0, 10.0)).collect();
        assert!((length(&once(&all, 0.025)) - 240.0).abs() < 1e-6);
        // the middle one drawn last has no line of its own
        let mut last = all.clone();
        let mid = last.remove(4);
        last.push(mid);
        let s = once(&last, 0.025);
        assert!((length(&s) - 240.0).abs() < 1e-6);
        assert_eq!(s.gone[&8].len(), 4);
    }

    #[test]
    fn curves() {
        let c = circle(50.0, 50.0, 20.0, 90, 0.0);
        // a copy, also one divided at other places and drawn from elsewhere
        for (n, turn) in [(90, 0.0), (90, 0.035), (77, 1.0)] {
            let s = once(&[c.clone(), circle(50.0, 50.0, 20.0, n, turn)], 0.025);
            assert!((length(&s) - length(&once(&[c.clone()], 0.025))).abs() < 0.5, "{n} {turn}: {}", length(&s));
        }
        // on its own a curve doesn't lie on itself, however fine
        for n in [8, 90, 5000] {
            assert!(once(&[circle(0.0, 0.0, 5.0, n, 0.0)], 0.025).pieces[0].path.closed);
        }
        assert!(once(&[circle(0.0, 0.0, 0.3, 60, 0.0)], 0.025).pieces[0].path.closed);
    }

    #[test]
    fn slanted_lines_and_many_of_them() {
        // diagonal neighbors
        let tri = |f: bool| Path::new(if f { vec![Pt::new(0.0, 0.0), Pt::new(300.0, 200.0), Pt::new(0.0, 200.0)] } else { vec![Pt::new(300.0, 200.0), Pt::new(300.0, 0.0), Pt::new(0.0, 0.0)] }, true);
        assert!((length(&once(&[tri(true), tri(false)], 0.025)) - (1000.0 + 300f64.hypot(200.0))).abs() < 1e-6);
        let many: Vec<Path> = (0..10_000).map(|i| rect((i % 100) as f64 * 5.0, (i / 100) as f64 * 5.0, 5.0, 5.0)).collect();
        assert!((length(&once(&many, 0.025)) - 101.0 * 500.0 * 2.0).abs() < 1e-3);
    }
}
