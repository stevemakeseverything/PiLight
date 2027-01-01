// Text: glyphs to paths, editing text, text on a path, QR codes and barcodes.
import { heldBack } from "../settle";
import { t as tr } from "../i18n";
import { workArea } from "../workArea";
import { getPrefs, setPrefs } from "../prefs";
import { api } from "../api";
import { bendPaths, itemBox, unionBox, textStretch, uprightText } from "../geom";
import { mapNode } from "../bezier";
import { addItems, commit, getState, inTab, isNodeTool, layerFor, newId, preview, selectedItems, setState, subscribeStore, toast, updateItems } from "../store";
import { easyPath, followPaths, guideOf, isPathText, keptShape, pathItem, shownPaths, type PathText } from "../pathText";
import { inkRoom, layoutOnPath, layoutText, type Glyph, type Ink } from "../textPath";
import { advance, defaultVars, expand } from "../variableText";
import type { BarKind, BarcodeSpec, BBox, Doc, Item, Path, TextSpec, VectorItem } from "../types";
import { align, flip } from "./arrange";
import { plain } from "./shapes";
import { unitOf } from "../groups";

// ---------------------------------------------------------------- text

const glyphCache = new Map<string, Glyph>();

/** How finely text is drawn before it's traced, px per mm: letters 1200 px high, so small text gets the detail large
 *  text has (pull request 138). */
const textDensity = (size: number) => Math.max(8, Math.min(150, 1200 / size));

/** The largest picture small text is drawn in at its finest. Past what the canvas can hold it comes out blank, and well
 *  before that it's slow. */
const TEXT_AREA = 16e6, TEXT_SIDE = 16000;

/** The density for a text whose picture at `px` needs w × h pixels: less for a long or many-lined small text, though
 *  never under what all text had before (40 px per mm). */
export function densityFor(size: number, px: number, w: number, h: number) {
  const k = Math.min(Math.sqrt(TEXT_AREA / (w * h)), TEXT_SIDE / Math.max(w, h));
  return k >= 1 ? px : Math.min(px, Math.max(Math.min(40, textDensity(size)), px * k * 0.98));
}

/** The outlines of what's drawn on a canvas, whose top left corner is at (x, y) mm. Curves with a little over a pixel of
 *  tolerance: less follows the pixels' steps, more rounds the letters. */
async function traced(c: HTMLCanvasElement, x: number, y: number, pxPerMm: number): Promise<Path[]> {
  const data = c.toDataURL("image/png");
  // a picture the computer has no room for comes out empty: say so, rather than lose the text
  if (!data.startsWith("data:image/png")) throw new Error(tr("This text is too large to draw."));
  return api.tracePng(data, x, y, c.width / pxPerMm, c.height / pxPerMm, 1.25 / pxPerMm);
}

const movePaths = (paths: Path[], dx: number, dy: number): Path[] => {
  const by = (q: { x: number; y: number }) => ({ x: q.x + dx, y: q.y + dy });
  return paths.map((p) => ({ ...p, pts: p.pts.map(by), ...(p.nodes ? { nodes: p.nodes.map((n) => mapNode(n, by)) } : {}) }));
};

/** Lines of text already drawn, by font, size and words, each from its own top left: changing a word in a paragraph draws
 *  one line again, not all of them (PiLight#226). The oldest go first. */
const lineCache = new Map<string, Promise<Path[]>>();
const LINES_KEPT = 400;
function cachedLine(key: string, draw: () => Promise<Path[]>): Promise<Path[]> {
  const had = lineCache.get(key);
  lineCache.delete(key);
  const p = had ?? draw();
  lineCache.set(key, p);
  if (!had) p.catch(() => { if (lineCache.get(key) === p) lineCache.delete(key); });
  if (lineCache.size > LINES_KEPT) lineCache.delete(lineCache.keys().next().value!);
  return p;
}

const inkOf = (m: TextMetrics): Ink => ({ left: m.actualBoundingBoxLeft, right: m.actualBoundingBoxRight, ascent: m.actualBoundingBoxAscent, descent: m.actualBoundingBoxDescent });

