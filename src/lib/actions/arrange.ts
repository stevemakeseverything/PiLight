// Arranging and design tools: clipboard, align, flip, rotate, trace, groups, weld / offset, arrays, shapes.
import { suits } from "../crystal";
import { heldBack } from "../settle";
import { cameFrom } from "../sketch";
import { t as tr } from "../i18n";
import { pageArea, workArea } from "../workArea";
import { fmtLen } from "../units";
import { api } from "../api";
import { t } from "../i18n";
import { imageToWorld, itemBox, mapItem, rotateAbout, scaleAbout, translate, unionBox, shapePaths } from "../geom";
import { anchorPoint } from "../anchor";
import { addItems, commit, finishEdit, getState, layerFor, layerName, makeLayer, newId, selectItems, selectedItems, setState, toast, updateItems } from "../store";
import { isPathText } from "../pathText";
import { barcodePaths, lastTextLook, rendered, takeTextOffPath, textToPaths } from "./text";
import { countOn, hasTokens } from "../variableText";
import { alongPathPlacements, type AlongPath } from "../textPath";
import type { ImageItem, Item, Layer, Path, ShapeSpec, VectorItem, Pt } from "../types";
import { freeLayerColor, normColor } from "../layerColors";
import { autoGroupId, freshGroups, isIn, noGroups, objectsOf, pathTo, popGroup, pushGroup, takeOut, unitOf } from "../groups";
import { canCutShapes, cutShapesInDoc } from "../cutShapes";
import { getPrefs } from "../prefs";
import { imageCache, pasteArt } from "./importing";

// ---------------------------------------------------------------- arrange

export function deleteSelection() {
  const sel = new Set(getState().selection);
  if (!sel.size) return;
  // the path of a text, put out to be edited: without it the text is straight again
  const onIt = getState().doc.items.find((i) => isPathText(i) && !!i.text.onPath.shown && sel.has(i.text.onPath.shown));
  if (onIt) return void takeTextOffPath(onIt.id, false);
  commit({ ...getState().doc, items: getState().doc.items.filter((i) => !sel.has(i.id)) }, { selection: [] });
}

function cloneWithNewGroups(items: Item[], dx: number, dy: number): Item[] {
  return freshGroups(items.map((it) => ({ ...translate(structuredClone(takeOut(it)), dx, dy), id: newId() }) as Item));
}

export function duplicateSelection() {
  const offset = getPrefs().duplicateInPlace ? 0 : 5;
  const items = cloneWithNewGroups(selectedItems(), offset, offset);
  if (items.length) addItems(items);
}

let clipboard: Item[] = [];
/** Snapshot at original copy/cut coordinates for Paste in Place (Ctrl+Shift+V). */
let clipOrigin: Item[] = [];
/** The layers what's in the clipboard was on */
let clipLayers: Layer[] = [];

/** Put the selected objects on another layer. */
/** Pictures belong on Image layers; shapes and text on any other kind. */
export const fitsLayer = (it: Item, l: Layer) => suits(it, l.mode);

/** Move the selected objects that suit the layer onto it (others stay put). */
export function moveSelectionToLayer(layerId: string) {
  const st = getState();
  const l = st.doc.layers.find((x) => x.id === layerId);
  if (!l) return;
  const ids = new Set(st.doc.items.filter((it) => st.selection.includes(it.id) && fitsLayer(it, l)).map((it) => it.id));
  if (!ids.size) return;
  commit({ ...st.doc, items: st.doc.items.map((it) => (ids.has(it.id) ? { ...it, layerId } : it)) }, { activeLayerId: layerId });
}
export function copySelection() {
  const picked = selectedItems();
  if (!picked.length) return;
  clipboard = picked.map((i) => structuredClone(takeOut(i)));
  clipOrigin = clipboard.map((i) => structuredClone(i));
  const on = new Set(clipboard.map((i) => i.layerId));
  clipLayers = getState().doc.layers.filter((l) => on.has(l.id));
  lastPaste = null;
  if (clipboard.length) api.clipboardMark().catch(() => {});
}
/** Paste: what another app copied since (Illustrator, Inkscape, images, or plain text; PiLight#257), else what was copied here. */
export async function paste(at: Pt | null = pointer(), e?: ClipboardEvent) {
  // Read DOM clipboard text synchronously before any `await` (WebKitGTK clears ClipboardEvent.clipboardData after yielding)
  const plainFromEvent = e?.clipboardData?.getData("text/plain")?.replace(/\r\n/g, "\n").trim() ?? "";
  const art = await api.clipboardArt().catch(() => []);
  const graphics = art.filter((a) => a.kind !== "txt");
  const txtEntry = art.find((a) => a.kind === "txt");
  if (graphics.length && (await pasteArt(graphics, at))) return;
  if (txtEntry) {
    try {
      const text = (await api.readText(txtEntry.path)).replace(/\r\n/g, "\n").trim();
      if (text) {
        await pasteExternalText(text, at);
        return;
      }
    } finally {
      api.clipboardDone().catch(() => {});
    }
  }
  if (clipboard.length) { pasteClipboard(at); return; }
  if (plainFromEvent) {
    await pasteExternalText(plainFromEvent, at);
    return;
  }
  toast(t("There's no drawing, image or text to paste. Copy something first, here or in another app."));
}
/** The copied layers in the design being pasted into, another tab's or page's (PiLight#225): the same one, else one of its
 *  color and type, which keeps its own settings there, else it comes along with its settings. */
