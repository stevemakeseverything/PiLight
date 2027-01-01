import { moveMade } from "./plugins/made";
import { mapRuled } from "./sketch";
import type { BBox, ImageItem, Item, Linear, Path, Pt, ShapeSpec, ShapeType, TextSpec, VectorItem } from "./types";
import { ellipseNodes, filletNodes, mapNode, roundPath, withNodes } from "./bezier";
import { libInfo, libraryPaths } from "./shapeLibrary";

export const emptyBox = (): BBox => ({ minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });

export function addPt(b: BBox, p: Pt) {
  if (p.x < b.minX) b.minX = p.x;
  if (p.y < b.minY) b.minY = p.y;
  if (p.x > b.maxX) b.maxX = p.x;
  if (p.y > b.maxY) b.maxY = p.y;
}

/** Corners of an image as placed (rotation applied), clockwise from top-left. */
export function imageCorners(it: ImageItem): Pt[] {
  const f = imageToWorld(it);
  return [{ x: it.x, y: it.y }, { x: it.x + it.w, y: it.y }, { x: it.x + it.w, y: it.y + it.h }, { x: it.x, y: it.y + it.h }].map(f);
}

/**
 * Map a point given in the image's unrotated rectangle (x..x+w, y..y+h) to
 * where it appears on the bed (mirror in the image frame, then skew and rotate
 * about the center).
 */
