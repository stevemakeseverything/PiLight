import { itemBox, unionBox } from "./geom";
import type { Doc, FinishAt, Machine, Pt } from "./types";
import { workArea } from "./workArea";

/** What Frame traces: the box round the job, a rubber band stretched round it all, or the outline: the outer edge of
 *  each shape by itself (LightBurn's contour framing; the user named it, 2026-12-22). In Rust that one is `silhouette`. */
export type FrameMode = "box" | "band" | "outline";

/** A galvo jumps from shape to shape at once; a head on rails would take minutes over a page of text (the user,
 *  2026-12-22). */
export const canOutline = (m: Pick<Machine, "motion"> | null | undefined) => m?.motion === "galvo";

/** The frame this laser does: one that can't outline uses the rubber band instead. */
export const frameModeOn = (mode: FrameMode, m: Pick<Machine, "motion"> | null | undefined): FrameMode => (mode === "outline" && !canOutline(m) ? "band" : mode);

/** The mode after this one, as the button left of Frame goes through them. */
export function nextFrameMode(mode: FrameMode, m: Pick<Machine, "motion"> | null | undefined): FrameMode {
  const all: FrameMode[] = canOutline(m) ? ["box", "band", "outline"] : ["box", "band"];
  return all[(all.indexOf(frameModeOn(mode, m)) + 1) % all.length];
}

/** The red dot held at the middle of the field (the user, 2026-12-23): the cards light it only while they trace, so it's a frame
 *  too small to see as one, traced slowly so the card isn't flooded with moves. Flat: the field's middle, whatever a rotary is set to. */
export function redDotFrame(m: Machine): { path: [number, number][]; machine: Machine } {
  const r = 0.1, x = m.bedW / 2, y = m.bedH / 2;
  const machine: Machine = { ...m, rotary: { ...m.rotary, enabled: false } };
  if (m.galvo) machine.galvo = { ...m.galvo, frameSpeed: 50 };
  return { path: [[x - r, y], [x, y - r], [x + r, y], [x, y + r], [x - r, y]], machine };
}

/** An outline frame as G-code (galvos that take it, and the Virtual Laser): each shape reached with G0 and the beam
 *  off, whatever the frame's power. `shapes` are machine coordinates, `feed` mm/min. */
export function shapeMoves(shapes: [number, number][][], feed: number, m: Machine, laserOn: boolean): string[] {
  const at = ([x, y]: [number, number]) => `X${x.toFixed(3)} Y${y.toFixed(3)}`;
  return shapes.flatMap((s) => {
    const moves = frameMoves(s.map((p) => `G1 ${at(p)} F${feed}`), m, laserOn);
    return laserOn ? moves : ["M5", `G0 ${at(s[0])}`, ...moves.slice(2)];
  });
}

/** The fastest a TopWisdom frames: nothing faster has been tried (Rust `FRAME_SPEED` in topwisdom.rs). */
const TOPWISDOM_FRAME = 50;
const ownFrameSpeed = (m: Pick<Machine, "controller">) => (m.controller === "ruida" ? 100 : 50);

/** How fast a head on rails may frame, mm/s. */
export const frameSpeedMax = (m: Pick<Machine, "controller" | "maxRate">) => (m.controller === "topwisdom" ? Math.min(TOPWISDOM_FRAME, m.maxRate / 60) : m.maxRate / 60);

/** How fast it does frame, mm/s: as set in Device Settings, or PiLight's own (PiLight#244). */
export const frameSpeedOf = (m: Pick<Machine, "controller" | "maxRate" | "frameSpeed">) =>
  Math.min(frameSpeedMax(m), typeof m.frameSpeed === "number" && m.frameSpeed > 0 ? m.frameSpeed : ownFrameSpeed(m));

/** GRBL lasers can frame with a faint beam (Device Settings ▸ "Frame with the laser on low"): the user asked for 1–2 %;
 *  more than this would burn, so the field stops here. */
export const FRAME_POWER_MAX = 5;

/** the low-power frame's power, in % of full power (1 % unless set; never above FRAME_POWER_MAX) */
export function framePowerPct(m: Machine): number {
  const p = m.framePower;
  return typeof p === "number" && isFinite(p) && p > 0 ? Math.min(p, FRAME_POWER_MAX) : 1;
}

/** Turns a frame's moves (each "G1 … F…") into a low-power frame: the head goes to the first point with the laser
 *  off (G0), the beam comes on at the frame power, traces the rest, and goes off again. Laser-off framing (the
 *  default, and always for an AI assistant) keeps the moves as they are, after an M5. */
export function frameMoves(moves: string[], m: Machine, laserOn: boolean): string[] {
  if (!laserOn || !moves.length) return ["M5", ...moves];
  const s = Math.max(1, Math.round((m.sMax * framePowerPct(m)) / 100));
  const first = moves[0].replace(/^G1 /, "G0 ").replace(/ F[\d.]+$/, "");
  return ["M5", first, `${m.dynamicPower ? "M4" : "M3"} S${s}`, ...moves.slice(1), "M5"];
}