function layersHere(items: Item[]): { items: Item[]; layers: Layer[] } {
  let { layers } = getState().doc;
  const to = new Map<string, string>();
  for (const l of clipLayers) {
    if (layers.some((x) => x.id === l.id)) continue;
    let on = layers.find((x) => normColor(x.color) === normColor(l.color) && x.mode === l.mode && !x.hidden && !x.locked);
    if (!on) {
      const { id: _id, name, ...settings } = structuredClone(l), n = layers.length;
      // "Layer 02" there can be another one here: a name of your own stays
      const taken = layers.some((x) => x.name === name) && Array.from({ length: 100 }, (_, i) => layerName(i)).includes(name);
      // (a new color for it isn't one the others bring)
      on = makeLayer(n, { ...settings, ...(taken ? {} : { name }), color: freeLayerColor([...layers, ...clipLayers.filter((x) => x !== l)], l.color) });
      layers = [...layers, on];
    }
    to.set(l.id, on.id);
  }
  return { layers, items: to.size ? items.map((i) => (to.has(i.layerId) ? { ...i, layerId: to.get(i.layerId)! } : i)) : items };
}
/** Where the pointer is on the design, for Paste; null when it isn't over it. Set by the canvas. */
let pointer: () => Pt | null = () => null;
export const setPastePointer = (f: () => Pt | null) => { pointer = f; };
/** The last paste at the pointer: where, how many went there, and one of its objects */
let lastPaste: { at: Pt; n: number; id: string } | null = null;
export function cutSelection() {
  copySelection();
  deleteSelection();
}
/** Paste with the middle at the pointer (the user, 2026-12-27), or at `at`, where a right-click was; away from the design
 *  (the Edit menu, the toolbar), a little below and to the right of the last one. */
export function pasteClipboard(at: Pt | null = pointer()) {
  if (!clipboard.length) return;
  const b = at && unionBox(clipboard);
  let dx = 10, dy = 10, n = 0;
  if (at && b) {
    // again without moving the pointer: beside the last one, not hidden exactly on top of it
    const l = lastPaste;
    if (l && Math.hypot(l.at.x - at.x, l.at.y - at.y) < 0.5) n = l.n + (getState().doc.items.some((i) => i.id === l.id) ? 1 : 0);
    dx = at.x - (b.minX + b.maxX) / 2 + 5 * n;
    dy = at.y - (b.minY + b.maxY) / 2 + 5 * n;
  }
  const { items, layers } = layersHere(cloneWithNewGroups(clipboard, dx, dy));
  lastPaste = at && b ? { at, n, id: items[0].id } : null;
  clipboard = items.map((i) => structuredClone(i));
  clipLayers = layers.filter((l) => items.some((i) => i.layerId === l.id));
  addItems(items, layers);
}

async function pasteExternalText(content: string, at: Pt | null) {
  const spec = { content, ...lastTextLook() };
  const paths = await textToPaths(spec, 0, 0);
  if (!paths.length) return toast(tr("Couldn't draw the pasted text."), "error");
  const bed = workArea(getState().machine);
  const target = at ?? { x: bed.w / 2, y: bed.h / 2 };
  const raw: VectorItem = { kind: "vector", id: newId(), layerId: layerFor("fill"), name: `Text “${content.slice(0, 16)}”`, paths, text: spec };
  const b = unionBox([raw]);
  const placed = b ? translate(raw, target.x - (b.minX + b.maxX) / 2, target.y - (b.minY + b.maxY) / 2) : raw;
  addItems([placed]);
  toast(tr("Pasted text"));
}