export function imageToWorld(it: ImageItem): (p: Pt) => Pt {
  const cx = it.x + it.w / 2, cy = it.y + it.h / 2;
  const r = ((it.rotation ?? 0) * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  return (p) => {
    let lx = p.x - cx, ly = p.y - cy;
    if (it.flipX) lx = -lx;
    if (it.flipY) ly = -ly;
    lx += (it.skew ?? 0) * ly;
    return { x: cx + lx * c - ly * s, y: cy + lx * s + ly * c };
  };
}

export function itemBox(it: Item): BBox {
  if (it.kind === "image") {
    if (!it.rotation && !it.skew) return { minX: it.x, minY: it.y, maxX: it.x + it.w, maxY: it.y + it.h };
    const b = emptyBox();
    imageCorners(it).forEach((q) => addPt(b, q));
    return b;
  }
  // asked for many times at every step of a drag; an outline is never changed in place, a changed one is a new list
  let b = boxes.get(it.paths);
  if (!b) {
    b = emptyBox();
    for (const p of it.paths) for (const q of p.pts) addPt(b, q);
    boxes.set(it.paths, b);
  }
  return { ...b };
}
const boxes = new WeakMap<Path[], BBox>();

export function unionBox(items: Item[]): BBox | null {
  if (!items.length) return null;
  const b = emptyBox();
  for (const it of items) {
    const ib = itemBox(it);
    addPt(b, { x: ib.minX, y: ib.minY });
    addPt(b, { x: ib.maxX, y: ib.maxY });
  }
  return b.minX <= b.maxX ? b : null;
}

/** Apply an affine map to an item (returns a new item).
 *  Arbitrary maps drop the editable shape parameters; translate/scale keep them. */
export function mapItem(it: Item, f: (p: Pt) => Pt): Item {
  if (it.kind === "image") {
    // Push the image's center and its two half-axes through f, then read the
    // new size, angle, slant and mirroring back off them. Exact for any affine map.
    const toW = imageToWorld(it);
    const C = toW({ x: it.x + it.w / 2, y: it.y + it.h / 2 });
    const X = toW({ x: it.x + it.w, y: it.y + it.h / 2 });
    const Y = toW({ x: it.x + it.w / 2, y: it.y + it.h });
    const C2 = f(C), X2 = f(X), Y2 = f(Y);
    const ax = { x: X2.x - C2.x, y: X2.y - C2.y }, ay = { x: Y2.x - C2.x, y: Y2.y - C2.y };
    const wide = Math.hypot(ax.x, ax.y) || 1;
    // the other half-axis, along the first and square to it
    const along = (ax.x * ay.x + ax.y * ay.y) / wide, square = (ax.x * ay.y - ax.y * ay.x) / wide;
    const w = 2 * wide, h = 2 * Math.abs(square);
    // world-space orientation of the image's +x axis (accounting for an existing flipX)
    const sx = it.flipX ? -1 : 1, sy = it.flipY ? -1 : 1;
    const angle = (Math.atan2(sx * ax.y, sx * ax.x) * 180) / Math.PI;
    // a mirror in f flips handedness: record it as a flip of the image's y axis
    const det0 = sx * sy;
    const det = ax.x * ay.y - ax.y * ay.x;
    const mirrored = Math.sign(det) !== Math.sign(det0) * 1;
    let rotation = Math.round(angle * 1e6) / 1e6;
    if (Math.abs(rotation) < 1e-9) rotation = 0;
    const lean = square ? along / square : 0;
    const { skew: _was, ...rest } = it;
    return {
      ...rest,
      ...(Math.abs(lean) > 1e-6 ? { skew: lean } : {}),
      // a mask moves, turns and scales with its picture
      ...(it.mask ? { mask: it.mask.map((p) => ({ ...p, pts: p.pts.map(f), ...(p.nodes ? { nodes: p.nodes.map((n) => mapNode(n, f)) } : {}) })) } : {}),
      x: C2.x - w / 2,
      y: C2.y - h / 2,
      w,
      h,
      rotation,
      flipX: !!it.flipX,
      flipY: mirrored ? !it.flipY : !!it.flipY,
    };
  }
  const { shape: _drop, ...rest } = it;
  if (rest.tabs) rest.tabs = rest.tabs.map(f);
  // text on a path carries its guide along, so it can be re-laid after a move / rotate
  if (rest.text?.onPath) {
    const g = rest.text.onPath.guide;
    const { shape } = rest.text.onPath;
    rest.text = { ...rest.text, onPath: { ...rest.text.onPath, ...(shape ? { shape: mapItem(shape, f) as VectorItem } : {}), guide: { ...g, pts: g.pts.map(f), ...(g.nodes ? { nodes: g.nodes.map((n) => mapNode(n, f)) } : {}) } } };
  }
  if (rest.made) rest.made = moveMade(rest.made, f);
  if (rest.geo && !rest.geo.curvy) return mapRuled(rest, f);
  const out = { ...rest, paths: it.paths.map((p) => ({ ...p, pts: p.pts.map(f), ...(p.nodes ? { nodes: p.nodes.map((n) => mapNode(n, f)) } : {}) })) };
  return out.geo ? mapRuled(out, f) : out;
}

export function translate(it: Item, dx: number, dy: number): Item {
  const out = mapItem(it, (p) => ({ x: p.x + dx, y: p.y + dy }));
  const b = it.kind === "vector" ? boxes.get(it.paths) : undefined;
  if (b && out.kind === "vector") boxes.set(out.paths, { minX: b.minX + dx, minY: b.minY + dy, maxX: b.maxX + dx, maxY: b.maxY + dy });
  if (it.kind === "vector" && it.shape && out.kind === "vector") out.shape = { ...it.shape, x: it.shape.x + dx, y: it.shape.y + dy };
  return withPathShape(out, it, (s) => translate(s, dx, dy));
}

/** A text on a path moved or resized: the shape kept with it too, so a circle stays a circle and not an outline. */
function withPathShape(out: Item, was: Item, f: (shape: VectorItem) => Item): Item {
  const shape = was.kind === "vector" ? was.text?.onPath?.shape : undefined;
  if (!shape || out.kind !== "vector" || !out.text?.onPath) return out;
  return { ...out, text: { ...out.text, onPath: { ...out.text.onPath, shape: f(shape) as VectorItem } } };
}

export function scaleAbout(it: Item, ox: number, oy: number, sx: number, sy: number): Item {
  if (it.kind === "vector" && it.shape && sx > 0 && sy > 0) {
    // regenerate so corner radii stay round instead of stretching
    const s = it.shape;
    const shape = { ...s, x: ox + (s.x - ox) * sx, y: oy + (s.y - oy) * sy, w: s.w * sx, h: s.h * sy };
    if (shape.type === "rect") shape.radius = Math.min(shape.radius, shape.w / 2, shape.h / 2);
    const f = (p: Pt) => ({ x: ox + (p.x - ox) * sx, y: oy + (p.y - oy) * sy });
    const to = { ...it, shape, paths: shapePaths(shape), ...(it.tabs ? { tabs: it.tabs.map(f) } : {}) };
    return it.geo ? mapRuled(to, f) : to;
  }
  const m = mapItem(it, (p) => ({ x: ox + (p.x - ox) * sx, y: oy + (p.y - oy) * sy }));
  // text keeps its size setting in step with its letters, so typing in it later doesn't shrink it back
  // (the height sets the size; what's left is a sideways stretch)
  if (m.kind === "vector" && m.text && !m.text.onPath && sx > 0 && sy > 0) {
    const t = m.text;
    return { ...m, text: limitToo(t, skewText({ ...t, size: t.size * sy, ...(t.letterSpacing ? { letterSpacing: t.letterSpacing * sy } : {}) }, [sx / sy, 0, 0, 1])) };
  }
  if (m.kind === "vector" && m.text?.onPath && sx > 0 && sy > 0) {
    const o = m.text.onPath;
    const text = { ...m.text, size: m.text.size * sy, onPath: { ...o, offset: o.offset * sx, spacing: o.spacing * sx, lift: o.lift * sy } };
    return withPathShape({ ...m, text }, it, (s) => scaleAbout(s, ox, oy, sx, sy));
  }
  return m;
}

const times = (p: Linear, q: Linear): Linear => [p[0] * q[0] + p[2] * q[1], p[1] * q[0] + p[3] * q[1], p[0] * q[2] + p[2] * q[3], p[1] * q[2] + p[3] * q[3]];
const turning = (deg: number): Linear => { const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r); return [c, s, -s, c]; };
const still = (m: Linear) => [1, 0, 0, 1].every((v, i) => Math.abs(m[i] - v) < 1e-6);
const inverse = ([a, b, c, d]: Linear): Linear => { const k = a * d - b * c; return [d / k, -b / k, -c / k, a / k]; };