/** One glyph per character, each in its own frame (pen at 0,0, baseline y = 0), with kerned advances. */
async function glyphsFor(spec: TextSpec): Promise<Glyph[]> {
  const pxPerMm = textDensity(spec.size);
  const fontPx = spec.size * pxPerMm;
  const font = `${spec.italic ? "italic " : ""}${spec.bold ? "bold " : ""}${fontPx}px "${spec.font}", sans-serif`;
  const c = document.createElement("canvas");
  const ctx = c.getContext("2d")!;
  ctx.font = font;
  const text = spec.content.replace(/\s*\n\s*/g, " ");
  const chars = Array.from(text);
  const out: Glyph[] = [];
  let prefix = "";
  let prevW = 0;
  for (const ch of chars) {
    prefix += ch;
    const w = ctx.measureText(prefix).width;
    const advance = (w - prevW) / pxPerMm;
    prevW = w;
    if (!ch.trim()) {
      out.push({ advance, paths: [] });
      continue;
    }
    // (the size too: many sizes are drawn equally large)
    const key = `${font}|${spec.size}|${ch}`;
    let g = glyphCache.get(key);
    if (!g) {
      const pad = Math.ceil(fontPx * 0.25);
      const above = Math.ceil(fontPx * 1.25), below = Math.ceil(fontPx * 0.45);
      const gm = ctx.measureText(ch);
      const gc = document.createElement("canvas");
      // (0, 0) here is `above` over the baseline; more room for letters that reach further
      const room = inkRoom([{ ink: inkOf(gm), x: 0, y: above }], pad, Math.ceil(gm.width + pad * 2), above + below + pad * 2, fontPx * 0.1);
      gc.width = room.w;
      gc.height = room.h;
      const gx = gc.getContext("2d")!;
      gx.fillStyle = "#fff";
      gx.fillRect(0, 0, gc.width, gc.height);
      gx.fillStyle = "#000";
      gx.font = font;
      gx.textBaseline = "alphabetic";
      gx.fillText(ch, room.x, room.y + above);
      const paths = await traced(gc, -room.x / pxPerMm, -(room.y + above) / pxPerMm, pxPerMm);
      g = { advance: 0, paths };
      glyphCache.set(key, g);
    }
    out.push({ advance, paths: g.paths });
  }
  return out;
}

export async function textToPaths(spec: TextSpec, x: number, y: number) {
  // variable text renders with this job's values
  spec = { ...spec, content: expand(spec.content, getState().doc.vars ?? defaultVars()) };
  if (spec.onPath) return layoutOnPath(await glyphsFor(spec), spec.onPath);
  return spec.orientation === "vertical" ? verticalPaths(spec, x, y) : within(await horizontalPaths(spec, x, y), spec.maxWidth, x, y);
}

/** Outlines no wider than `most` mm: made smaller, about (x, y), if they are. */
function within(paths: Path[], most: number | undefined, x: number, y: number): Path[] {
  const b = most ? unionBox([{ kind: "vector", id: "", layerId: "", name: "", paths } as VectorItem]) : null;
  const k = b && most ? most / (b.maxX - b.minX) : 1;
  return k > 0 && k < 1 ? bendPaths(paths, x, y, [k, 0, 0, k]) : paths;
}

/** The outlines of words that aren't in the design, from (0, 0) */
export const textOutline = (spec: TextSpec) => horizontalPaths(spec, 0, 0);