/** Paste at the exact original coordinates where the items were copied or cut (Ctrl+Shift+V). */
export function pasteInPlace() {
  if (!clipOrigin.length) return;
  const { items, layers } = layersHere(cloneWithNewGroups(clipOrigin, 0, 0));
  addItems(items, layers);
}

export function align(how: string) {
  const items = selectedItems();
  const m = getState().machine;
  if (!items.length) return;
  const all = unionBox(items)!;
  const objects = objectsOf(items);
  // centers line up on the first object selected, which stays where it is (PiLight#183); edges on the whole selection's
  const first = objects.find((o) => o.some((it) => it.id === getState().selection[0])) ?? objects[0];
  const target = how === "centerBed" && m ? { minX: 0, minY: 0, maxX: workArea(m).w, maxY: workArea(m).h }
    : how === "alignCenter" || how === "alignHCenter" || how === "alignVCenter" ? unionBox(first)! : all;
  // a group moves as one object, by its own outline: nothing inside it is aligned on its own
  const delta = new Map<string, [number, number]>();
  for (const obj of objects) {
    const b = how === "centerBed" ? all : unionBox(obj)!;
    let dx = 0, dy = 0;
    if (how === "alignLeft") dx = target.minX - b.minX;
    if (how === "alignRight") dx = target.maxX - b.maxX;
    if (how === "alignHCenter" || how === "alignCenter" || how === "centerBed") dx = (target.minX + target.maxX) / 2 - (b.minX + b.maxX) / 2;
    if (how === "alignTop") dy = target.minY - b.minY;
    if (how === "alignBottom") dy = target.maxY - b.maxY;
    if (how === "alignVCenter" || how === "alignCenter" || how === "centerBed") dy = (target.minY + target.maxY) / 2 - (b.minY + b.maxY) / 2;
    for (const it of obj) delta.set(it.id, [dx, dy]);
  }
  const moved = getState().doc.items.map((it) => {
    const d = delta.get(it.id);
    return d ? translate(it, d[0], d[1]) : it;
  });
  commit({ ...getState().doc, items: moved });
}

/** Move the selection (as one block) so its point at (fx, fy) — 0 / 0.5 / 1 across and down — lands on the
 *  same point of the work area; null keeps that axis where it is (Move to Left keeps the height). */
export function moveSelectionTo(fx: number | null, fy: number | null) {
  const items = selectedItems();
  const m = getState().machine;
  const b = unionBox(items);
  if (!b || !m) return;
  const a = pageArea(m, getState().doc);
  const dx = fx === null ? 0 : a.x + fx * a.w - (b.minX + fx * (b.maxX - b.minX));
  const dy = fy === null ? 0 : a.y + fy * a.h - (b.minY + fy * (b.maxY - b.minY));
  updateItems(items.map((i) => i.id), (it) => translate(it, dx, dy));
}

/** Move the selection's center to where the laser head is (known once connected). */
export function moveSelectionToLaser() {
  const s = getState();
  const b = unionBox(selectedItems());
  if (!b) return;
  if (!s.connected || !s.status?.hasPos) return toast(tr("Connect to the laser first, so PiLight knows where the head is."), "error");
  const dx = s.status.x - (b.minX + b.maxX) / 2, dy = s.status.y - (b.minY + b.maxY) / 2;
  updateItems(s.selection, (it) => translate(it, dx, dy));
}

export function flip(horizontal: boolean) {
  const items = selectedItems();
  const b = unionBox(items);
  if (!b) return;
  const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
  updateItems(items.map((i) => i.id), (it) =>
    mapItem(it, (p) => (horizontal ? { x: 2 * cx - p.x, y: p.y } : { x: p.x, y: 2 * cy - p.y })),
  );
}

export function rotateSelection(deg: number) {
  const items = selectedItems();
  const b = unionBox(items);
  if (!b) return;
  const c = anchorPoint(items, b); // about the anchor (the Position & Size grid), not the middle
  updateItems(items.map((i) => i.id), (it) => rotateAbout(it, c.x, c.y, deg));
}

