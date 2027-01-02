// Camera alignment from burned squares (the user, 2026-12-08): nine small filled squares of known size on a sheet of letter paper
// laid landscape near the middle of the bed (black scratch paper works best: thin, and the burn shows light on black).
// PiLight finds the squares in a photo by itself, either way round (light marks on dark, dark on light), and fits
// the camera to them: a USB camera or a phone photo gets its full mapping (lens and homography, camera.ts); a laser
// whose own camera straightens its photo (fieldCam) gets an offset, a scale and a turn that later photos keep.
// A small square beside the top-left one tells which way round the sheet is in the picture.
import { t as tr } from "./i18n";
import type { Layer, Machine, Pt } from "./types";
import { applyH, autoLens, calibrate, distort, fishLens, type Mat3 } from "./camera";

/** US letter, landscape (mm). */
export const SHEET = { w: 279.4, h: 215.9 };

export interface SquareLayout {
  /** the squares' centres on the bed (mm), row by row from the back left: 0 1 2 / 3 4 5 / 6 7 8 */
  centres: Pt[];
  /** each square's side (mm) */
  size: number;
  /** from one square's centre to the next (mm) */
  spacingX: number;
  spacingY: number;
  /** the small square beside the top-left one: which way round the sheet is */
  marker: Pt;
  markerSize: number;
  /** where the sheet goes (bed mm, top-left corner and size): its middle on the bed's middle */
  sheet: { x: number; y: number; w: number; h: number };
  /** the squares are too far apart for one sheet: a piece of scrap under each (its side, mm) */
  piece?: number;
}

/** How far apart Align camera's squares go: on a letter sheet, or over half or nearly all of the work area. A lens bends the
 *  picture more the further from its middle, so squares in the middle of a large bed say little about its edges (issue 209). */
export type SquareArea = "sheet" | "half" | "whole" | Spread;
/** From the first to the last square's centre, across and front to back (mm): for a camera that doesn't see the whole bed,
 *  so none of the squares is cut off by the picture's edge (issue 232). */
export interface Spread { w: number; h: number }
const REACH = { half: 0.5, whole: 0.9 };
/** Whether a letter sheet covers too little of this bed to line a camera up over all of it */
export const bigBed = (m: Pick<Machine, "bedW" | "bedH">) => m.bedW > 1.6 * SHEET.w || m.bedH > 1.6 * SHEET.h;

/** The least and the most the squares can be spread over this bed. */
export const spreadRange = (bedW: number, bedH: number): { min: Spread; max: Spread } => {
  const L = squareLayout(bedW, bedH, "whole"), max = { w: 2 * L.spacingX, h: 2 * L.spacingY };
  const least = (v: number) => Math.min(v, Math.max(40, Math.ceil((v * 0.4) / 10) * 10));
  return { min: { w: least(max.w), h: least(max.h) }, max };
};

/** The squares for this bed: a 3 × 3 grid within a letter sheet in its middle, or within 80 % of a smaller work area
 *  (a galvo's field). */
export function squareLayout(bedW: number, bedH: number, area: SquareArea = "sheet"): SquareLayout {
  const cx = bedW / 2, cy = bedH / 2, own = typeof area === "object" ? area : null;
  const reach = area === "sheet" ? null : own ? REACH.whole : REACH[area as "half" | "whole"];
  const uw = own ? Math.min(own.w, bedW * REACH.whole) : reach ? bedW * reach : Math.min(SHEET.w - 60, bedW * 0.8), uh = own ? Math.min(own.h, bedH * REACH.whole) : reach ? bedH * reach : Math.min(SHEET.h - 60, bedH * 0.8);
  const spacingX = Math.max(5, Math.floor(uw / 2 / 5) * 5), spacingY = Math.max(5, Math.floor(uh / 2 / 5) * 5);
  // 8 mm at most (the user, 2026-12-08: 20 mm filled squares took ~8 minutes on a diode; only their middles are used),
  // still 12 px across on the P3's 3 px/mm photo after the finder halves it
  // (larger on a large bed, which the camera sees from further away)
  const size = Math.max(4, Math.min(reach ? Math.max(8, Math.min(20, Math.round(Math.max(bedW, bedH) / 80))) : 8, Math.round(Math.min(spacingX, spacingY) * 0.3)));
  const centres: Pt[] = [];
  for (let r = -1; r <= 1; r++) for (let c = -1; c <= 1; c++) centres.push({ x: cx + c * spacingX, y: cy + r * spacingY });
  // well under 0.6 of a square's size (it burns bigger than drawn), or the finder takes it for a neighbour and the
  // square for honeycomb (`alone`)
  const markerSize = Math.max(2, Math.round(size * 0.375 * 10) / 10);
  return {
    centres, size, spacingX, spacingY,
    // at least 3 mm of bare paper between it and the square, so a blurry photo doesn't join them
    marker: { x: centres[0].x + size / 2 + Math.max(3, size * 0.45) + markerSize / 2, y: centres[0].y },
    markerSize,
    ...(reach
      ? { sheet: { x: cx - spacingX - size * 4, y: cy - spacingY - size * 4, w: 2 * spacingX + size * 8, h: 2 * spacingY + size * 8 }, piece: size * 8 }
      : { sheet: { x: cx - SHEET.w / 2, y: cy - SHEET.h / 2, w: SHEET.w, h: SHEET.h } }),
  };
}