async function horizontalPaths(spec: TextSpec, x: number, y: number, pxPerMm = textDensity(spec.size)): Promise<Path[]> {
  const fontPx = spec.size * pxPerMm;
  const c = document.createElement("canvas");
  const ctx = c.getContext("2d")!;
  const font = `${spec.italic ? "italic " : ""}${spec.bold ? "bold " : ""}${fontPx}px "${spec.font}", sans-serif`;
  ctx.font = font;
  const lay = layoutText(spec.content, (t) => ctx.measureText(t).width, fontPx, {
    align: spec.align ?? "left",
    lineSpacing: spec.lineSpacing ?? 1.2,
    letterSpacing: (spec.letterSpacing ?? 0) * pxPerMm,
  });
  const n = lay.lines.length;
  const pad = Math.ceil(fontPx * 0.25);
  const plain = !spec.letterSpacing;
  ctx.textBaseline = "top";
  // script fonts reach well above the text size and past the ends of a line: room for what's really drawn
  const room = inkRoom(
    lay.lines.flatMap((l) => !l.chars.length ? [] : plain
      ? [{ ink: inkOf(ctx.measureText(l.chars.join(""))), x: l.xs[0], y: l.y }]
      : l.chars.map((ch, i) => ({ ink: inkOf(ctx.measureText(ch)), x: l.xs[i], y: l.y }))),
    pad,
    Math.ceil(Math.max(lay.width, fontPx * 0.5) + pad * 2),
    Math.ceil((n - 1) * fontPx * (spec.lineSpacing ?? 1.2) + fontPx * 1.3 + pad * 2),
    fontPx * 0.1,
  );
  const less = densityFor(spec.size, pxPerMm, room.w, room.h);
  // (in steps of 10 px per mm, so typing on doesn't change how every line is drawn)
  if (less < pxPerMm) return horizontalPaths(spec, x, y, less > 40 ? Math.max(40, Math.floor(less / 10) * 10) : less);
  /** Lines `ls` on a canvas with the text's own (0, 0) at (ox, oy) in `w` × `h` pixels */
  const draw = (ls: typeof lay.lines, w: number, h: number, ox: number, oy: number) => {
    const cv = document.createElement("canvas");
    cv.width = w;
    cv.height = h;
    const g = cv.getContext("2d")!;
    g.fillStyle = "#fff";
    g.fillRect(0, 0, w, h);
    g.fillStyle = "#000";
    g.font = font;
    g.textBaseline = "top";
    for (const l of ls) {
      if (!l.chars.length) continue;
      // whole lines keep the font's own kerning exactly; with letter spacing, place character by character
      if (plain) g.fillText(l.chars.join(""), ox + l.xs[0], oy + l.y);
      else l.chars.forEach((ch, i) => g.fillText(ch, ox + l.xs[i], oy + l.y));
    }
    return cv;
  };
  const inks = lay.lines.filter((l) => l.chars.length).map((l) => {
    const at = plain ? [{ ink: inkOf(ctx.measureText(l.chars.join(""))), x: l.xs[0], y: l.y }] : l.chars.map((ch, i) => ({ ink: inkOf(ctx.measureText(ch)), x: l.xs[i], y: l.y }));
    return { l, at, top: Math.min(...at.map((a) => a.y - a.ink.ascent)), bottom: Math.max(...at.map((a) => a.y + a.ink.descent)) };
  });
  // each line by itself, unless letters reach into the next one: those are drawn together, so they join up
  const apart = inks.length > 1 && inks.every((k, i) => i === 0 || k.top > inks[i - 1].bottom + 2);
  if (!apart) return traced(draw(lay.lines, room.w, room.h, room.x, room.y), x - room.x / pxPerMm, y - room.y / pxPerMm, pxPerMm);
  const drawn = await Promise.all(inks.map(({ l, at }) => {
    const words = l.chars.join("");
    const x0 = l.xs[0];
    return cachedLine(`${font}|${pxPerMm}|${spec.letterSpacing ?? 0}|${words}`, () => {
      const own = { ...l, xs: l.xs.map((v) => v - x0), y: 0 };
      const long = Math.max(...l.xs) - x0 + ctx.measureText(plain ? words : l.chars[l.chars.length - 1]).width;
      const rm = inkRoom(at.map((a) => ({ ...a, x: a.x - x0, y: 0 })), pad, Math.ceil(long + pad * 2), Math.ceil(fontPx * 1.3 + pad * 2), fontPx * 0.1);
      return traced(draw([own], rm.w, rm.h, rm.x, rm.y), -rm.x / pxPerMm, -rm.y / pxPerMm, pxPerMm);
    });
  }));
  return drawn.flatMap((ps, i) => movePaths(ps, x + inks[i].l.xs[0] / pxPerMm, y + inks[i].l.y / pxPerMm));
}

/**
 * Vertical text: each character upright, one under the other (a step of the text size plus the letter
 * spacing), each line a column, columns left to right (a pitch of the size × line spacing), or right to left
 * when the text has Chinese, Japanese or Korean letters. Alignment
 * puts shorter columns at the top, middle or bottom.
 */
