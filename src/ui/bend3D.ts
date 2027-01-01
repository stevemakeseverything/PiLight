// Flat things bent in a 3D view: cut at every fold, and each corner put where it goes.
import * as THREE from "three";
import type { Bend, Vec } from "../lib/plugins/boxes";

/** Where a bent part is folded in the 3D view: every few degrees */
export const bendStops = (bends: readonly Bend[], each = 6) => bends.flatMap(({ from, to, angle }) => { const n = Math.max(1, Math.ceil(Math.abs(angle) / each)); return Array.from({ length: n + 1 }, (_, i) => from + ((to - from) * i) / n); });

/** A flat part's triangles, x, y and z of each corner, cut at the folds and bent */
export function foldedFaces(flat: ArrayLike<number>, stops: readonly number[], at: (x: number, y: number, z: number) => Vec): number[] {
  let all: Vec[][] = [];
  for (let i = 0; i < flat.length; i += 9) all.push([0, 3, 6].map((k): Vec => [flat[i + k], flat[i + k + 1], flat[i + k + 2]]));
  for (const x of new Set(stops)) {
    const next: Vec[][] = [];
    for (const tri of all) {
      if (tri.every((q) => q[0] <= x + 1e-6) || tri.every((q) => q[0] >= x - 1e-6)) { next.push(tri); continue; }
      const sides: [Vec[], Vec[]] = [[], []];
      tri.forEach((a, k) => {
        const b = tri[(k + 1) % 3], da = a[0] - x, db = b[0] - x;
        if (da <= 1e-6) sides[0].push(a);
        if (da >= -1e-6) sides[1].push(a);
        if (Math.abs(da) > 1e-6 && Math.abs(db) > 1e-6 && da * db < 0) { const f = da / (da - db), c: Vec = [x, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]; sides[0].push(c); sides[1].push(c); }
      });
      for (const s of sides) for (let k = 2; k < s.length; k++) next.push([s[0], s[k - 1], s[k]]);
    }
    all = next;
  }
  return all.flat().flatMap((q) => at(...q));
}

/** Lines, x, y and z of both ends of each, cut at the folds and bent */
export function foldedLines(flat: ArrayLike<number>, stops: readonly number[], at: (x: number, y: number, z: number) => Vec): number[] {
  const out: number[] = [], folds = [...new Set(stops)].sort((a, b) => a - b);
  for (let i = 0; i < flat.length; i += 6) {
    const a = [flat[i], flat[i + 1], flat[i + 2]], b = [flat[i + 3], flat[i + 4], flat[i + 5]], d = b[0] - a[0];
    const parts = Math.abs(d) < 1e-6 ? [] : folds.map((x) => (x - a[0]) / d).filter((f) => f > 1e-6 && f < 1 - 1e-6).sort((p, q) => p - q);
    let was = a;
    for (const f of [...parts, 1]) { const now = a.map((v, k) => v + (b[k] - v) * f); out.push(...at(was[0], was[1], was[2]), ...at(now[0], now[1], now[2])); was = now; }
  }
  return out;
}

/** The same for a part's faces as three.js has them */
export function folded(flat: THREE.BufferGeometry, stops: readonly number[], at: (x: number, y: number, z: number) => Vec): THREE.BufferGeometry {
  const from = flat.index ? flat.toNonIndexed() : flat, geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(foldedFaces(from.getAttribute("position").array, stops, at), 3));
  geo.computeVertexNormals();
  if (from !== flat) from.dispose();
  flat.dispose();
  return geo;
}