/** `simple`: smooth, with few nodes; else as exact as the picture tells. */
export async function traceSelection(simple = true, centerline = false) {
  const st = getState();
  const imgs = selectedItems().filter((i): i is ImageItem => i.kind === "image" && !i.crystal);
  if (!imgs.length) return toast(tr("Select a bitmap image to trace."), "error");
  const raws: Path[][] = [];
  for (const im of imgs) {
    // centerline: one line down the middle of each stroke (branches under 1 mm are dropped)
    let raw = centerline
      ? await api.traceCenterline(im.imageId, im.x, im.y, im.w, im.h, 0.5, 1)
      : await api.traceImage(im.imageId, im.x, im.y, im.w, im.h, !simple);
    if (centerline) {
      // tolerance ≈ one source pixel, so curves follow the picture but not its staircase
      const info = imageCache.get(im.imageId)?.el;
      const px = info?.naturalWidth ? im.w / info.naturalWidth : 0.1;
      raw = await api.fitCurves(raw, Math.min(0.25, Math.max(0.02, px)), 50);
    }
    raws.push(raw);
  }
  const made: Item[] = [];
  const trace = (im: ImageItem, raw: Path[]) => {
    // the tracer works in the unrotated picture; place outlines where the image actually is
    const toWorld = imageToWorld(im);
    const traced: Item = { kind: "vector", id: newId(), layerId: layerFor("line"), name: `${centerline ? "Centerline" : "Trace"} of ${im.name}`, paths: raw };
    made.push(im.rotation || im.skew || im.flipX || im.flipY ? mapItem(traced, toWorld) : traced);
  };
  if (!finishEdit(st, imgs, () => { imgs.forEach((im, i) => trace(im, raws[i])); addItems(made); })) return;
  const n = made.reduce((t, m) => t + (m.kind === "vector" ? m.paths.length : 0), 0);
  toast(centerline ? tr("Traced {n} center lines — put them on a line layer to engrave each stroke once.", { n: String(n) }) : tr("Traced {n} outlines", { n: String(n) }));
}

// ---------------------------------------------------------------- design tools

/** Expand a set of ids to include every member of any group they belong to. */
export function withGroups(ids: string[], items = getState().doc.items, inside = getState().inGroup): string[] {
  const want = new Set(ids);
  const groups = new Set(items.filter((i) => want.has(i.id)).map((i) => unitOf(i, inside)));
  groups.delete(undefined);
  return items.filter((i) => want.has(i.id) || groups.has(unitOf(i, inside))).map((i) => i.id);
}

/** The one group that's selected, and nothing else; null otherwise. */
export function selectedGroup(): string | null {
  const objs = objectsOf(selectedItems());
  return (objs.length === 1 && unitOf(objs[0][0])) || null;
}

/** Edit inside a group: its parts are picked and changed one by one. `part`: what was double-clicked, to select. */
export function enterGroup(gid = selectedGroup(), part?: string) {
  if (!gid) return toast(t("Select one group to enter it."));
  selectItems(part ? withGroups([part], getState().doc.items, gid) : [], { inGroup: gid, nodeSel: [], tool: "select", view: "design" });
}

/** Back out of the group being edited, one level, with that group selected. */
export function exitGroup() {
  const { inGroup: gid, doc } = getState();
  if (!gid) return toast(t("You aren't editing inside a group."));
  selectItems(doc.items.filter((i) => isIn(i, gid)).map((i) => i.id), { inGroup: pathTo(doc.items, gid).at(-2) ?? null, nodeSel: [], tool: "select", textEditId: null });
}

/** Change what's selected together with the rest of its groups: with one layer hidden, or only one layer's objects
 *  selected, a group would otherwise be torn in two (a box's parts lost their names, the user, 2026-12-27). */
function updateWhole(f: (it: Item) => Item) {
  const { doc, selection } = getState(), ids = withGroups(selection), set = new Set(ids);
  commit({ ...doc, items: doc.items.map((it) => (set.has(it.id) ? f(it) : it)) }, { selection: ids });
}

export function groupSelection() {
  // a group counts as one object: grouping a lone group again would only wrap it
  if (objectsOf(selectedItems()).length < 2) return toast(tr("Select two or more objects to group."));
  const gid = newId("g");
  updateWhole((it) => pushGroup(it, gid));
}

export function ungroupSelection() {
  // one level at a time: a group inside the group comes back as a group
  updateWhole((it) => popGroup(it));
}

