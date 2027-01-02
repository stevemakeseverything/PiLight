// Cut Shapes: uses the second (last) selected closed vector shape on a Cut/Line (or Tool)
// layer as a cutter to slice the earlier selected shape(s), then removes the cutter.
// - Targets on Cut/Line layers are split cleanly at the cutter boundary as open paths.
// - Targets on Fill layers are clipped via boolean Intersect + Subtract so every resulting
//   piece remains a closed path that fills cleanly.
import { api } from "./api";
import { t as tr } from "./i18n";
import { newId } from "./store";
import { cameFrom } from "./sketch";
import type { Doc, Item, Layer, Path, Pt, VectorItem } from "./types";

const END_EPS = 1e-3;
const PARALLEL_EPS = 1e-10;
const TOUCH_TOL = 1e-4;

export type BoolOpFn = (items: Path[][], op: "union" | "subtract" | "intersect" | "exclude") => Promise<Path[]>;

interface Seg {
  a: Pt;
  b: Pt;
  len: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

interface PathMeasure {
  pts: Pt[];
  closed: boolean;
  segs: Seg[];
  cum: number[];
  total: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

function measurePath(p: Path): PathMeasure | null {
  const pts = p.pts;
  const n = pts.length;
  const count = p.closed ? n : n - 1;
  if (count < 1 || (p.closed && n < 2)) return null;
  const segs: Seg[] = [];
  const cum: number[] = [0];
  let total = 0;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < count; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const sMinX = Math.min(a.x, b.x), sMaxX = Math.max(a.x, b.x);
    const sMinY = Math.min(a.y, b.y), sMaxY = Math.max(a.y, b.y);
    if (sMinX < minX) minX = sMinX;
    if (sMaxX > maxX) maxX = sMaxX;
    if (sMinY < minY) minY = sMinY;
    if (sMaxY > maxY) maxY = sMaxY;
    segs.push({ a, b, len, minX: sMinX, maxX: sMaxX, minY: sMinY, maxY: sMaxY });
    total += len;
    cum.push(total);
  }
  if (total < END_EPS) return null;
  return { pts, closed: p.closed, segs, cum, total, minX, maxX, minY, maxY };
}

function boxesOverlap(a: { minX: number; maxX: number; minY: number; maxY: number }, b: { minX: number; maxX: number; minY: number; maxY: number }): boolean {
  return a.minX <= b.maxX + TOUCH_TOL && a.maxX >= b.minX - TOUCH_TOL && a.minY <= b.maxY + TOUCH_TOL && a.maxY >= b.minY - TOUCH_TOL;
}

function segIntersections(A: Seg, B: Seg): number[] {
  if (A.len < 1e-9 || B.len < 1e-9 || !boxesOverlap(A, B)) return [];
  const rx = A.b.x - A.a.x, ry = A.b.y - A.a.y;
  const sx = B.b.x - B.a.x, sy = B.b.y - B.a.y;
  const qpx = B.a.x - A.a.x, qpy = B.a.y - A.a.y;
  const denom = rx * sy - ry * sx;

  if (Math.abs(denom) > PARALLEL_EPS) {
    const t = (qpx * sy - qpy * sx) / denom;
    const u = (qpx * ry - qpy * rx) / denom;
    const tTol = TOUCH_TOL / Math.max(A.len, 1e-6);
    const uTol = TOUCH_TOL / Math.max(B.len, 1e-6);
    if (t >= -tTol && t <= 1 + tTol && u >= -uTol && u <= 1 + uTol) {
      return [Math.min(1, Math.max(0, t))];
    }
    return [];
  }

  // Collinear touching boundary: record overlap endpoints
  const perp = Math.abs(qpx * ry - qpy * rx) / A.len;
  if (perp > TOUCH_TOL) return [];
  const r2 = rx * rx + ry * ry;
  const t0 = (qpx * rx + qpy * ry) / r2;
  const t1 = ((B.b.x - A.a.x) * rx + (B.b.y - A.a.y) * ry) / r2;
  const lo = Math.max(0, Math.min(t0, t1));
  const hi = Math.min(1, Math.max(t0, t1));
  if (hi < lo - TOUCH_TOL / A.len) return [];
  const out: number[] = [];
  if (lo > 1e-5 && lo < 1 - 1e-5) out.push(lo);
  if (hi > 1e-5 && hi < 1 - 1e-5 && Math.abs(hi - lo) > 1e-5) out.push(hi);
  return out;
}

function pointAtS(m: PathMeasure, rawS: number): Pt {
  const s = m.closed ? ((rawS % m.total) + m.total) % m.total : Math.min(m.total, Math.max(0, rawS));
  for (let i = 0; i < m.segs.length; i++) {
    if (s <= m.cum[i + 1] || i === m.segs.length - 1) {
      const seg = m.segs[i];
      if (seg.len < 1e-9) return { x: seg.a.x, y: seg.a.y };
      const t = Math.min(1, Math.max(0, (s - m.cum[i]) / seg.len));
      return { x: seg.a.x + (seg.b.x - seg.a.x) * t, y: seg.a.y + (seg.b.y - seg.a.y) * t };
    }
  }
  const last = m.segs[m.segs.length - 1].b;
  return { x: last.x, y: last.y };
}

function pushUnique(out: Pt[], p: Pt) {
  const prev = out[out.length - 1];
  if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > 1e-5) {
    out.push({ x: p.x, y: p.y });
  }
}