/** A galvo's rotary frame (the user, 2026-12-11: "All rotary jobs should frame and start at 0 rather than the
 *  center"): the object is put where the burn starts, and a galvo burns its rotary jobs in strips on the field's
 *  middle line, beginning with the design's top edge. The strips are cut from the job turned half round about the
 *  field's middle (Rust `galvo_rotary::turned_round`, so the burn rolls toward the front), so the frame is turned the
 *  same way and moved to start on that line, running back from it as the burn does; what runs past the field's edge
 *  (the rest of the way round) is held at the edge. Other lasers' loops come back as they are. `all`: every shape of the
 *  frame, when `loop` is only one of them. */
export function galvoRotaryLoop(loop: [number, number][], m: Machine, all = loop): [number, number][] {
  const r = m.rotary;
  if (!r?.enabled || m.motion !== "galvo" || !loop.length) return loop;
  const turned = (l: [number, number][]) => l.map(([x, y]) => [m.bedW - x, m.bedH - y] as [number, number]);
  const across = !!r.frontToBack; // the way round runs along the field's X
  const i = across ? 0 : 1;
  // the design's start, after the half turn: the loop's far edge
  const start = turned(all).reduce((v, p) => Math.max(v, p[i]), -Infinity);
  const line = (across ? m.bedW : m.bedH) / 2;
  const edge = across ? m.bedW : m.bedH;
  return turned(loop).map((p) => {
    const q: [number, number] = [p[0], p[1]];
    q[i] = Math.min(edge, Math.max(0, p[i] - start + line));
    return q;
  });
}

/** The same for the shapes of an outline frame, without those wholly past the field's edge (further round the object). */
export function galvoRotaryShapes(shapes: [number, number][][], m: Machine): [number, number][][] {
  if (!m.rotary?.enabled || m.motion !== "galvo") return shapes;
  const all = shapes.flat();
  const i = m.rotary.frontToBack ? 0 : 1;
  return shapes.map((s) => galvoRotaryLoop(s, m, all)).filter((s) => s.some((p) => p[i] > 0));
}

/** A laser's finish position (Device Settings ▸ "Return to finish position"). Unset: its zero, as PiLight's jobs have
 *  always ended; a Ruida is left to do as its own settings say. The Rust side: `Machine::rest_at`. */
export const finishOf = (m: Pick<Machine, "finishAt" | "controller">): FinishAt => m.finishAt ?? { on: m.controller !== "ruida", x: 0, y: 0 };

/** Where the head goes after a G-code frame (machine coordinates), or null to stay where it ended. Started from the
 *  head or a user origin: back where it was; placed as on the design: the finish position. `mode` is the frame's Start
 *  From, `head` where the head is now (null: not known), `user` the user origin. */
export function frameEnd(m: Machine, mode: string | undefined, head: [number, number] | null, user: [number, number]): [number, number] | null {
  if (mode === "current") return head;
  if (mode === "user") return head ?? user;
  const f = finishOf(m);
  // on a rotary the Y (or A) turns the object: it stays as the frame left it
  if (!f.on || m.rotary?.enabled) return null;
  const [x0, y0] = m.origin === "center" ? [-m.bedW / 2, -m.bedH / 2] : [0, 0];
  const held = (v: number, lo: number, len: number) => Math.min(lo + len, Math.max(lo, v));
  return [held(f.x, x0, m.bedW), held(f.y, y0, m.bedH)];
}

type Bed = Pick<Machine, "bedW" | "bedH" | "origin">;

/** Frame traces with the head's red dot, and what's lined up by hand is lined up with it (a gantry laser without a rotary on). */
export const dotFrames = (m: Machine) => m.motion === "gantry" && !!m.redDot?.on && m.redDot.frame && !m.rotary?.enabled;

/** How far from the beam the spot is that the user aims with: the red dot's offset, or none (PiLight#305). */
export const aimOffset = (m: Machine): Pt => (dotFrames(m) ? { x: m.redDot!.x, y: m.redDot!.y } : { x: 0, y: 0 });

/** The laser's own zero, on the design: whichever corner it has it in, or the middle. */
export const laserZero = (m: Bed): Pt => (m.origin === "center" ? { x: m.bedW / 2, y: m.bedH / 2 } : { x: m.origin === "rearRight" ? m.bedW : 0, y: m.origin === "frontLeft" ? m.bedH : 0 });

/** An origin was set with Set origin here. (0, 0 on the design is what a laser starts out with.) */
export const userOriginSet = (m: Pick<Machine, "startFrom">) => !!m.startFrom && (!!m.startFrom.userSet || !!m.startFrom.userX || !!m.startFrom.userY);

/** Start From's User origin, on the design: the laser's own zero until one is set (the user, 2026-12-25). */
export const userOrigin = (m: Bed & Pick<Machine, "startFrom">): Pt => (userOriginSet(m) ? { x: m.startFrom.userX, y: m.startFrom.userY } : laserZero(m));

/** The point of the design that lands on the head (Start From: Current position) or the user origin, or null when jobs
 *  go where they're drawn. Tool layers with their output on count, as in the engine. From the shapes' boxes, as `plan::place` does from the burns: a picture's white edges count
 *  here and not there. */