export function distribute(horizontal: boolean) {
  // a group is one object, spaced by its own outline
  const objs = objectsOf(selectedItems());
  if (objs.length < 3) return toast(tr("Select three or more objects to distribute."));
  const boxes = objs.map((obj) => ({ obj, b: unionBox(obj)! }));
  const key = (b: ReturnType<typeof itemBox>) => (horizontal ? (b.minX + b.maxX) / 2 : (b.minY + b.maxY) / 2);
  boxes.sort((a, c) => key(a.b) - key(c.b));
  const first = key(boxes[0].b), last = key(boxes[boxes.length - 1].b);
  const step = (last - first) / (boxes.length - 1);
  const moves = new Map(boxes.flatMap(({ obj, b }, i) => obj.map((it) => [it.id, first + i * step - key(b)] as const)));
  commit({
    ...getState().doc,
    items: getState().doc.items.map((it) => {
      const d = moves.get(it.id);
      return d == null ? it : translate(it, horizontal ? d : 0, horizontal ? 0 : d);
    }),
  });
}

const OP_NAMES = { union: "Weld", subtract: "Subtract", intersect: "Intersect", exclude: "Exclude" } as const;

/** Which objects count as one for these tools: a group does (a pattern made of many parts), unless it's all that's selected. */
function boolGroups(items: VectorItem[]): number[] {
  const units = items.map((i) => unitOf(i) ?? i.id);
  const names = [...new Set(units)];
  return names.length > 1 ? units.map((u) => names.indexOf(u)) : items.map((_, i) => i);
}

let boolSeq = 0;
/** Work out a Weld / Subtract / Intersect / Exclude result for the selection and show it, without changing anything. */
export async function previewBoolean(op: keyof typeof OP_NAMES) {
  const seq = ++boolSeq;
  const s = getState();
  const items = s.selection.map((id) => s.doc.items.find((i) => i.id === id)).filter((i): i is VectorItem => i?.kind === "vector");
  if (items.length < 2) return setState({ boolPreview: null });
  try {
    const paths = await api.booleanOp(items.map((i) => i.paths), op, boolGroups(items));
    if (seq === boolSeq) setState({ boolPreview: { ids: items.map((i) => i.id), paths } });
  } catch {
    if (seq === boolSeq) setState({ boolPreview: null });
  }
}
export function clearBooleanPreview() {
  boolSeq++;
  if (getState().boolPreview) setState({ boolPreview: null });
}

export async function booleanSelection(op: keyof typeof OP_NAMES) {
  clearBooleanPreview();
  const s = getState();
  // keep click order so "subtract" removes later picks from the first one
  const items = s.selection.map((id) => s.doc.items.find((i) => i.id === id)).filter((i): i is VectorItem => i?.kind === "vector");
  if (items.length < 2) return toast(tr("{v} needs two or more closed vector shapes selected.", { v: String(OP_NAMES[op]) }));
  const groups = boolGroups(items), count = new Set(groups).size;
  const area = (i: VectorItem) => i.paths.some((p) => p.closed);
  // open lines take nothing away: they'd only be gone
  if (op === "subtract" && !items.some((i, n) => groups[n] !== groups[0] && area(i))) return toast(tr("Only closed shapes can be subtracted. To keep the parts of open lines inside a shape, use Intersect."), "error");
  try {
    const paths = await api.booleanOp(items.map((i) => i.paths), op, groups);
    if (!paths.length) return toast(op === "intersect" && count > 2 ? tr("Nothing is inside all {n} of these. If some of them make up one pattern, group those first, then use Intersect again.", { n: String(count) }) : tr("The result is empty — the shapes don't overlap that way."), "error");
    // only lines left: they stay on the lines' layer
    const from = paths.every((p) => !p.closed) ? items.find((i) => i.paths.some((p) => !p.closed)) ?? items[0] : items[0];
    const it: VectorItem = cameFrom({ kind: "vector", id: newId(), layerId: from.layerId, name: `${OP_NAMES[op]} result`, paths }, items.map((i) => i.id));
    const remove = new Set(items.map((i) => i.id));
    finishEdit(s, items, () => {
      const doc = getState().doc;
      commit({ ...doc, items: [...doc.items.filter((i) => !remove.has(i.id)), it] }, { selection: [it.id] });
    });
  } catch (e) {
    toast(String(e), "error");
  }
}

export { canCutShapes };