/** The squares' outlines (closed paths, bed mm), burned filled (an outline a fraction of a pixel wide in the photo
 *  breaks up): the nine, then the marker. */
export function squarePaths(L: SquareLayout): Pt[][] {
  return [...L.centres.map((c) => squareAt(c, L.size)), squareAt(L.marker, L.markerSize)];
}

const squareAt = (c: Pt, s: number): Pt[] => [
  { x: c.x - s / 2, y: c.y - s / 2 }, { x: c.x + s / 2, y: c.y - s / 2 }, { x: c.x + s / 2, y: c.y + s / 2 }, { x: c.x - s / 2, y: c.y + s / 2 },
];

/** A first burn for the squares on black scratch paper: filled, one shape at a time, 150 DPI (0.17 mm lines: the P3
 *  read them fine and the grid took ~2 min instead of 4 at 0.1 mm, the user, 2026-12-08), 15 % at 450 mm/s,
 *  one pass, on every laser (the user, 2026-12-08: the P3's settings are a fair start anywhere; at worst the power
 *  needs a nudge). No air assist: marks on paper don't need it. Galvo sources keep a pulse frequency. The layer can be changed before burning. */
export function squareBurn(m: Pick<Machine, "kind" | "motion">): Partial<Layer> {
  const burn: Partial<Layer> = { mode: "fill", fillIndividually: true, interval: 25.4 / 150, speed: 450, powerMax: 15, powerMin: 15, airAssist: false };
  switch (m.kind) {
    case "fiber":
    case "mopa": return { ...burn, frequencyKhz: 30 };
    case "uv": return { ...burn, frequencyKhz: 40 };
    default: return burn;
  }
}

// ---------------------------------------------------------------- finding the squares

/** An RGBA picture (ImageData or the like). */
export interface Img { width: number; height: number; data: Uint8ClampedArray | Uint8Array }

interface Comp {
  n: number;
  cx: number;
  cy: number;
  /** the larger side of its box (px) */
  size: number;
  /** pixels ÷ box area */
  fill: number;
  aspect: number;
}

export interface FoundSquares {
  /** where each square's centre is in the picture (px), in layout order */
  centres: Pt[];
  /** the burn shows light on dark (scratch paper) */
  light: boolean;
}

/** The picture in grey, made smaller (whole pixels per cell) so a big phone photo stays quick. */
function grey(img: Img, f: number) {
  const w = Math.floor(img.width / f), h = Math.floor(img.height / f);
  const g = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let dy = 0; dy < f; dy++)
        for (let dx = 0; dx < f; dx++) {
          const i = ((y * f + dy) * img.width + x * f + dx) * 4;
          s += 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2];
        }
      g[y * w + x] = s / (f * f);
    }
  return { g, w, h };
}

/** Each pixel averaged with the eight around it: a camera's grain would otherwise break up a faint square. */
function soften(g: Float32Array, w: number, h: number): Float32Array {
  const pass = (src: Float32Array, step: number, along: (i: number) => number, n: number) => {
    const out = new Float32Array(src.length);
    for (let i = 0; i < src.length; i++) {
      const k = along(i), a = k > 0 ? src[i - step] : src[i], b = k < n - 1 ? src[i + step] : src[i];
      out[i] = (a + src[i] + b) / 3;
    }
    return out;
  };
  return pass(pass(g, 1, (i) => i % w, w), w, (i) => Math.floor(i / w), h);
}

/** Marks that stand out from the brightness around them (uneven light, paper shading), as connected patches. */
export function patches(g: Float32Array, w: number, h: number, light: boolean, radius: number): Comp[] {
  const diff = standOut(g, w, h, radius, light);
  // how much the picture varies by itself: marks must stand well above it
  return patchesAbove(diff, w, h, Math.min(80, Math.max(25, 4 * typical(diff))));
}

/** How far a picture's pixels usually are from the brightness around them. */
function typical(diff: Float32Array): number {
  const sample: number[] = [];
  for (let i = 0; i < diff.length; i += 13) sample.push(Math.abs(diff[i]));
  sample.sort((a, b) => a - b);
  return sample[Math.floor(sample.length / 2)];
}