/** A text's settings after its letters were skewed or stretched by `m` (they're turned last, so `m` goes in before that). */
function skewText({ skew, ...t }: TextSpec, m: Linear): TextSpec {
  const a = t.rotation ?? 0, now = times(turning(-a), times(m, times(turning(a), skew ?? [1, 0, 0, 1])));
  return still(now) ? t : { ...t, skew: now };
}

/** How much wider than its plain letters a text is, along its lines. */
export const textStretch = (t: TextSpec) => (t.skew ? Math.hypot(t.skew[0], t.skew[1]) : 1);
/** A text's largest width goes with its letters when they're resized. */
const limitToo = (was: TextSpec, now: TextSpec): TextSpec =>
  was.maxWidth ? { ...now, maxWidth: (was.maxWidth * now.size * textStretch(now)) / (was.size * textStretch(was)) } : now;

/** An object skewed about a point. */
export function skewAbout(it: Item, ox: number, oy: number, m: Linear): Item {
  if (still(m)) return it;
  const out = bend(it, ox, oy, m);
  if (out.kind === "image") return out;
  if (out.text && !out.text.onPath) return { ...out, text: limitToo(out.text, skewText(out.text, m)) };
  return withPathShape(out, it, (s) => skewAbout(s, ox, oy, m));
}
const bend = (it: Item, ox: number, oy: number, [a, b, c, d]: Linear) =>
  mapItem(it, (p) => ({ x: ox + a * (p.x - ox) + c * (p.y - oy), y: oy + b * (p.x - ox) + d * (p.y - oy) }));

/** Shapes whose corners can be rounded (everything but ellipses). */
export const radiusCapable = (t: ShapeType) => (libInfo(t) ? libInfo(t)!.roundable : t !== "ellipse");

/** The corners of one of a shape's outlines that have a radius of their own, by point. */
export function radiiOf(s: ShapeSpec, pi: number): Record<number, number> | undefined {
  const own = Object.entries(s.radii ?? {}).flatMap(([k, r]) => { const [p, i] = k.split(":").map(Number); return p === pi ? [[i, r]] : []; });
  return own.length ? Object.fromEntries(own) : undefined;
}

