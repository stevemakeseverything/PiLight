// Where a point lands when it snaps: used for the click and, before it, to show on the design where the click will go
// (PiLight#204). Left and right, and up and down, snap each on their own: to a line something offers, else to the grid.
import type { Pt } from "./types";

export type SnapTo = "edge" | "center" | "guide" | "area";
export interface SnapLine { at: number; what: SnapTo }
export interface SnapLines { x: SnapLine[]; y: SnapLine[] }

/** The line nearest to any of `vals`, closer than `tol`; `d`: how far to move to be on it. */
export function nearestLine(vals: number[], lines: SnapLine[], tol: number): (SnapLine & { d: number }) | null {
  let best: (SnapLine & { d: number }) | null = null;
  for (const v of vals) for (const l of lines) {
    const d = l.at - v;
    if (Math.abs(d) < tol && (!best || Math.abs(d) < Math.abs(best.d))) best = { ...l, d };
  }
  return best;
}

export interface Snapped { at: Pt; x: SnapLine | null; y: SnapLine | null; /** on the grid, at least one way */ grid: boolean }

/** `grid`: puts a number on the grid (none: snapping to the grid is off). */
export function snapPoint(p: Pt, lines: SnapLines, tol: number, grid: ((v: number) => number) | null): Snapped {
  const x = nearestLine([p.x], lines.x, tol), y = nearestLine([p.y], lines.y, tol);
  return { at: { x: x ? x.at : grid ? grid(p.x) : p.x, y: y ? y.at : grid ? grid(p.y) : p.y }, x, y, grid: !!grid && (!x || !y) };
}

/** The first point of an outline being drawn, when a click at `p` would close it: three points or more, and near it. */
export const closesAt = (pts: Pt[], p: Pt, tol: number): Pt | null =>
  pts.length > 2 && Math.hypot(pts[0].x - p.x, pts[0].y - p.y) < tol ? pts[0] : null;