/** How much brighter (`light`) or darker each pixel is than the box around it. */
function standOut(g: Float32Array, w: number, h: number, radius: number, light: boolean): Float32Array {
  const I = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += g[y * w + x];
      I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row;
    }
  }
  const diff = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius), y1 = Math.min(h, y + radius + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius), x1 = Math.min(w, x + radius + 1);
      const sum = I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0];
      diff[y * w + x] = (g[y * w + x] - sum / ((x1 - x0) * (y1 - y0))) * (light ? 1 : -1);
    }
  }
  return diff;
}

/** The connected patches that stand out by more than `t` (0-255). */
function patchesAbove(diff: Float32Array, w: number, h: number, t: number): Comp[] {
  // a patch starts where a mark stands out clearly (2) and takes in fainter pixels joined to it (1): a ring burned a
  // little faint in one corner stays whole (the user's P3, 2026-12-08: one square's frame was cut in half)
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < diff.length; i++) mask[i] = diff[i] > t ? 2 : diff[i] > t / 2 ? 1 : 0;
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const out: Comp[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] !== 2 || seen[start]) continue;
    let top = 0, n = 0, sx = 0, sy = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
    stack[top++] = start;
    seen[start] = 1;
    while (top) {
      const i = stack[--top];
      const x = i % w, y = (i - x) / w;
      n++; sx += x; sy += y;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
      for (const j of nb) if (j >= 0 && mask[j] && !seen[j]) { seen[j] = 1; stack[top++] = j; }
    }
    if (n < 6) continue;
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    const cx = sx / n, cy = sy / n;
    out.push({ n, cx, cy, size: Math.max(bw, bh), fill: n / (bw * bh), aspect: Math.max(bw, bh) / Math.min(bw, bh) });
  }
  return out;
}

const nearest = (cs: Comp[], p: Pt, tol: number, ok: (c: Comp) => boolean): Comp | undefined => {
  let best: Comp | undefined, bd = tol;
  for (const c of cs) {
    if (!ok(c)) continue;
    const d = Math.hypot(c.cx - p.x, c.cy - p.y);
    if (d < bd) { bd = d; best = c; }
  }
  return best;
};

/** The nine squares among the patches: around each square-looking patch as the middle one, the others where the
 *  grid puts them (any quarter turn; then an affine fit for a camera at an angle), and the marker that says which
 *  corner is the back left. With `prior` (bed mm → picture px, the laser's own straightened photo) each square is
 *  looked for where it should be. */
function grid(cs: Comp[], L: SquareLayout, prior?: (p: Pt) => Pt): Pt[] | null {
  // a filled square or a square's frame, any turn (a square at 45° fills half its box), alone: honeycomb cells have
  // neighbours of the same size close by (the marker burns bigger than drawn: 6 px beside a 13 px square on the P3)
  const squareish = (c: Comp) => c.fill > 0.42 && c.aspect < 1.7 && c.size >= 8 && alone(c);
  const alone = (c: Comp) => !cs.some((o) => o !== c && o.size > 0.6 * c.size && o.size < 2.5 * c.size && Math.hypot(o.cx - c.cx, o.cy - c.cy) < 1.6 * c.size);
  const mid = L.centres[4];
  if (prior) {
    const k = Math.hypot(...((): [number, number] => { const a = prior(mid), b = prior({ x: mid.x + 1, y: mid.y }); return [b.x - a.x, b.y - a.y]; })());
    const tol = 0.35 * Math.min(L.spacingX, L.spacingY) * k;
    const ok = (c: Comp) => squareish(c) && c.size > 0.6 * L.size * k && c.size < 1.6 * L.size * k;
    const got = L.centres.map((p) => nearest(cs, prior(p), tol, ok));
    return got.every(Boolean) ? got.map((c) => ({ x: c!.cx, y: c!.cy })) : null;
  }
  let best: { pts: Pt[]; err: number } | null = null;
  const sq = cs.filter(squareish);
  for (const c of sq) {
    const k = c.size / L.size; // px per mm, from its own size
    const ok = (o: Comp) => squareish(o) && o.size > 0.7 * c.size && o.size < 1.4 * c.size;
    for (let q = 0; q < 4; q++) {
      const [co, si] = [[1, 0], [0, 1], [-1, 0], [0, -1]][q];
      const at = (p: Pt): Pt => {
        const dx = (p.x - mid.x) * k, dy = (p.y - mid.y) * k;
        return { x: c.cx + co * dx - si * dy, y: c.cy + si * dx + co * dy };
      };
      const tol = 0.4 * Math.min(L.spacingX, L.spacingY) * k;
      const first = L.centres.map((p) => nearest(sq, at(p), tol, ok));
      const idx = first.map((f, i) => (f ? i : -1)).filter((i) => i >= 0);
      if (idx.length < 5) continue;
      // a camera at an angle: fit the grid to what was found, then look again close by
      const A = fitAffine(idx.map((i) => L.centres[i]), idx.map((i) => ({ x: first[i]!.cx, y: first[i]!.cy })));
      if (!A) continue;
      const tight = 0.25 * Math.min(L.spacingX, L.spacingY) * k;
      // a wide lens shrinks the ones near the picture's edge
      const okay = (o: Comp) => squareish(o) && o.size > (L.piece ? 0.5 : 0.7) * c.size && o.size < 1.4 * c.size;
      const got = L.centres.map((p) => nearest(sq, applyH(A, p), tight, okay));
      if (!got.every(Boolean)) continue;
      const pts = got.map((g) => ({ x: g!.cx, y: g!.cy }));
      const A2 = fitAffine(L.centres, pts)!;
      // the marker beside the back-left square says this is the right way round
      // (from that square: over a wide area the lens bends the picture away from the affine fit)
      const m0 = applyH(A2, L.centres[0]), m1 = applyH(A2, L.marker);
      const mk = nearest(cs, { x: pts[0].x + m1.x - m0.x, y: pts[0].y + m1.y - m0.y }, 0.5 * L.size * k, (o) => !got.includes(o) && o.size > 0.3 * L.markerSize * k && o.size < 2.5 * L.markerSize * k);
      if (!mk) continue;
      const err = pts.reduce((s, p, i) => s + Math.hypot(applyH(A2, L.centres[i]).x - p.x, applyH(A2, L.centres[i]).y - p.y), 0);
      if (!best || err < best.err) best = { pts, err };
    }
  }
  return best?.pts ?? null;
}