/** The corners of one of a shape's outlines in the other style (cove or round), by point. */
export function covesOf(s: ShapeSpec, pi: number): Record<number, boolean> | undefined {
  const own = Object.entries(s.coves ?? {}).flatMap(([k, c]) => { const [p, i] = k.split(":").map(Number); return p === pi ? [[i, c]] : []; });
  return own.length ? Object.fromEntries(own) : undefined;
}

export function shapePaths(s: ShapeSpec): Path[] {
  const cx = s.x + s.w / 2, cy = s.y + s.h / 2;
  const round = (p: Path, pi = 0): Path => roundPath(p, s.radius, radiiOf(s, pi), !!s.cove, covesOf(s, pi));
  switch (s.type) {
    case "rect": return [round(rectPath(s.x, s.y, s.w, s.h), 0)];
    case "ellipse": return [ellipsePath(cx, cy, s.w / 2, s.h / 2)];
    case "polygon": return [round(polygonPath(cx, cy, s.w / 2, s.h / 2, s.sides))];
    case "star": return [round(polygonPath(cx, cy, s.w / 2, s.h / 2, s.sides, true, s.inner))];
    case "path":
      return (s.base ?? []).map((p, pi) => round({ closed: p.closed, pts: p.pts.map((q) => ({ x: s.x + q.x * s.w, y: s.y + q.y * s.h })) }, pi));
    default:
      return libraryPaths(s.type, s.x, s.y, s.w, s.h, s.sides, s.inner, s.radius, radiiOf(s, 0), !!s.cove, covesOf(s, 0));
  }
}

export const shapePath = (s: ShapeSpec): Path => shapePaths(s)[0];

/** Build a "path" shape spec from plain paths so its corners can be rounded later. */
export function pathSpec(paths: Path[], radius = 0): ShapeSpec | null {
  const b = emptyBox();
  paths.forEach((p) => p.pts.forEach((q) => addPt(b, q)));
  const w = b.maxX - b.minX, h = b.maxY - b.minY;
  if (!(w > 1e-6) || !(h > 1e-6)) return null;
  const base = paths.map((p) => ({ closed: p.closed, pts: p.pts.map((q) => ({ x: (q.x - b.minX) / w, y: (q.y - b.minY) / h })) }));
  return { type: "path", x: b.minX, y: b.minY, w, h, radius, sides: 0, inner: 0, base };
}


export function rotateAbout(it: Item, ox: number, oy: number, deg: number): Item {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  const m = mapItem(it, (p) => ({ x: ox + (p.x - ox) * c - (p.y - oy) * s, y: oy + (p.x - ox) * s + (p.y - oy) * c }));
  // text remembers how far it's turned, so re-drawing it after typing keeps it turned
  if (m.kind === "vector" && m.text && !m.text.onPath) {
    let a = (((m.text.rotation ?? 0) + deg) % 360 + 540) % 360 - 180;
    if (Math.abs(a) < 1e-6) a = 0;
    const { rotation: _r, ...t } = m.text;
    return { ...m, text: a ? { ...t, rotation: a } : t };
  }
  return m;
}

/** Paths turned or skewed about a point. */
export function bendPaths(paths: Path[], ox: number, oy: number, m: Linear | null): Path[] {
  return m ? (bend({ kind: "vector", id: "", layerId: "", name: "", paths }, ox, oy, m) as VectorItem).paths : paths;
}

/** A text's outlines turned upright (and not skewed), the point that's done about (its middle), and what takes them back. */
export function uprightText(it: VectorItem): { paths: Path[]; cx: number; cy: number; m: Linear | null } {
  const b = itemBox(it);
  const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
  const t = it.text?.onPath ? undefined : it.text;
  const m = t?.rotation || t?.skew ? times(turning(t.rotation ?? 0), t.skew ?? [1, 0, 0, 1]) : null;
  return { paths: bendPaths(it.paths, cx, cy, m && inverse(m)), cx, cy, m };
}

export function distSeg(p: Pt, a: Pt, b: Pt) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * How far `p` is from an object (0 = on it or inside it), or null if further
 * than `tol`. Pictures count as solid. Vector shapes count only their lines,
 * unless `interior` is set (shapes drawn filled), when inside a closed shape is 0.
 */