function sliceLinear(m: PathMeasure, s0: number, s1: number): Pt[] {
  const out: Pt[] = [];
  pushUnique(out, pointAtS(m, s0));
  for (let i = 0; i < m.segs.length; i++) {
    const endS = m.cum[i + 1];
    if (endS > s0 + 1e-6 && endS < s1 - 1e-6) pushUnique(out, m.segs[i].b);
  }
  pushUnique(out, pointAtS(m, s1));
  return out;
}

function sliceClosed(m: PathMeasure, s0: number, s1: number): Pt[] {
  if (s1 <= m.total + 1e-9) return sliceLinear(m, s0, Math.min(s1, m.total));
  const out = sliceLinear(m, s0, m.total);
  for (const p of sliceLinear(m, 0, s1 - m.total)) pushUnique(out, p);
  return out;
}

function dedupeCuts(raw: number[], total: number, closed: boolean): number[] {
  const sorted = raw
    .map((s) => (closed ? ((s % total) + total) % total : Math.min(total, Math.max(0, s))))
    .sort((a, b) => a - b);
  const out: number[] = [];
  for (const s of sorted) {
    if (!closed && (s <= END_EPS || s >= total - END_EPS)) continue;
    if (out.length && s - out[out.length - 1] <= END_EPS) continue;
    out.push(s);
  }
  if (closed && out.length > 1 && total - out[out.length - 1] + out[0] <= END_EPS) {
    out.pop();
  }
  return out;
}

/** Even-odd point-in-polygon test against one or more closed cutter loops (handles holes). */
export function pointInClosedPaths(pt: Pt, cutterPaths: Path[]): boolean {
  let inside = false;
  for (const path of cutterPaths) {
    if (!path.closed || path.pts.length < 3) continue;
    const pts = path.pts;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const a = pts[i], b = pts[j];
      if ((a.y > pt.y) !== (b.y > pt.y)) {
        const ix = a.x + ((pt.y - a.y) * (b.x - a.x)) / (b.y - a.y);
        if (pt.x < ix) inside = !inside;
      }
    }
  }
  return inside;
}

/**
 * Split `targetPaths` along the boundaries of `cutterPaths` (closed loops) into open `inside`
 * and `outside` paths without adding cutter boundary segments. Paths that never cross the cutter
 * keep their original closed/open state.
 */