/** The nine squares and the marker in a faint look, among patches that may be grain, or older squares on a sheet that was
 *  used before. Any two that could be the middle one and its neighbor give the whole grid's place, size and turn; the
 *  others are looked for close to where that puts them. `clearer`: the patches of the looks before this one, the clearest
 *  first: a square's middle is truest there, before the grain or an older square ran into it. `fits` says whether nine
 *  points can be the squares as a camera sees them, rather than some of one engraving and some of another. */
function faintGrid(cs: Comp[], L: SquareLayout, clearer: Comp[], fits: (pts: Pt[]) => boolean): Pt[] | null {
  const shaped = (c: Comp) => c.fill > 0.42 && c.aspect < 1.7 && c.size >= 8;
  // every patch once, as the clearest look saw it
  const sq: Comp[] = [];
  for (const c of [...clearer, ...cs]) if (shaped(c) && !sq.some((o) => Math.hypot(o.cx - c.cx, o.cy - c.cy) < 0.35 * c.size)) sq.push(c);
  if (sq.length < 9 || sq.length > 250) return null;
  const all = [...clearer, ...cs];
  const mid = L.centres[4], reach = 0.2 * Math.min(L.spacingX, L.spacingY);
  let best: { pts: Pt[]; err: number } | null = null;
  for (const c of sq) for (const o of sq) {
    if (o === c) continue;
    // o is the square to the right of the middle one (on the sheet: the picture may be turned)
    const ux = (o.cx - c.cx) / L.spacingX, uy = (o.cy - c.cy) / L.spacingX, k = Math.hypot(ux, uy);
    const like = (q: Comp) => q.size > 0.75 * L.size * k && q.size < 1.8 * L.size * k;
    if (!like(c) || !like(o)) continue;
    let at: Mat3 = [ux, -uy, c.cx - ux * mid.x + uy * mid.y, uy, ux, c.cy - uy * mid.x - ux * mid.y, 0, 0, 1];
    let got: (Comp | undefined)[] = [];
    for (let again = 0; again < 3; again++) {
      got = L.centres.map((p) => nearest(sq, applyH(at, p), reach * k, like));
      const have = got.map((g, i) => (g ? i : -1)).filter((i) => i >= 0);
      const A = have.length < 5 ? null : fitAffine(have.map((i) => L.centres[i]), have.map((i) => ({ x: got[i]!.cx, y: got[i]!.cy })));
      if (!A) { got = []; break; }
      at = A;
    }
    if (got.length < 9 || !got.every(Boolean)) continue;
    const pts = got.map((g) => ({ x: g!.cx, y: g!.cy }));
    const m0 = applyH(at, L.centres[0]), m1 = applyH(at, L.marker), m = { x: pts[0].x + m1.x - m0.x, y: pts[0].y + m1.y - m0.y };
    const mk = nearest(all, m, 0.4 * L.size * k, (q) => q.size > 0.5 * L.markerSize * k && q.size < 2.5 * L.markerSize * k);
    if (!mk) continue;
    // a speck by another corner is rarely right where the marker would be
    const err = pts.reduce((s, p, i) => { const q = applyH(at, L.centres[i]); return s + Math.hypot(q.x - p.x, q.y - p.y); }, 0) + Math.hypot(mk.cx - m.x, mk.cy - m.y);
    if ((!best || err < best.err) && fits(pts)) best = { pts, err };
  }
  return best?.pts ?? null;
}