export async function cutShapesSelection() {
  clearBooleanPreview();
  const s = getState();
  const items = s.selection.map((id) => s.doc.items.find((i) => i.id === id)).filter((i): i is VectorItem => i?.kind === "vector");
  try {
    const res = await cutShapesInDoc(s.doc, s.selection);
    if ("error" in res) return toast(res.error, "error");
    let kept = true;
    const done = finishEdit(s, items, () => { kept = commit(res.doc, { selection: res.selection }); });
    if (!done || !kept) return;
    toast(tr("Cut into {n} pieces.", { n: String(res.pieces) }));
  } catch (e) {
    toast(String(e), "error");
  }
}

/** What the Offset form asks for (OffsetDialog.tsx). */
export interface Offset {
  /** mm */
  distance: number;
  direction: "out" | "in" | "both";
  corners: "round" | "bevel" | "sharp";
  /** leave out holes and objects inside others */
  outerOnly: boolean;
  keep: boolean;
}

const runOffset = (items: VectorItem[], o: Offset) =>
  api.offsetItems(items.map((i) => i.paths), { distance: o.distance, outward: o.direction !== "in", inward: o.direction !== "out", corners: o.corners, outerOnly: o.outerOnly });

/** Show what Offset would make, without changing anything; says what came of it (null: overtaken by a newer one). */
export async function previewOffset(o: Offset): Promise<{ out: boolean; in: boolean; hasInner: boolean } | null> {
  const seq = ++boolSeq;
  const items = selectedItems().filter((i): i is VectorItem => i.kind === "vector");
  const r = items.length ? await runOffset(items, o).catch(() => null) : null;
  if (seq !== boolSeq) return null;
  const paths = r ? r.items.flatMap((i) => [...i.outward, ...i.inward]) : [];
  // the originals fade only where they'd go
  setState({ boolPreview: paths.length ? { ids: items.map((i) => i.id), paths, lines: true, keep: o.keep } : null });
  return r && { out: r.items.some((i) => i.outward.length), in: r.items.some((i) => i.inward.length), hasInner: r.hasInner };
}

export async function offsetSelection(o: Offset) {
  clearBooleanPreview();
  const s = getState();
  const items = selectedItems().filter((i): i is VectorItem => i.kind === "vector");
  if (!items.length) return toast(tr("Select shapes or lines to offset."));
  if (!o.keep && heldBack(items.map((i) => i.id))) return;
  try {
    const r = await runOffset(items, o);
    const by = fmtLen(o.distance, s.units);
    const made: VectorItem[] = items.flatMap((it, i) =>
      ([["outset", r.items[i].outward], ["inset", r.items[i].inward]] as const)
        .filter(([, paths]) => paths.length)
        .map(([what, paths]): VectorItem => ({ kind: "vector", id: newId(), layerId: it.layerId, name: `${it.name} ${what} ${by}`, paths })));
    if (!made.length) return toast(o.direction === "out" ? tr("Select shapes or lines to offset.") : tr("Nothing left — the inset is larger than the shape."), "error");
    const remove = o.keep ? new Set<string>() : new Set(items.map((i) => i.id));
    finishEdit(s, items, () => {
      const doc = getState().doc;
      commit({ ...doc, items: [...doc.items.filter((i) => !remove.has(i.id)), ...made] }, { selection: made.map((m) => m.id) });
    });
  } catch (e) {
    toast(String(e), "error");
  }
}

/** Give each copy of a multi-object selection its own group so copies move as units. */
function asCopy(items: Item[], f: (it: Item) => Item): Item[] {
  const copies = freshGroups(items.map((it) => ({ ...f(takeOut(it)), id: newId() }) as Item));
  // already one group (nested groups inside it are kept): leave it; several loose objects: group them
  const one = copies.length > 1 && copies.every((c) => c.groupId && c.groupId === copies[0].groupId);
  if (copies.length < 2 || one) return copies.length < 2 ? copies.map(noGroups) : copies;
  const gid = newId("g");
  return copies.map((c) => pushGroup(c, gid));
}

export interface GridOpts {
  /** +1 = right (default), -1 = left */
  dirX?: 1 | -1;
  /** +1 = down (default), -1 = up */
  dirY?: 1 | -1;
  /** mirror alternate columns horizontally (odd c) */
  mirrorX?: boolean;
  /** mirror alternate rows vertically (odd r) */
  mirrorY?: boolean;
  /** stagger alternate rows by half a column pitch, or alternate columns by half a row pitch */
  shiftHalf?: "none" | "row" | "col";
}