export function cutOpenPaths(targetPaths: Path[], cutterPaths: Path[]): { inside: Path[]; outside: Path[]; crossed: boolean } {
  const closedCutters = cutterPaths.filter((p) => p.closed && p.pts.length >= 3);
  const cutterMeasures = closedCutters.map(measurePath).filter((m): m is PathMeasure => !!m);
  const inside: Path[] = [];
  const outside: Path[] = [];
  let crossed = false;

  for (const path of targetPaths) {
    const m = measurePath(path);
    if (!m) continue;
    const rawCuts: number[] = [];
    for (const cm of cutterMeasures) {
      if (!boxesOverlap(m, cm)) continue;
      for (let i = 0; i < m.segs.length; i++) {
        const segA = m.segs[i];
        for (let j = 0; j < cm.segs.length; j++) {
          const ts = segIntersections(segA, cm.segs[j]);
          for (const t of ts) rawCuts.push(m.cum[i] + t * segA.len);
        }
      }
    }
    const cuts = dedupeCuts(rawCuts, m.total, m.closed);

    if (!m.closed && cuts.length >= 1) {
      crossed = true;
      const stops = [0, ...cuts, m.total];
      for (let i = 0; i < stops.length - 1; i++) {
        const sA = stops[i], sB = stops[i + 1];
        if (sB - sA <= END_EPS) continue;
        const pts = sliceLinear(m, sA, sB);
        if (pts.length < 2) continue;
        const mid = pointAtS(m, (sA + sB) / 2);
        (pointInClosedPaths(mid, closedCutters) ? inside : outside).push({ pts, closed: false });
      }
      continue;
    }

    if (m.closed && cuts.length >= 2) {
      crossed = true;
      for (let i = 0; i < cuts.length; i++) {
        const sA = cuts[i];
        const sB = i + 1 < cuts.length ? cuts[i + 1] : cuts[0] + m.total;
        if (sB - sA <= END_EPS) continue;
        const pts = sliceClosed(m, sA, sB);
        if (pts.length < 2) continue;
        const mid = pointAtS(m, (sA + sB) / 2);
        (pointInClosedPaths(mid, closedCutters) ? inside : outside).push({ pts, closed: false });
      }
      continue;
    }

    // No crossing: keep intact path on whichever side of the cutter it sits
    const probe = pointAtS(m, m.total * 0.5);
    (pointInClosedPaths(probe, closedCutters) ? inside : outside).push(path);
  }

  return { inside, outside, crossed };
}

/** A layer that engraves a filled interior (directly or via a fill sub-layer). */
export function isFillLayer(layer: Layer | undefined): boolean {
  return !!layer && (layer.mode === "fill" || !!layer.subs?.some((s) => s.mode === "fill"));
}

/** A layer allowed to act as a geometric cutter: Cut, Line (`mode === "line"`), or Tool. */
export function isCutterLayer(layer: Layer | undefined): boolean {
  return !!layer && (layer.mode === "line" || layer.mode === "tool");
}

/** Resolve `(targets, cutter)` from selection order: the last selected vector is the cutter. */
export function resolveCutShapes(doc: Doc, selection: string[]): { targets: VectorItem[]; cutter: VectorItem; cutterPaths: Path[] } | { error: string } {
  const vectors = selection
    .map((id) => doc.items.find((i) => i.id === id))
    .filter((i): i is VectorItem => i?.kind === "vector");
  if (vectors.length < 2) {
    return { error: tr("Select the shape(s) to cut first, then Shift-click a closed Cut/Line shape as the cutter.") };
  }
  const cutter = vectors[vectors.length - 1];
  const targets = vectors.slice(0, -1);
  const cutterLayer = doc.layers.find((l) => l.id === cutter.layerId);
  if (!isCutterLayer(cutterLayer)) {
    return { error: tr("The last selected shape (cutter) must be on a Cut or Line layer.") };
  }
  const cutterPaths = cutter.paths.filter((p) => p.closed && p.pts.length >= 3);
  if (!cutterPaths.length) {
    return { error: tr("The cutter shape must be a closed shape.") };
  }
  return { targets, cutter, cutterPaths };
}