/** The nine squares and the marker under a fish-eye lens (PiLight#304, a lid camera that sees the whole inside of the
 *  laser): the outer ones are seen from the side, half as wide and bent well off the grid. Around each patch near the
 *  image's middle, lenses from strong to mild say where the others would be; the ones found there then fit the lens. */
function fishGrid(cs: Comp[], L: SquareLayout, w: number, h: number, fits: (pts: Pt[]) => boolean): Pt[] | null {
  const R = Math.hypot(w, h) / 2, mid = L.centres[4], gap = Math.min(L.spacingX, L.spacingY);
  const shaped = (c: Comp) => c.fill > 0.4 && c.aspect < 2.8 && c.size >= 5;
  const sq = cs.filter(shaped);
  if (sq.length > 4000) return null;
  // by place, so a look around a point needn't go through them all
  const cell = Math.max(8, R / 40), across = Math.ceil(w / cell) + 1, cells = new Map<number, Comp[]>();
  for (const c of sq) { const i = Math.floor(c.cy / cell) * across + Math.floor(c.cx / cell); const l = cells.get(i); if (l) l.push(c); else cells.set(i, [c]); }
  const by = (p: Pt, tol: number, ok: (c: Comp) => boolean): Comp | undefined => {
    let found: Comp | undefined, bd = tol;
    for (let y = Math.floor((p.y - tol) / cell); y <= (p.y + tol) / cell; y++) for (let x = Math.max(0, Math.floor((p.x - tol) / cell)); x <= Math.min(across - 1, (p.x + tol) / cell); x++)
      for (const c of cells.get(y * across + x) ?? []) { const d = Math.hypot(c.cx - p.x, c.cy - p.y); if (d < bd && ok(c)) { bd = d; found = c; } }
    return found;
  };
  let best: { pts: Pt[]; err: number } | null = null;
  for (const c of sq) {
    if (c.size < 8 || c.aspect > 1.4 || c.fill < 0.6 || Math.hypot(c.cx - w / 2, c.cy - h / 2) > 0.3 * R) continue;
    for (const s of [0.95, 0.85, 1.05, 0.75]) for (const fish of [0.55, 0.47, 0.65, 0.8]) {
      const k = (c.size / L.size) * s;
      if (k * Math.max(L.spacingX, L.spacingY) > 4 * R) continue;
      for (const [co, si] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
        const flat = (p: Pt): Pt => {
          const dx = (p.x - mid.x) * k, dy = (p.y - mid.y) * k;
          return { x: w / 2 + co * dx - si * dy, y: h / 2 + si * dx + co * dy };
        };
        const at = (p: Pt): Pt => { const q = distort(flat(p), 0, w, h, 0, 0, { fish }); return { x: q.x + c.cx - w / 2, y: q.y + c.cy - h / 2 }; };
        const ok = (o: Comp) => o.size > 0.35 * c.size && o.size < 1.3 * c.size;
        let missing = 0;
        let got = L.centres.map((p, i) => {
          if (i === 4 || missing > 3) return i === 4 ? c : undefined;
          const g = by(at(p), 0.15 * gap * k, ok);
          if (!g) missing++;
          return g;
        });
        if (missing > 3) continue;
        let see = at;
        // the ones found give the lens, and that the others' places
        for (let again = 0; again < 3; again++) {
          const have = got.map((g, i) => (g ? i : -1)).filter((i) => i >= 0);
          if (have.length < 6) { got = []; break; }
          const pts = have.map((i) => ({ x: got[i]!.cx, y: got[i]!.cy })), bed = have.map((i) => L.centres[i]);
          const lens = fishLens(pts, bed, w, h, true);
          if (!lens || lens.rmsMm > 0.15 * gap) { got = []; break; }
          const { hInv } = calibrate(pts, bed, 0, w, h, 0, lens);
          see = (p) => distort(applyH(hInv, p), 0, w, h, 0, 0, lens);
          got = L.centres.map((p) => by(see(p), 0.1 * gap * k, ok));
        }
        if (got.length < 9 || !got.every(Boolean) || new Set(got).size < 9) continue;
        const pts = got.map((g) => ({ x: g!.cx, y: g!.cy }));
        const m0 = see(L.centres[0]), m1 = see(L.marker), m = { x: pts[0].x + m1.x - m0.x, y: pts[0].y + m1.y - m0.y };
        const mk = nearest(cs, m, 0.3 * L.size * k, (o) => !got.includes(o) && o.size < 0.8 * got[0]!.size);
        if (!mk || !fits(pts)) continue;
        const err = Math.hypot(mk.cx - m.x, mk.cy - m.y);
        if (!best || err < best.err) best = { pts, err };
      }
    }
  }
  return best?.pts ?? null;
}