/** Copies for a grid array (the selection itself is the first cell). */
export function gridCopies(items: Item[], cols: number, rows: number, gapX: number, gapY: number, opts?: GridOpts): Item[] {
  const b = unionBox(items);
  if (!b) return [];
  const w = b.maxX - b.minX, h = b.maxY - b.minY;
  const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
  const dirX = opts?.dirX ?? 1;
  const dirY = opts?.dirY ?? 1;
  const stepX = (w + gapX) * dirX;
  const stepY = (h + gapY) * dirY;
  const shiftHalf = opts?.shiftHalf ?? "none";
  const out: Item[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (!r && !c) continue;
      const sx = opts?.mirrorX && c % 2 === 1 ? -1 : 1;
      const sy = opts?.mirrorY && r % 2 === 1 ? -1 : 1;
      const dx = c * stepX + (shiftHalf === "row" && r % 2 === 1 ? 0.5 * stepX : 0);
      const dy = r * stepY + (shiftHalf === "col" && c % 2 === 1 ? 0.5 * stepY : 0);
      out.push(
        ...asCopy(items, (it) => {
          const m = sx < 0 || sy < 0 ? scaleAbout(it, cx, cy, sx, sy) : it;
          return translate(m, dx, dy);
        }),
      );
    }
  }
  return out;
}

/** Text for copy `copyIndex` (from 1) of an array: its tokens count on from the original's (`{n:4}` → `{n+3:4}`), so they stay
 *  right from job to job; without any, the last number in it goes up ("A-001" → "A-002"). */
export function incrementArrayValue(content: string, copyIndex: number, step: number): string {
  const delta = copyIndex * step;
  if (hasTokens(content)) return countOn(content, delta);
  const m = content.match(/^(.*?)(\d+)(\D*)$/s);
  if (!m) return content;
  const [, pre, digits, post] = m;
  const next = parseInt(digits, 10) + delta, width = digits.startsWith("0") ? digits.length : 0;
  return `${pre}${next < 0 ? "-" : ""}${String(Math.abs(next)).padStart(width, "0")}${post}`;
}

/** An array's copies (`perCell` objects each) with their texts and barcodes numbered on. */
export async function numberedCopies(copies: Item[], step: number, perCell: number): Promise<Item[]> {
  return Promise.all(copies.map(async (it, i) => {
    if (it.kind !== "vector" || !(it.text || it.barcode)) return it;
    const cell = Math.floor(i / perCell) + 1;
    if (it.text) {
      const content = incrementArrayValue(it.text.content, cell, step);
      return content === it.text.content ? it : { ...it, ...(await rendered(it, { ...it.text, content })) };
    }
    const data = incrementArrayValue(it.barcode!.data, cell, step);
    if (data === it.barcode!.data) return it;
    const b = itemBox(it), barcode = { ...it.barcode!, data, x: b.minX, y: b.minY };
    return { ...it, barcode, paths: await barcodePaths(barcode, b.minX, b.minY), name: `${it.name.split(" “")[0]} “${data.slice(0, 20)}”` };
  }));
}

export interface CircularOpts {
  count: number;
  /** center of the ring, mm */
  cx: number;
  cy: number;
  /** angle to fill, degrees: 360 = evenly round the full circle, less = an arc including both ends */
  span: number;
  clockwise: boolean;
  /** turn each copy to keep facing the center (spokes); otherwise copies keep their orientation */
  rotateCopies: boolean;
}

/** Default ring center: directly below the selection, so the original sits at 12 o'clock. */
export function defaultRingCentre(items: Item[], radius: number) {
  const b = unionBox(items)!;
  return { cx: (b.minX + b.maxX) / 2, cy: (b.minY + b.maxY) / 2 + radius };
}

/** Copies for a circular array (the selection itself is the first position). */
export function circularCopies(items: Item[], o: CircularOpts): Item[] {
  const b = unionBox(items);
  if (!b || o.count < 2) return [];
  const sx = (b.minX + b.maxX) / 2, sy = (b.minY + b.maxY) / 2;
  const full = o.span >= 360 - 1e-9;
  const step = (full ? 360 / o.count : o.span / (o.count - 1)) * (o.clockwise ? 1 : -1);
  const out: Item[] = [];
  for (let k = 1; k < o.count; k++) {
    const deg = step * k;
    if (o.rotateCopies) {
      out.push(...asCopy(items, (it) => rotateAbout(it, o.cx, o.cy, deg)));
    } else {
      const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
      const nx = o.cx + (sx - o.cx) * c - (sy - o.cy) * s, ny = o.cy + (sx - o.cx) * s + (sy - o.cy) * c;
      out.push(...asCopy(items, (it) => translate(it, nx - sx, ny - sy)));
    }
  }
  return out;
}