/** Chinese, Japanese or Korean letters: vertical text in those scripts runs its columns right to left. */
export const columnsRightToLeft = (content: string) => /[\u1100-\u11ff\u3040-\u30ff\u3100-\u312f\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/.test(content);

async function verticalPaths(spec: TextSpec, x: number, y: number, pxPerMm = textDensity(spec.size)): Promise<Path[]> {
  const fontPx = spec.size * pxPerMm;
  const font = `${spec.italic ? "italic " : ""}${spec.bold ? "bold " : ""}${fontPx}px "${spec.font}", sans-serif`;
  const cols = spec.content.split("\n").map((l) => Array.from(l));
  const step = Math.max(fontPx * 0.2, fontPx + (spec.letterSpacing ?? 0) * pxPerMm);
  const pitch = fontPx * (spec.lineSpacing ?? 1.2);
  const lens = cols.map((c) => (c.length ? (c.length - 1) * step + fontPx : 0));
  const tall = Math.max(fontPx, ...lens);
  const pad = Math.ceil(fontPx * 0.5);
  const c = document.createElement("canvas");
  const ctx = c.getContext("2d")!;
  const align = spec.align ?? "left";
  const rtl = columnsRightToLeft(spec.content);
  const at = cols.flatMap((col, k) => {
    const i = rtl ? cols.length - 1 - k : k;
    const shift = align === "center" ? (tall - lens[k]) / 2 : align === "right" ? tall - lens[k] : 0;
    return col.flatMap((ch, j) => (ch.trim() ? [{ ch, x: i * pitch + fontPx / 2, y: shift + j * step }] : []));
  });
  ctx.font = font;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  const room = inkRoom(
    at.map((a) => ({ ink: inkOf(ctx.measureText(a.ch)), x: a.x, y: a.y })),
    pad, Math.ceil((cols.length - 1) * pitch + fontPx + pad * 2), Math.ceil(tall + fontPx * 0.4 + pad * 2), fontPx * 0.1,
  );
  const less = densityFor(spec.size, pxPerMm, room.w, room.h);
  if (less < pxPerMm) return verticalPaths(spec, x, y, less);
  // (setting its size clears the canvas and what was set on it)
  c.width = room.w;
  c.height = room.h;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = "#000";
  ctx.font = font;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (const a of at) ctx.fillText(a.ch, room.x + a.x, room.y + a.y);
  return traced(c, x - room.x / pxPerMm, y - room.y / pxPerMm, pxPerMm);
}

/** How a new text looks: as the last text that was changed or picked to type in (the user, 2026-12-21, #122), kept
 *  between sessions; Preferences ▸ Text holds the font, size and bold too. */
export function lastTextLook(): Omit<TextSpec, "content"> {
  const pf = getPrefs();
  const m = pf.textMore ?? {};
  return {
    font: pf.textFont, size: pf.textSize, bold: pf.textBold, italic: pf.textItalic,
    ...(m.orientation === "vertical" ? { orientation: "vertical" as const } : {}),
    ...(m.align && m.align !== "left" ? { align: m.align } : {}),
    ...(m.lineSpacing !== undefined && m.lineSpacing !== 1.2 ? { lineSpacing: m.lineSpacing } : {}),
    ...(m.letterSpacing ? { letterSpacing: m.letterSpacing } : {}),
  };
}

/** Remember a text's look for the next new text. Size is the letters' height, as the text's settings say. */
export function rememberTextLook(s: TextSpec) {
  const pf = getPrefs();
  setPrefs({
    ...pf,
    textFont: s.font, textSize: s.size, textBold: s.bold, textItalic: s.italic,
    textMore: { align: s.align, lineSpacing: s.lineSpacing, letterSpacing: s.letterSpacing, orientation: s.orientation },
  });
}

/** Add a text at (x, y); returns its id (null if it couldn't be drawn). */
export async function addText(x: number, y: number, spec?: TextSpec): Promise<string | null> {
  const s: TextSpec = spec ?? { content: "PiLight", ...lastTextLook() };
  try {
    const paths = await textToPaths(s, x, y);
    const it: VectorItem = { kind: "vector", id: newId(), layerId: layerFor("fill"), name: `Text “${s.content.slice(0, 16)}”`, paths, text: s };
    addItems([it]);
    return it.id;
  } catch (e) {
    toast(String(e), "error");
    return null;
  }
}

/**
 * Texts resized or turned before PiLight kept their settings in step (before 2026-12-03) have letters of
 * another size or angle than their settings say. A text's outlines come out the same every time, so a fresh
 * copy, matched point for point, gives the real size and angle: put them in its settings, so typing in it
 * keeps it as it looks. Stretched or mirrored texts don't match evenly and are left alone.
 */
export async function syncTextSize(id: string) {
  const it = getState().doc.items.find((i) => i.id === id);
  if (!it || it.kind !== "vector" || !it.text || it.text.onPath || it.text.skew || it.text.maxWidth) return;
  const t = it.text;
  const F = (await textToPaths(t, 0, 0).catch(() => [])).flatMap((p) => p.pts);
  // typed in, moved or undone meanwhile: these are the old words
  if (wanted.has(id) || getState().doc.items.find((i) => i.id === id) !== it) return;
  const C = it.paths.flatMap((p) => p.pts);
  if (F.length < 2 || F.length !== C.length) return;
  // the point furthest from the first gives the steadiest angle and scale
  let j = 1, far = 0;
  F.forEach((q, i) => { const d = Math.hypot(q.x - F[0].x, q.y - F[0].y); if (d > far) { far = d; j = i; } });
  if (far < 1e-6) return;
  const k = Math.hypot(C[j].x - C[0].x, C[j].y - C[0].y) / far;
  const th = Math.atan2(C[j].y - C[0].y, C[j].x - C[0].x) - Math.atan2(F[j].y - F[0].y, F[j].x - F[0].x);
  const c = Math.cos(th) * k, sn = Math.sin(th) * k;
  const fits = F.every((q, i) => {
    const dx = q.x - F[0].x, dy = q.y - F[0].y;
    return Math.hypot(C[0].x + dx * c - dy * sn - C[i].x, C[0].y + dx * sn + dy * c - C[i].y) <= far * k * 0.01;
  });
  if (!fits || !(k > 0)) return;
  let deg = ((((th * 180) / Math.PI) % 360) + 540) % 360 - 180;
  if (Math.abs(deg) < 0.05) deg = 0;
  if (Math.abs(k - 1) < 0.005 && Math.abs(deg - (t.rotation ?? 0)) < 0.05) return;
  const { rotation: _r, ...rest } = t;
  const text: TextSpec = { ...rest, size: t.size * k, ...(t.letterSpacing ? { letterSpacing: t.letterSpacing * k } : {}), ...(deg ? { rotation: deg } : {}) };
  updateItems([id], (o) => ({ ...(o as VectorItem), text }));
}

/** The newest settings asked for each text, while its re-render is still under way. */
const wanted = new Map<string, TextSpec>();
/** Words that couldn't be drawn, by text: they're there again when it's next opened. */
const undrawn = new Map<string, string>();
const drawing = new Set<Promise<void>>();

/** The words to show when a text is opened for typing: the newest, also while they're still being drawn. */
export const newestWords = (id: string, now: string) => undrawn.get(id) ?? wanted.get(id)?.content ?? now;

/** Every change to a text is in the design (Save, Start and Frame wait for this: it takes a moment after typing). */
export async function textsDrawn() {
  while (drawing.size) await Promise.allSettled([...drawing]);
}

/** Change some of a text's settings, on top of the newest ones (words just typed may still be re-rendering). Says so if
 *  the text can't be drawn. */
export async function patchText(id: string, patch: Partial<TextSpec>) {
  const it = getState().doc.items.find((i) => i.id === id);
  const cur = wanted.get(id) ?? (it?.kind === "vector" ? it.text : undefined);
  if (!cur) return;
  const next = { ...cur, ...patch };
  if (!("content" in patch) && !("onPath" in patch)) rememberTextLook(next);
  try {
    await editText(id, next);
  } catch (e) {
    if (patch.content !== undefined) undrawn.set(id, patch.content);
    toast(tr("The text couldn't be changed: {v}", { v: e instanceof Error ? e.message : String(e) }), "error");
  }
}

export async function editText(id: string, spec: TextSpec) {
  wanted.set(id, spec);
  undrawn.delete(id);
  const work = renderText(id, spec);
  drawing.add(work);
  try {
    await work;
  } finally {
    drawing.delete(work);
    if (wanted.get(id) === spec) wanted.delete(id);
  }
}

/** The text `id`, on the page in front or another one (it may have been left while the text was drawn) */
function textNow(id: string): VectorItem | undefined {
  const s = getState();
  const all = [s.doc.items, ...s.pages.filter((p) => p.id !== s.pageId).map((p) => p.doc.items)];
  for (const items of all) {
    const it = items.find((i) => i.id === id);
    if (it) return it.kind === "vector" ? it : undefined;
  }
}

async function renderText(id: string, spec: TextSpec) {
  const tab = getState().tabId; // (another tab may be in front by the time it's drawn)
  let it = textNow(id);
  for (let tries = 0; it; tries++) {
    const now = await rendered(it, spec);
    if (wanted.get(id) !== spec) return; // changed again meanwhile: that one draws it
    const cur = inTab(tab, () => textNow(id));
    // moved or resized while it was drawn: once more, from where it is now
    if (cur && cur !== it && tries < 3) { it = cur; continue; }
    if (!cur) return;
    const next = (o: Item) => (o.id === id ? { ...(o as VectorItem), ...now } : o);
    inTab(tab, () => {
      const s = getState();
      if (s.doc.items.some((i) => i.id === id)) return updateItems([id], next);
      setState({ pages: s.pages.map((p) => (p.id !== s.pageId && p.doc.items.some((i) => i.id === id) ? { ...p, doc: { ...p.doc, items: p.doc.items.map(next) } } : p)), dirty: true });
    });
    return;
  }
}

/** The text shown in a font that isn't picked yet: the text as it was, and as it's shown */
let trying: { id: string; was: VectorItem; shown: Item } | null = null;
let tryNo = 0;
/** Show a text in `font` while the font list is open, without changing it for good (no undo step); null puts it back.
 *  Nothing is put back over a change made meanwhile. */
export async function tryFont(id: string, font: string | null) {
  const no = ++tryNo;
  const swap = (from: Item, to: Item) => {
    const doc = getState().doc;
    if (!doc.items.includes(from)) return false;
    preview({ ...doc, items: doc.items.map((i) => (i === from ? to : i)) });
    return true;
  };
  if (trying && (font === null || trying.id !== id)) {
    swap(trying.shown, trying.was);
    trying = null;
  }
  if (font === null) return;
  const it = trying?.was ?? getState().doc.items.find((i) => i.id === id);
  if (it?.kind !== "vector" || !it.text) return;
  const now = await rendered(it, { ...it.text, font }).catch(() => null);
  // another font, or the list closed, meanwhile
  if (!now || no !== tryNo) return;
  const shown = { ...it, ...now };
  trying = swap(trying?.shown ?? it, shown) ? { id, was: it, shown } : null;
}

/** A text's outlines, settings and name with other settings */
export async function rendered(it: VectorItem, spec: TextSpec): Promise<Pick<VectorItem, "paths" | "text" | "name">> {
  // a turned or skewed text is re-drawn upright and taken back about the same point, so it stays put
  const { rotation: _r, skew: _s, ...plainSpec } = spec;
  const up = uprightText(it);
  const b = unionBox([{ ...it, paths: up.paths }]) ?? itemBox(it);
  const most = plainSpec.maxWidth ? { maxWidth: plainSpec.maxWidth / textStretch(spec) } : {}; // (before it's stretched)
  const flat = keepAnchor(await textToPaths({ ...plainSpec, ...most }, b.minX, b.minY), b, plainSpec);
  // (on a path it lies as the path does)
  const paths = spec.onPath ? flat : bendPaths(flat, up.cx, up.cy, up.m);
  const { rotation, skew } = (!spec.onPath && it.text) || {};
  const text: TextSpec = { ...plainSpec, ...(rotation ? { rotation } : {}), ...(skew ? { skew } : {}) };
  return { paths, text, name: `Text “${spec.content.slice(0, 16)}”` };
}

/**
 * Re-rendered text stays where it was: the top edge holds, and the left edge,
 * center or right edge holds to match its alignment (text on a path follows its curve instead). Text with a largest width
 * holds its middle instead of its top, so a long name that came out smaller sits level with the short ones.
 */
export function keepAnchor(paths: Path[], before: BBox, spec: TextSpec): Path[] {
  if (spec.onPath || !isFinite(before.minX)) return paths;
  const nb = unionBox([{ kind: "vector", id: "", layerId: "", name: "", paths } as VectorItem]);
  if (!nb) return paths;
  const align = spec.align ?? "left";
  // vertical text: the left edge holds (the right one if its columns run right to left), and the top, middle or bottom to match its alignment
  const along = (lo: number, hi: number, nlo: number, nhi: number) => (align === "center" ? (lo + hi) / 2 - (nlo + nhi) / 2 : align === "right" ? hi - nhi : lo - nlo);
  const vert = spec.orientation === "vertical";
  // (columns right to left hold the right edge)
  const dx = vert ? (columnsRightToLeft(spec.content) ? before.maxX - nb.maxX : before.minX - nb.minX) : along(before.minX, before.maxX, nb.minX, nb.maxX);
  const dy = vert ? along(before.minY, before.maxY, nb.minY, nb.maxY) : spec.maxWidth ? (before.minY + before.maxY) / 2 - (nb.minY + nb.maxY) / 2 : before.minY - nb.minY;
  return movePaths(paths, dx, dy);
}

// ---------------------------------------------------------------- QR codes / barcodes

export const BAR_NAMES: Record<BarKind, string> = {
  qr: "QR code", microqr: "Micro QR", datamatrix: "Data Matrix", code128: "Code 128", code39: "Code 39", code93: "Code 93",
  codabar: "Codabar", itf: "Interleaved 2 of 5", ean13: "EAN-13", ean8: "EAN-8", upca: "UPC-A",
};
/** the square codes (modules), as against bars */
export const is2dBarcode = (k: BarKind) => k === "qr" || k === "microqr" || k === "datamatrix";

/** Outline of a barcode with variable-text tokens filled in, top-left at (x, y). */
export function barcodePaths(spec: BarcodeSpec, x: number, y: number) {
  const data = expand(spec.data, getState().doc.vars ?? defaultVars());
  return api.barcodePaths({ ...spec, data, x, y });
}

export const defaultBarcode = (): BarcodeSpec => ({ kind: "qr", data: "https://", module: 1, height: 15, ec: "M", invert: false, quiet: true, x: 0, y: 0 });

export async function addBarcode(spec: BarcodeSpec) {
  const m = getState().machine;
  const x = m ? workArea(m).w / 2 - 15 : 20, y = m ? workArea(m).h / 2 - 15 : 20;
  try {
    const paths = await barcodePaths(spec, x, y);
    const it: VectorItem = { kind: "vector", id: newId(), layerId: layerFor("fill"), name: `${BAR_NAMES[spec.kind]} “${spec.data.slice(0, 20)}”`, paths, barcode: { ...spec, x, y } };
    addItems([it]);
  } catch (e) {
    toast(String(e), "error");
  }
}

export async function editBarcode(id: string, spec: BarcodeSpec) {
  const it = getState().doc.items.find((i) => i.id === id);
  if (!it || it.kind !== "vector") return;
  const b = itemBox(it);
  try {
    const paths = await barcodePaths(spec, b.minX, b.minY);
    updateItems([id], (o) => ({ ...(o as VectorItem), paths, barcode: { ...spec, x: b.minX, y: b.minY }, name: `${BAR_NAMES[spec.kind]} “${spec.data.slice(0, 20)}”` }));
  } catch (e) {
    toast(String(e), "error");
  }
}

// ---------------------------------------------------------------- text on a path

/** The selected text item and the shape it would follow, if the selection is exactly that pair. */
export function textAndGuide(items: Item[] = selectedItems()) {
  if (items.length !== 2) return null;
  const text = items.find((i): i is VectorItem => i.kind === "vector" && !!i.text);
  const shape = items.find((i) => i !== text);
  if (!text || !shape || shape.kind !== "vector" || !shape.paths.length) return null;
  return { text, shape };
}

/** Lay the selected text along the other selected shape, which goes along inside the text (pathText.ts). */
export async function putTextOnPath() {
  const pair = textAndGuide();
  if (!pair) return toast(tr("Select one text item and the shape it should follow."), "error");
  const { text } = pair;
  if (heldBack([pair.shape.id])) return;
  // a line of many points (drawn by hand, traced) first gets curves through it: a handle on every point is no use
  const drawn = pair.shape.paths, dense = drawn.some((p) => !p.nodes && p.pts.length > 24);
  const curved = dense && !pair.shape.text ? await api.fitCurves(drawn, 0.1, 50).catch(() => drawn) : drawn;
  const now = textAndGuide();
  if (now?.text !== text || now.shape !== pair.shape) return; // changed meanwhile
  const shape = easyPath(curved === drawn ? pair.shape : { ...pair.shape, paths: curved });
  const spec: TextSpec = { ...text.text!, onPath: { guide: guideOf(shape), offset: 0, spacing: 0, lift: 0, flip: false, shape: keptShape(shape) } };
  await swapText(text, spec, [shape.id], isPathText(text) ? oldShape(text) : []);
}

/** Back to straight text, at the top-left of where it was. Its path is an object of its own again, unless `keep` is off. */
export async function takeTextOffPath(id: string, keep = true) {
  const it = getState().doc.items.find((i) => i.id === id);
  if (!isPathText(it)) return;
  const { onPath, ...spec } = it.text;
  await swapText(it, spec, onPath.shown ? [onPath.shown] : [], keep ? oldShape(it) : []);
}

/** The shape a text hides, to go back in the design (none for a text put on a path before they were kept) */
const oldShape = (it: PathText) => (it.text.onPath.shape ? [pathItem(it, newId(), getState().doc)] : []);

/** Change a text's settings, and take objects out of the design or put some in before it, as one step to undo. */
async function swapText(it: VectorItem, spec: TextSpec, out: string[], add: VectorItem[]) {
  try {
    const now = await rendered(it, spec);
    const { doc } = getState();
    commit({ ...doc, items: doc.items.flatMap((o) => (o.id === it.id ? [...add, { ...(o as VectorItem), ...now }] : out.includes(o.id) ? [] : [o])) }, { selection: [it.id], tool: "select" });
  } catch (e) {
    toast(String(e), "error");
  }
}

/** Put a text's path in the design to be edited; the text follows it, and it's hidden again when something else is selected. */
/** Its path is in the design to be changed, by its nodes first (the user, 2026-12-27); Esc goes on to moving and resizing it. */
export function editTextPath(id: string) {
  const { doc, inGroup } = getState();
  const it = doc.items.find((i) => i.id === id);
  if (!isPathText(it) || it.text.onPath.shown) return;
  void lettersFor(it); // so the text follows as soon as it can
  const path = easyPath(pathItem(it, newId(), doc), false);
  const text: VectorItem = { ...it, text: { ...it.text, onPath: { ...it.text.onPath, shape: path, shown: path.id } } };
  // not a step to undo: nothing has changed yet
  setState({ doc: { ...doc, items: doc.items.flatMap((i) => (i.id === id ? [text, path] : [i])) }, selection: [path.id], tool: path.text || unitOf(path, inGroup) ? "select" : "node", nodeSel: [] });
}

/** The letters of the texts whose paths are being edited, by what they depend on (null while they're being made) */
const letters = new Map<string, Glyph[] | null>();
const lettersKey = ({ text: s }: PathText) => JSON.stringify([expand(s.content, getState().doc.vars ?? defaultVars()), s.font, s.size, s.bold, s.italic]);
async function lettersFor(it: PathText) {
  const key = lettersKey(it);
  if (letters.has(key)) return;
  if (letters.size > 20) letters.clear();
  letters.set(key, null);
  letters.set(key, await glyphsFor({ ...it.text, content: expand(it.text.content, getState().doc.vars ?? defaultVars()) }).catch(() => []));
  seen = null;
  follow(); // what waited for them
}

// texts follow their paths, whatever changes them
let seen: [Doc, string[]] | null = null;
function follow() {
  const { doc, selection, tool } = getState();
  if (seen?.[0] === doc && seen[1] === selection) return;
  seen = [doc, selection];
  const next = followPaths(doc, selection, (it) => {
    void lettersFor(it);
    return letters.get(lettersKey(it)) ?? null;
  });
  // a path that's put away takes node editing with it: a click on the text shouldn't show the letters' nodes
  const away = isNodeTool(tool) && shownPaths(doc).size > shownPaths(next).size;
  if (next !== doc) setState({ doc: next, ...(away ? { tool: "select", nodeSel: [] } : {}) });
}
subscribeStore(follow);

// a text picked to type in sets the look of the next new one (the user, 2026-12-21, #122)
let editing: string | null = null;
subscribeStore(() => {
  const id = getState().textEditId ?? null;
  if (id === editing) return;
  editing = id;
  const it = id ? getState().doc.items.find((i) => i.id === id) : undefined;
  if (it?.kind === "vector" && it.text) rememberTextLook(it.text);
});