/** A faint square's middle, from the picture around where it was found: a patch can miss a side that's in the grain. A
 *  square is slid over it to where it differs most from a frame around it (light that falls off to one side is the same on
 *  both). `size`: about how large it is (px); `light`: lighter than what's around it; `half`: half its side (px), once the
 *  nine have shown it. */
function middleOf(g: Float32Array, w: number, h: number, p: Pt, size: number, light: boolean, half?: number): Pt & { half?: number } {
  const reach = Math.ceil(0.4 * size), R = Math.ceil(size) + reach + 2, x0 = Math.round(p.x) - R, y0 = Math.round(p.y) - R, n = 2 * R + 1;
  if (x0 < 0 || y0 < 0 || x0 + n > w || y0 + n > h) return p;
  const I = new Float64Array((n + 1) * (n + 1));
  for (let y = 0; y < n; y++) for (let x = 0, row = 0; x < n; x++) {
    row += g[(y0 + y) * w + x0 + x];
    I[(y + 1) * (n + 1) + x + 1] = I[y * (n + 1) + x + 1] + row;
  }
  // the sum over the box `r` px each way around (x, y)
  const box = (x: number, y: number, r: number) => I[(y + r + 1) * (n + 1) + x + r + 1] - I[(y - r) * (n + 1) + x + r + 1] - I[(y + r + 1) * (n + 1) + x - r] + I[(y - r) * (n + 1) + x - r];
  let best = { v: 0, x: R, y: R, r: 0 };
  const score = (x: number, y: number, r: number) => {
    const o = r + Math.max(2, Math.round(size / 5)), a = (2 * r + 1) ** 2, b = (2 * o + 1) ** 2, inner = box(x, y, r);
    return (inner / a - (box(x, y, o) - inner) / (b - a)) * (light ? 1 : -1) * (2 * r + 1);
  };
  for (let r = half ?? Math.max(2, Math.round(0.35 * size)); r <= (half ?? Math.round(0.7 * size)); r++)
    for (let y = R - reach; y <= R + reach; y++) for (let x = R - reach; x <= R + reach; x++) {
      const v = score(x, y, r);
      if (v > best.v) best = { v, x, y, r };
    }
  if (!best.r) return p;
  // between pixels: the top of the curve through the best and the ones beside it
  const top = (a: number, b: number) => { const d = a - 2 * best.v + b; return d < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - b)) / d)) : 0; };
  return {
    half: best.r,
    x: x0 + best.x + top(score(best.x - 1, best.y, best.r), score(best.x + 1, best.y, best.r)),
    y: y0 + best.y + top(score(best.x, best.y - 1, best.r), score(best.x, best.y + 1, best.r)),
  };
}