/**
 * Copies along a path: the last item picked is the guide; the rest are copied
 * so their center sits on it, evenly spaced (and turned to follow it, if asked).
 */
export function pathGuide(items: Item[], selection: string[]): { guide: Path; objects: Item[] } | null {
  if (items.length < 2) return null;
  const lastId = [...selection].reverse().find((id) => items.some((i) => i.id === id));
  const g = items.find((i) => i.id === lastId);
  if (!g || g.kind !== "vector" || !g.paths.length) return null;
  const guide = g.paths.reduce((a, b) => (pathLen(b) > pathLen(a) ? b : a));
  return { guide, objects: items.filter((i) => i.id !== g.id && !(unitOf(g) && unitOf(i) === unitOf(g))) };
}
const pathLen = (p: Path) => p.pts.reduce((t, q, i) => (i ? t + Math.hypot(q.x - p.pts[i - 1].x, q.y - p.pts[i - 1].y) : 0), 0) + (p.closed && p.pts.length > 1 ? Math.hypot(p.pts[0].x - p.pts[p.pts.length - 1].x, p.pts[0].y - p.pts[p.pts.length - 1].y) : 0);

export function alongPathCopies(objects: Item[], guide: Path, o: AlongPath): Item[] {
  const b = unionBox(objects);
  if (!b) return [];
  const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
  return alongPathPlacements(guide, o).flatMap((p) =>
    asCopy(objects, (it) => translate(p.deg ? rotateAbout(it, cx, cy, p.deg) : it, p.x - cx, p.y - cy)),
  );
}

/** Add array copies to the design and select the whole set. */
/** Add an array's copies. `group` puts them in one group (the user, 2026-12-12): "all" with the originals, which are
 *  the array's first place; "copies" without them (along a path the original stays off to the side). */
export function commitCopies(copies: Item[], group?: "all" | "copies", originals: Item[] = []) {
  if (!copies.length) return;
  const s = getState();
  let items = s.doc.items;
  const withOriginals = group === "all";
  if (group && objectsOf(withOriginals ? [...originals, ...copies] : copies).length > 1) {
    const gid = autoGroupId();
    if (withOriginals) {
      // several loose objects: one group inside, as each copy has, so Ungroup gives equal places
      const own = objectsOf(originals).length > 1 ? newId("g") : null;
      const ids = new Set(originals.map((i) => i.id));
      items = items.map((it) => (ids.has(it.id) ? pushGroup(own ? pushGroup(it, own) : it, gid) : it));
    }
    copies = copies.map((c) => pushGroup(c, gid));
  }
  commit({ ...s.doc, items: [...items, ...copies] }, { selection: [...s.selection, ...copies.map((m) => m.id)], ghosts: [] });
  toast(tr("Added {length} cop{v}.", { length: String(copies.length), v: String(copies.length === 1 ? "y" : "ies") }));
}

export function gridArray(cols: number, rows: number, gapX: number, gapY: number) {
  const items = selectedItems();
  if (!items.length) return toast(tr("Select something to array."));
  commitCopies(gridCopies(items, cols, rows, gapX, gapY));
}

export function updateShape(id: string, patch: Partial<ShapeSpec>) {
  updateItems([id], (it) => {
    if (it.kind !== "vector" || !it.shape) return it;
    const shape = { ...it.shape, ...patch };
    // one radius for all corners replaces the single ones; with another number of sides they'd be other corners
    if (patch.radius !== undefined || (patch.sides !== undefined && patch.sides !== it.shape.sides)) delete shape.radii;
    // all corners one style: single coves (Ctrl-drag) go too; with another number of sides they'd be other corners
    if ("cove" in patch || (patch.sides !== undefined && patch.sides !== it.shape.sides)) delete shape.coves;
    shape.radius = Math.max(0, shape.type === "rect" ? Math.min(shape.radius, shape.w / 2, shape.h / 2) : shape.radius);
    return { ...it, shape, paths: shapePaths(shape) };
  });
}