export function jobOrigin(doc: Doc, m: Machine): Pt | null {
  const sf = m.startFrom;
  if (!sf || sf.mode === "absolute") return null;
  const burning = new Set(doc.layers.filter((l) => l.enabled && [l, ...(l.subs ?? [])].some((x) => x.enabled)).map((l) => l.id));
  const { w, h } = workArea(m);
  // what lies wholly off the work area isn't burned
  const b = unionBox(doc.items.filter((i) => {
    if (!burning.has(i.layerId)) return false;
    const x = itemBox(i);
    return x.maxX >= 0 && x.minX <= w && x.maxY >= 0 && x.minY <= h;
  }));
  if (!b) return null;
  const a = Math.min(8, sf.anchor);
  return { x: b.minX + ((b.maxX - b.minX) * (a % 3)) / 2, y: b.minY + ((b.maxY - b.minY) * Math.floor(a / 3)) / 2 };
}

/** The job as the preview shows it with Start From on Current position: always at the machine's zero, wherever the head is
 *  now (the user, 2026-12-25, PiLight#179: at the head, a design well inside the work area could show hanging off it).
 *  Its corner nearest the zero goes there; where the zero is the middle, its middle does. Only for looking at: the job
 *  itself still runs from the head. `placed`: the engine moved the job to the head (it does when it knows where that is). */
export function previewAtZero(segs: number[][], m: Pick<Machine, "bedW" | "bedH" | "origin" | "startFrom">, placed: boolean): number[][] {
  const b = burnBox(segs);
  if (!b) return segs;
  const { minX: x0, minY: y0, maxX: x1, maxY: y1 } = b;
  const mid = m.origin === "center";
  const dx = mid ? (m.bedW - x0 - x1) / 2 : m.origin === "rearRight" ? m.bedW - x1 : -x0;
  const dy = mid ? (m.bedH - y0 - y1) / 2 : m.origin === "frontLeft" ? m.bedH - y1 : -y0;
  const out = segs.map((p) => [p[0] + dx, p[1] + dy, p[2] + dx, p[3] + dy, ...p.slice(4)]);
  if (!placed) {
    // planned where it's drawn, so its way there and back is from the machine's zero: the head will be at the job itself
    const a = Math.min(8, m.startFrom?.anchor ?? 6);
    const at = [x0 + dx + ((x1 - x0) * (a % 3)) / 2, y0 + dy + ((y1 - y0) * Math.floor(a / 3)) / 2];
    const first = out[0], last = out[out.length - 1];
    if (first[4] < 0) [first[0], first[1]] = at;
    if (last[4] < 0) [last[2], last[3]] = at;
  }
  return out;
}

/** The box round what burns in a preview's moves, or null when nothing does. */
export function burnBox(segs: number[][]): { minX: number; minY: number; maxX: number; maxY: number } | null {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const p of segs) if (p[4] > 0) {
    b.minX = Math.min(b.minX, p[0], p[2]); b.maxX = Math.max(b.maxX, p[0], p[2]);
    b.minY = Math.min(b.minY, p[1], p[3]); b.maxY = Math.max(b.maxY, p[1], p[3]);
  }
  return b.minX > b.maxX ? null : b;
}

/** The job as the preview shows it with Start From on User origin: where it's drawn (PiLight#203). Only for looking at:
 *  the job itself goes to the origin. `moved`: how far the engine moved it there. The way there and back still
 *  starts and ends at the head. */
export function previewAsDrawn(segs: number[][], [dx, dy]: [number, number]): number[][] {
  const out = segs.map((p) => [p[0] - dx, p[1] - dy, p[2] - dx, p[3] - dy, ...p.slice(4)]);
  const n = out.length - 1;
  if (n >= 0 && out[0][4] < 0) [out[0][0], out[0][1]] = [segs[0][0], segs[0][1]];
  if (n >= 0 && out[n][4] < 0) [out[n][2], out[n][3]] = [segs[n][2], segs[n][3]];
  return out;
}

/** Where the head is on the design (PiLight#86, 2026-12-21): with Start From Current position or User origin the job
 *  isn't where it's drawn, so the head is drawn where it is over the design, not on the bed. Running, the job is
 *  where the head was when it was sent; idle, a job would start right at the head (or its red dot), so that's on the job's start point. */
export function headOnDesign(st: { x: number; y: number; state: string }, origin: Pt | null, m: Machine | null, s: { progress: { running: boolean } | null; framing: boolean; runFrom: Pt | null }): Pt {
  const sf = m?.startFrom;
  if (!origin || !sf || sf.mode === "absolute") return { x: st.x, y: st.y };
  const busy = !!s.progress?.running || s.framing || st.state === "Run" || st.state === "Hold";
  const target = sf.mode === "user" ? userOrigin(m!) : busy && s.runFrom ? s.runFrom : { x: st.x + aimOffset(m!).x, y: st.y + aimOffset(m!).y };
  return { x: st.x - (target.x - origin.x), y: st.y - (target.y - origin.y) };
}