/** Find the nine burned squares in a photo, light on dark or dark on light. */
export function findSquares(img: Img, L: SquareLayout, prior?: (bed: Pt) => Pt): FoundSquares | { error: string; cut?: boolean } {
  const f = Math.max(1, Math.ceil(Math.max(img.width, img.height) / 2000));
  const { g, w, h } = grey(img, f);
  // the brightness around a mark, over a box well larger than a square (a square that fills the box hides itself)
  const radius = Math.max(8, Math.round(Math.min(w, h) / 8));
  // on small pieces of scrap that box is mostly bed: look close by as well
  const radii = L.piece ? [radius, Math.max(8, Math.round(radius / 2.5))] : [radius];
  const small = prior ? (p: Pt) => { const q = prior(p); return { x: (q.x + 0.5) / f - 0.5, y: (q.y + 0.5) / f - 0.5 }; } : undefined;
  let counted = 0;
  // a faint set has to fit a camera over the bed, or it's made of squares from two engravings (a sheet used before)
  const tried = new Map<string, boolean>();
  const together = (pts: Pt[]): boolean => {
    const key = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
    let ok = tried.get(key);
    if (ok === undefined) {
      try {
        const lens = autoLens(pts, L.centres, w, h);
        ok = calibrate(pts, L.centres, lens.k1, w, h, lens.k2, lens).maxMm < 0.3 * L.size;
      } catch {
        ok = false;
      }
      tried.set(key, ok);
    }
    return ok;
  };
  const soft = soften(g, w, h);
  const look = (cs: Comp[], light: boolean, before?: Comp[]): FoundSquares | { error: string; cut: true } | null => {
    counted = Math.max(counted, cs.filter((c) => c.fill > 0.42 && c.aspect < 1.7 && c.size >= 8).length);
    let pts = before && !small ? faintGrid(cs, L, before, together) : grid(cs, L, small);
    if (pts) {
      const size = (Math.hypot(pts[5].x - pts[3].x, pts[5].y - pts[3].y) / (2 * L.spacingX)) * L.size;
      // the nine are the same size: what most of them show holds for one the grain blurs
      const halves = pts.map((p) => middleOf(soft, w, h, p, size, light).half).filter((r) => r !== undefined).sort((a, b) => a - b);
      const half = halves[halves.length >> 1];
      pts = pts.map((p) => { const q = middleOf(soft, w, h, p, size, light, half); return { x: q.x, y: q.y }; });
      if (before && !together(pts)) pts = null;
    }
    // cut off by the picture's edge: the middle of what's left isn't the square's middle
    if (pts?.some((p, i) => {
      const side = i % 3 ? i - 1 : i + 1, px = (Math.hypot(pts[side].x - p.x, pts[side].y - p.y) / L.spacingX) * L.size;
      return Math.min(p.x + 0.5, p.y + 0.5, w - 0.5 - p.x, h - 0.5 - p.y) < 0.52 * px;
    })) return { cut: true, error: tr("A square is cut off by the image's edge, so its centre can't be seen. The camera has to see all nine: bring them closer together or try another image size, then engrave them again.") };
    // back to the full picture's pixels
    return pts && { light, centres: pts.map((p) => ({ x: (p.x + 0.5) * f - 0.5, y: (p.y + 0.5) * f - 0.5 })) };
  };
  for (const r of radii) for (const light of [true, false]) {
    const found = look(patches(g, w, h, light, r), light);
    if (found) return found;
  }
  // Faint squares (issue 232: on light plywood and black paper they were 13 to 50 grey levels from what's beside them,
  // and the marks above need 25 all round): look again for less and less, close by, in a softened picture. The darkest
  // set comes first, so older squares on the same sheet don't get in the way. Nine in their places and the small one
  // beside the right corner is what tells them from the grain.
  const near = [radius / 2.5, radius / 5, radius].map((v) => Math.max(8, Math.round(v))).map((r) => { // (the least: beside a sheet's edge)
    const dark = standOut(soft, w, h, r, false);
    return { dark, light: dark.map((v) => -v), seen: { dark: [] as Comp[], light: [] as Comp[] }, least: Math.max(4, 1.5 * typical(dark)) };
  });
  for (const t of [30, 22, 16, 12, 9, 7, 5]) for (const n of near) for (const light of [false, true]) {
    if (t < n.least) continue;
    const cs = patchesAbove(light ? n.light : n.dark, w, h, t);
    if (cs.length > 4000) continue; // the picture's own grain
    const seen = n.seen[light ? "light" : "dark"];
    const found = look(cs, light, seen);
    if (found) return found;
    seen.push(...cs);
  }
  // a fish-eye camera over the whole bed, each square on a sheet of its own
  if (L.piece && !small) for (const n of [near[1], near[0]]) for (const t of [22, 12, 7]) for (const light of [false, true]) {
    // (not held back by the honeycomb around the sheets, as above: nine in their places under one lens aren't chance)
    const pts = fishGrid(patchesAbove(light ? n.light : n.dark, w, h, t), L, w, h, together);
    if (pts) return { light, centres: pts.map((p) => ({ x: (p.x + 0.5) * f - 0.5, y: (p.y + 0.5) * f - 0.5 })) };
  }
  return {
    error: counted
      ? tr("PiLight couldn't find all nine burned squares and the small one beside the top-left square. Make sure the whole sheet is in the image, evenly lit, then take it again. If the squares are faint, burn them again with a little more power.")
      : tr("PiLight couldn't see any burned squares in the image. Check that the squares burned, then take it again."),
  };
}

// ---------------------------------------------------------------- fits

/** Least-squares affine map src → dst (≥ 3 pairs), as a 3 × 3 matrix; null if the points are in a line. */
export function fitAffine(src: Pt[], dst: Pt[]): Mat3 | null {
  if (src.length < 3) return null;
  // normal equations for [a b c] (x) and [d e f] (y), sharing the 3 × 3 matrix of sums
  let sxx = 0, sxy = 0, sx = 0, syy = 0, sy = 0, n = 0;
  const bx = [0, 0, 0], by = [0, 0, 0];
  src.forEach((p, i) => {
    const q = dst[i];
    sxx += p.x * p.x; sxy += p.x * p.y; sx += p.x; syy += p.y * p.y; sy += p.y; n++;
    bx[0] += p.x * q.x; bx[1] += p.y * q.x; bx[2] += q.x;
    by[0] += p.x * q.y; by[1] += p.y * q.y; by[2] += q.y;
  });
  const M = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]];
  const det = (m: number[][]) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const D = det(M);
  if (Math.abs(D) < 1e-9) return null;
  const solve3 = (b: number[]) => [0, 1, 2].map((k) => det(M.map((row, r) => row.map((v, c) => (c === k ? b[r] : v)))) / D);
  const [a, b2, c] = solve3(bx), [d, e, f2] = solve3(by);
  return [a, b2, c, d, e, f2, 0, 0, 1];
}