export function hitDist(it: Item, p: Pt, tol: number, interior = false): number | null {
  const b = itemBox(it);
  if (p.x < b.minX - tol || p.x > b.maxX + tol || p.y < b.minY - tol || p.y > b.maxY + tol) return null;
  if (it.kind === "image") return hitItem(it, p, tol) ? 0 : null;
  let best = Infinity;
  let inside = false;
  for (const path of it.paths) {
    const n = path.pts.length;
    if (n === 1) best = Math.min(best, Math.hypot(p.x - path.pts[0].x, p.y - path.pts[0].y));
    for (let i = 0; i < n - 1; i++) best = Math.min(best, distSeg(p, path.pts[i], path.pts[i + 1]));
    if (path.closed && n > 2) {
      best = Math.min(best, distSeg(p, path.pts[n - 1], path.pts[0]));
      if (interior)
        for (let i = 0, j = n - 1; i < n; j = i++) {
          const a = path.pts[i];
          const c = path.pts[j];
          if (a.y > p.y !== c.y > p.y && p.x < ((c.x - a.x) * (p.y - a.y)) / (c.y - a.y) + a.x) inside = !inside;
        }
    }
  }
  if (inside) return 0;
  return best <= tol ? best : null;
}

export function hitItem(it: Item, p: Pt, tol: number): boolean {
  const b = itemBox(it);
  if (p.x < b.minX - tol || p.x > b.maxX + tol || p.y < b.minY - tol || p.y > b.maxY + tol) return false;
  if (it.kind === "image") {
    if (!it.rotation && !it.skew) return true;
    // inside it as it lies?
    const r = (-(it.rotation ?? 0) * Math.PI) / 180, dx = p.x - it.x - it.w / 2, dy = p.y - it.y - it.h / 2;
    const ly = dx * Math.sin(r) + dy * Math.cos(r), lx = dx * Math.cos(r) - dy * Math.sin(r) - (it.skew ?? 0) * ly;
    return Math.abs(lx) <= it.w / 2 + tol && Math.abs(ly) <= it.h / 2 + tol;
  }
  let inside = false;
  for (const path of it.paths) {
    const n = path.pts.length;
    for (let i = 0; i < n - 1; i++) if (distSeg(p, path.pts[i], path.pts[i + 1]) < tol) return true;
    if (path.closed && n > 2) {
      if (distSeg(p, path.pts[n - 1], path.pts[0]) < tol) return true;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const a = path.pts[i];
        const c = path.pts[j];
        if (a.y > p.y !== c.y > p.y && p.x < ((c.x - a.x) * (p.y - a.y)) / (c.y - a.y) + a.x) inside = !inside;
      }
    }
  }
  return inside;
}