/** Fast check for toolbar / menu enablement. */
export function canCutShapes(doc: Doc, selection: string[]): boolean {
  return !("error" in resolveCutShapes(doc, selection));
}

/**
 * Pure document transform for Cut Shapes: cuts every target using the last selected closed
 * Cut/Line shape, keeping Cut/Line targets open and Fill targets closed, and removes the cutter.
 */
export async function cutShapesInDoc(
  doc: Doc,
  selection: string[],
  boolOp: BoolOpFn = api.booleanOp,
): Promise<{ doc: Doc; selection: string[]; pieces: number } | { error: string }> {
  const resolved = resolveCutShapes(doc, selection);
  if ("error" in resolved) return resolved;
  const { targets, cutter, cutterPaths } = resolved;

  const replacement = new Map<string, VectorItem[]>();
  const madeIds: string[] = [];
  let anyInside = false;
  let anyOutside = false;
  let anyCrossed = false;

  for (const target of targets) {
    const layer = doc.layers.find((l) => l.id === target.layerId);
    const fill = isFillLayer(layer) && target.paths.some((p) => p.closed && p.pts.length >= 3);

    let insidePaths: Path[] = [];
    let outsidePaths: Path[] = [];

    if (fill) {
      const closed = target.paths.filter((p) => p.closed);
      insidePaths = await boolOp([closed, cutterPaths], "intersect");
      outsidePaths = await boolOp([closed, cutterPaths], "subtract");
      // Ensure Fill cut results remain closed paths
      insidePaths = insidePaths.map((p) => ({ ...p, closed: true }));
      outsidePaths = outsidePaths.map((p) => ({ ...p, closed: true }));
      if (insidePaths.length && outsidePaths.length) anyCrossed = true;
    } else {
      const cut = cutOpenPaths(target.paths, cutterPaths);
      insidePaths = cut.inside;
      outsidePaths = cut.outside;
      if (cut.crossed) anyCrossed = true;
    }

    if (insidePaths.length) anyInside = true;
    if (outsidePaths.length) anyOutside = true;

    const { shape: _s, text: _t, barcode: _b, made: _m, geo: _geo, groupId: _g, innerGroups: _ig, ...rest } = target;
    const pieces: VectorItem[] = [];
    if (insidePaths.length && outsidePaths.length) {
      pieces.push(
        { ...rest, id: target.id, paths: outsidePaths },
        { ...rest, id: newId(), paths: insidePaths },
      );
    } else if (insidePaths.length) {
      pieces.push({ ...rest, id: target.id, paths: insidePaths });
    } else if (outsidePaths.length) {
      pieces.push({ ...rest, id: target.id, paths: outsidePaths });
    }
    // its sizes go along where their sides are still there (none left on an object that keeps its id means: taken off)
    if (target.geo && pieces.length) pieces[0] = { ...pieces[0], geo: target.geo };
    for (const p of pieces) cameFrom(p, [target.id]);
    replacement.set(target.id, pieces);
    for (const pc of pieces) madeIds.push(pc.id);
  }

  // Guard against accidental cutter deletion when the cutter misses every selected shape
  if (!anyCrossed && !(anyInside && anyOutside)) {
    return { error: tr("The cutter shape doesn't cross any selected shape.") };
  }

  const nextItems: Item[] = [];
  for (const it of doc.items) {
    if (it.id === cutter.id) continue; // cutter disappears
    const rep = replacement.get(it.id);
    if (rep) nextItems.push(...rep);
    else nextItems.push(it);
  }

  return {
    doc: { ...doc, items: nextItems },
    selection: madeIds,
    pieces: madeIds.length,
  };
}
