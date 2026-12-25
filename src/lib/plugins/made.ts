// A shape a plugin made that can be edited: it carries the values it was made with, and the plugin's window opens with
// them again (the user, 2026-12-25). It's one object, as a text is, and the plugin says whether it can be edited at all.
import type { Pt } from "../types";

export interface Made {
  /** the plugin that made it, and the command of its that edits it */
  plugin: string;
  command: string;
  /** what the plugin wants back; only the plugin knows what it means */
  values: Record<string, unknown>;
  /** the corners of the box it was drawn in (top left, top right, bottom left), which move, turn and scale with it */
  frame: [Pt, Pt, Pt];
}
export interface MadeBox { x: number; y: number; width: number; height: number }

/** letters its values may take in a project */
export const MOST_VALUES = 20_000;
const text = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 200;

/** An object's record of how it was made, if there's a proper one: it may come from any project file. */
export function madeOf(it: { made?: unknown } | undefined | null): Made | null {
  const m = it?.made as Made | undefined;
  if (!m || typeof m !== "object" || !text(m.plugin) || !text(m.command) || !m.values || typeof m.values !== "object" || Array.isArray(m.values)) return null;
  return Array.isArray(m.frame) && m.frame.length === 3 && m.frame.every((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y)) ? m : null;
}

export const frameOf = (b: MadeBox): Made["frame"] => [{ x: b.x, y: b.y }, { x: b.x + b.width, y: b.y }, { x: b.x, y: b.y + b.height }];
/** The record after the object was moved, turned or scaled by `f` */
export const moveMade = <T,>(m: T, f: (p: Pt) => Pt): T => {
  const ok = madeOf({ made: m });
  return ok ? { ...m, frame: ok.frame.map(f) } : m;
};
/** How big its box is now, whichever way it's turned */
export const madeSize = ({ frame: [a, b, c] }: Made) => ({ width: Math.hypot(b.x - a.x, b.y - a.y), height: Math.hypot(c.x - a.x, c.y - a.y) });

/** Puts what's drawn in `box` where the object is: the middle on its middle, turned and mirrored as it is. Its size isn't
 *  carried over: the values say how big it is. */
export function intoPlace({ frame: [a, b, c] }: Made, box: MadeBox): (p: Pt) => Pt {
  const x = b.x - a.x, y = b.y - a.y, w = Math.hypot(x, y), x2 = c.x - a.x, y2 = c.y - a.y, h = Math.hypot(x2, y2);
  const way = x * y2 - y * x2 < 0 ? -1 : 1;
  // along its top edge; one without a width goes by its side
  const u = w > 1e-9 ? { x: x / w, y: y / w } : h > 1e-9 ? { x: y2 / h, y: -x2 / h } : { x: 1, y: 0 };
  const cx = (b.x + c.x) / 2, cy = (b.y + c.y) / 2, mx = box.x + box.width / 2, my = box.y + box.height / 2;
  return (p) => { const dx = p.x - mx, dy = (p.y - my) * way; return { x: cx + u.x * dx - u.y * dy, y: cy + u.y * dx + u.x * dy }; };
}