/** Does segment a–b cross or lie in the box (Liang–Barsky clipping)? */
function segInBox(a: Pt, b: Pt, r: { minX: number; minY: number; maxX: number; maxY: number }): boolean {
  let t0 = 0, t1 = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  for (const [pp, q] of [[-dx, a.x - r.minX], [dx, r.maxX - a.x], [-dy, a.y - r.minY], [dy, r.maxY - a.y]]) {
    if (pp === 0) { if (q < 0) return false; continue; }
    const t = q / pp;
    if (pp < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
    else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return true;
}

/**
 * Does a selection box touch the object? Its lines crossing or inside the box count; so does the box lying inside
 * a picture, or inside a closed shape when `interior` is set (shapes drawn filled), as for a click.
 */
export function touchesBox(it: Item, r: { minX: number; minY: number; maxX: number; maxY: number }, interior = false): boolean {
  const b = itemBox(it);
  if (b.maxX < r.minX || b.minX > r.maxX || b.maxY < r.minY || b.minY > r.maxY) return false;
  const mid = { x: (r.minX + r.maxX) / 2, y: (r.minY + r.maxY) / 2 };
  if (it.kind === "image") {
    if (!it.rotation && !it.skew) return true;
    const c = imageCorners(it);
    return c.some((q, i) => segInBox(q, c[(i + 1) % 4], r)) || hitItem(it, mid, 0);
  }
  for (const path of it.paths) {
    const n = path.pts.length;
    if (n === 1 && segInBox(path.pts[0], path.pts[0], r)) return true;
    for (let i = 0; i < n - 1; i++) if (segInBox(path.pts[i], path.pts[i + 1], r)) return true;
    if (path.closed && n > 2 && segInBox(path.pts[n - 1], path.pts[0], r)) return true;
  }
  return interior && hitItem(it, mid, 0);
}

// ---- primitive shapes (mm) ----

const segsFor = (r: number) => Math.max(24, Math.min(720, Math.ceil((2 * Math.PI * r) / 0.4)));

export function rectPath(x: number, y: number, w: number, h: number, radius = 0): Path {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  const corners = [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
  if (r < 0.01) return { closed: true, pts: corners };
  return withNodes(filletNodes(corners, r), true);
}


export function ellipsePath(cx: number, cy: number, rx: number, ry: number): Path {
  return withNodes(ellipseNodes(cx, cy, rx, ry), true);
}


export function polygonPath(cx: number, cy: number, rx: number, ry: number, sides: number, star = false, inner = 0.45): Path {
  const n = star ? sides * 2 : sides;
  const pts: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = -Math.PI / 2 + (i / n) * Math.PI * 2;
    const k = star && i % 2 ? inner : 1;
    pts.push({ x: cx + rx * k * Math.cos(a), y: cy + ry * k * Math.sin(a) });
  }
  return { closed: true, pts };
}

/** Closest point on segment a-b to p. */
export function closestOnSeg(p: Pt, a: Pt, b: Pt): Pt {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return { x: a.x + t * dx, y: a.y + t * dy };
}

/** Ramer–Douglas–Peucker simplification (closed paths keep their first point). */
export function simplifyPts(pts: Pt[], tol: number, closed: boolean): Pt[] {
  if (pts.length < 3) return pts;
  const src = closed ? [...pts, pts[0]] : pts;
  const keep = new Uint8Array(src.length);
  keep[0] = keep[src.length - 1] = 1;
  const stack: [number, number][] = [[0, src.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let best = 0, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = distSeg(src[i], src[a], src[b]);
      if (d > best) { best = d; idx = i; }
    }
    if (best > tol && idx > 0) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  const out = src.filter((_, i) => keep[i]);
  if (closed) out.pop();
  return closed && out.length < 3 ? pts : out;
}

/** Even-odd point-in-polygon. */
export function pointInPolygon(p: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

const polyArea = (pts: Pt[]) => Math.abs(pts.reduce((s, q, i) => { const r = pts[(i + 1) % pts.length]; return s + q.x * r.y - r.x * q.y; }, 0)) / 2;

/**
 * Split paths into pieces for Break Apart: each outline that isn't inside
 * another (or sits inside a hole — an island) starts a piece; holes go with
 * the smallest outline around them. Open paths are pieces of their own.
 */
export function breakApartGroups(paths: Path[]): Path[][] {
  const closed = paths.map((p, i) => ({ p, i })).filter(({ p }) => p.closed && p.pts.length >= 3);
  const area = new Map(closed.map(({ p, i }) => [i, polyArea(p.pts)]));
  // which closed paths contain path i (tested at one of its points)
  const containers = (i: number) =>
    closed.filter(({ p, i: j }) => j !== i && area.get(j)! > area.get(i)! && pointInPolygon(paths[i].pts[0], p.pts)).map(({ i: j }) => j);
  const depth = new Map<number, number>();
  const parent = new Map<number, number>();
  for (const { i } of closed) {
    const cs = containers(i);
    depth.set(i, cs.length);
    if (cs.length) parent.set(i, cs.reduce((a, b) => (area.get(a)! < area.get(b)! ? a : b)));
  }
  const groups = new Map<number, Path[]>();
  for (const { p, i } of closed) {
    // even depth = an outline (or an island in a hole); odd = a hole of its parent
    if (depth.get(i)! % 2 === 0) groups.set(i, [p, ...(groups.get(i) ?? [])]);
    else {
      const par = parent.get(i)!;
      groups.set(par, [...(groups.get(par) ?? []), p]);
    }
  }
  const out = [...groups.values()];
  for (const p of paths) if (!p.closed || p.pts.length < 3) out.push([p]);
  return out;
}