/** What a bed correction does, about a point (the sheet's middle): its shift, scale and turn. */
export function describeFit(A: Mat3, about: Pt): { dx: number; dy: number; scaleX: number; scaleY: number; turnDeg: number } {
  const p = applyH(A, about);
  return {
    dx: p.x - about.x, dy: p.y - about.y,
    scaleX: Math.hypot(A[0], A[3]), scaleY: Math.hypot(A[1], A[4]),
    turnDeg: (Math.atan2(A[3], A[0]) * 180) / Math.PI,
  };
}

/** How far each square lands from where it was burned after the fit (mm): average (RMS) and worst. */
export function fitError(A: Mat3, src: Pt[], dst: Pt[]): { rmsMm: number; maxMm: number } {
  const e = src.map((p, i) => { const q = applyH(A, p); return Math.hypot(q.x - dst[i].x, q.y - dst[i].y); });
  return { rmsMm: Math.sqrt(e.reduce((s, v) => s + v * v, 0) / e.length), maxMm: Math.max(...e) };
}

// ---------------------------------------------------------------- the laser's own correction

/** Where the machine's origin is on the design (the point its Scale stretches about). */
export function originOnDesign(m: Pick<Machine, "origin" | "bedW" | "bedH">): Pt {
  switch (m.origin) {
    case "frontLeft": return { x: 0, y: m.bedH };
    case "rearRight": return { x: m.bedW, y: 0 };
    case "center": return { x: m.bedW / 2, y: m.bedH / 2 };
    default: return { x: 0, y: 0 };
  }
}

/** The laser's Offset X / Y and Scale X / Y that put the burn where it's drawn, from where squares drawn at `drawn`
 *  burned (`burned`, design mm, through a camera that's true to the bed) with the laser's settings at the time.
 *  The burn's turn can't be corrected (no setting for it): it's reported, and the shift is made exact at the squares'
 *  middle. Null if the fit fails. */
export function laserCorrection(
  m: Pick<Machine, "origin" | "bedW" | "bedH" | "offsetX" | "offsetY" | "scaleXPct" | "scaleYPct">,
  drawn: Pt[],
  burned: Pt[],
): { offsetX: number; offsetY: number; scaleXPct: number; scaleYPct: number; turnDeg: number; rmsMm: number; maxMm: number } | null {
  const A = fitAffine(drawn, burned);
  if (!A) return null;
  // the laser's job now: machine = s ⊙ R(d + o − c); it burns at A(d). With a = A's scale on each axis, the new
  // s' = s / a and o' = a ⊙ o − (A(c) − c) burn d at d (the turn left out)
  const c = originOnDesign(m);
  const ac = applyH(A, c);
  const ax = A[0], ay = A[4];
  const o = { x: m.offsetX ?? 0, y: m.offsetY ?? 0 };
  const sx = 1 + (m.scaleXPct ?? 0) / 100, sy = 1 + (m.scaleYPct ?? 0) / 100;
  const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;
  // The turn (A's off-diagonal terms) has no setting, so the shift is chosen to be exact at the squares' middle, where
  // the user works, not at the laser's origin: there a 0.07° turn became 0.5 mm in Y across the P3's 450 mm to the
  // sheet (the user, 2026-12-08: "X perfect, Y 0.4 mm higher"). With L = A's linear part and D = diag(a):
  //   o' = D · L⁻¹ · (m − A(c) + L·o) − m + c   (the old a⊙o − (A(c) − c) when there's no turn)
  const mid = drawn.reduce((s, p) => ({ x: s.x + p.x / drawn.length, y: s.y + p.y / drawn.length }), { x: 0, y: 0 });
  const det = A[0] * A[4] - A[1] * A[3];
  if (Math.abs(det) < 1e-9) return null;
  const v = { x: mid.x - ac.x + A[0] * o.x + A[1] * o.y, y: mid.y - ac.y + A[3] * o.x + A[4] * o.y };
  const li = { x: (A[4] * v.x - A[1] * v.y) / det, y: (-A[3] * v.x + A[0] * v.y) / det };
  return {
    offsetX: round(ax * li.x - mid.x + c.x, 2),
    offsetY: round(ay * li.y - mid.y + c.y, 2),
    scaleXPct: round((sx / ax - 1) * 100, 3),
    scaleYPct: round((sy / ay - 1) * 100, 3),
    turnDeg: describeFit(A, drawn[Math.floor(drawn.length / 2)]).turnDeg,
    ...fitError(A, drawn, burned),
  };
}
