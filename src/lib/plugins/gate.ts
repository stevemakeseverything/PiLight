// The gate between plugins and PiLight: every request from a plugin's sandbox comes through `carryOut`, which checks its
// permission and every value in it. What isn't in `CALLS` doesn't exist for a plugin: nothing here connects to, moves,
// frames, starts or stops a laser, reads or writes a file, or changes a layer's speed or power, and none may be added
// without its own rules (the plugin spec, "Security"). Requests to devices on the network are network.ts's and host.ts's.
import { designOp, itemSummary, makeShape, makeText, placeDelta, svgPathData, layerForNew } from "../mcp";
import { addItems, commit, getState, holdTab, newId, pickable, setState, tabHeld, toast } from "../store";
import { UI_TOL, withNodes } from "../bezier";
import { itemBox, mapItem, scaleAbout, translate, unionBox } from "../geom";
import { pushGroup } from "../groups";
import { parsePathNodes } from "../svg";
import { workArea } from "../workArea";
import { modeChoice } from "../layerMode";
import { frameOf, intoPlace, madeOf, MOST_VALUES, type Made, type MadeBox } from "./made";
import { projectTitle } from "./events";
import { FAR, No, num, object, oneOf, optional, plain, type Args } from "./check";
import type { Permission } from "./manifest";
import type { Item, Layer, Machine, Path, VectorItem } from "../types";

export interface Caller { id: string; name: string; can(p: Permission): boolean; /** it has this command */ has(command: string): boolean }
const name = (v: unknown) => plain(v, 80) || "Object";

/** The objects with these ids; to change them, their layers can't be hidden or locked. */
function objects(v: unknown, change: boolean): Item[] {
  if (!Array.isArray(v) || !v.length || v.length > 5000) throw new No("Give a list of 1 to 5000 object ids.");
  const doc = getState().doc, byId = new Map(doc.items.map((i) => [i.id, i]));
  return [...new Set(v)].map((id) => {
    const it = byId.get(id as string);
    if (!it) throw new No(`There's no object ${plain(String(id), 40)}.`);
    if (change && !pickable(it, doc)) throw new No(`${it.name} is on a hidden or locked layer.`);
    return it;
  });
}

/** The layer new or moved objects go on, by id; without one, the layer in use. */
function layer(v: unknown, mode: "line" | "fill"): string {
  if (v !== undefined && typeof v !== "string") throw new No("layer must be a layer's id.");
  const id = layerForNew(v, mode);
  const l = getState().doc.layers.find((x) => x.id === id);
  if (l?.locked || l?.hidden) throw new No(`The layer ${l.name} is hidden or locked.`);
  if (l?.mode === "image") throw new No(`The layer ${l.name} is for pictures.`);
  return id;
}

const PLACE = ["x", "y", "anchor", "width", "height", "layer", "name"];
const place = (o: Args) => ({
  x: optional(o.x, (v) => num(v, "x")), y: optional(o.y, (v) => num(v, "y")), anchor: optional(o.anchor, (v) => oneOf(v, "anchor", ["corner", "center"])),
});
const size = (o: Args) => ({ width: optional(o.width, (v) => num(v, "width", 0.001)), height: optional(o.height, (v) => num(v, "height", 0.001)) });

const MOST_POINTS = 1_000_000;

/** The outlines path data draws, in mm; refused if they're too far out or too detailed */
export function drawPath(d: unknown): Path[] {
  if (typeof d !== "string" || !/^[MmLlHhVvCcSsQqTtAaZz\d.,+\-\seE]+$/.test(d)) throw new No("d must be SVG path data, in mm.");
  const drawn = parsePathNodes(d);
  if (!drawn.length) throw new No("There's nothing to draw in that path.");
  // its curves are drawn as short lines: how many that takes is worked out first
  let lines = 0;
  for (const { nodes } of drawn) for (let i = 0; i < nodes!.length; i++) {
    const n = nodes![i], to = nodes![(i + 1) % nodes!.length];
    for (const q of [n, n.in, n.out]) if (q && !(Math.abs(q.x) <= FAR && Math.abs(q.y) <= FAR)) throw new No("The path goes too far out.");
    const a = n.out ?? n, b = to.in ?? to;
    lines += n.out || to.in ? 1 + Math.sqrt((Math.hypot(a.x - n.x, a.y - n.y) + Math.hypot(b.x - a.x, b.y - a.y) + Math.hypot(to.x - b.x, to.y - b.y)) / UI_TOL) : 1;
  }
  if (lines > MOST_POINTS) throw new No("That's too much detail to add at once.");
  return drawn.map((p) => withNodes(p.nodes!, p.closed));
}

/** A layer's new shapes (jobShapes.ts), from what the plugin gave: each belongs to the one it was made from, and keeps its name and group */
export function readShapes(v: unknown, from: VectorItem[]): VectorItem[] {
  if (!Array.isArray(v) || v.length > 50_000) throw new No("The shapes must be a list of at most 50000.");
  const byId = new Map(from.map((i) => [i.id, i])), used = new Map<string, number>();
  let points = 0;
  return v.map((x) => {
    const o = object(x, "A shape", ["id", "name", "d"]), was = byId.get(o.id as string);
    if (!was) throw new No("Each shape needs the id of the one it's made from.");
    const paths = drawPath(o.d), n = used.get(was.id) ?? 0;
    if ((points += paths.reduce((k, p) => k + p.pts.length, 0)) > MOST_POINTS) throw new No("That's too much detail for one layer.");
    used.set(was.id, n + 1);
    const { kind, layerId, name, groupId, innerGroups } = was;
    return { kind, id: n ? `${was.id}~p${n}` : was.id, layerId, name, paths, ...(groupId ? { groupId } : {}), ...(innerGroups ? { innerGroups } : {}) };
  });
}

const boxOf = (it: VectorItem): MadeBox => { const b = itemBox(it); return { x: b.minX, y: b.minY, width: b.maxX - b.minX, height: b.maxY - b.minY }; };
const drawnBox = (v: unknown, it: VectorItem): MadeBox => {
  if (v == null) return boxOf(it);
  const o = object(v, "box", ["x", "y", "width", "height"]);
  return { x: num(o.x, "box.x"), y: num(o.y, "box.y"), width: num(o.width, "box.width", 0), height: num(o.height, "box.height", 0) };
};
const keep = (v: unknown) => {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new No("values must be an object.");
  if (JSON.stringify(v).length > MOST_VALUES) throw new No(`values can take ${MOST_VALUES} characters at most.`);
  return v as Args;
};
/** What a new object needs to be edited later: the plugin's own command, and the values to give it back */
function editable(who: Caller, v: unknown, it: VectorItem): Made {
  const o = object(v, "edit", ["command", "values", "box"]);
  if (typeof o.command !== "string" || !who.has(o.command)) throw new No("edit.command must be one of the commands in plugin.json.");
  return { plugin: who.id, command: o.command, values: keep(o.values), frame: frameOf(drawnBox(o.box, it)) };
}

/** One new object, from what the plugin asked for; not in the design yet */
async function make(who: Caller, v: unknown): Promise<VectorItem> {
  const type = (v as Args | null)?.type;
  if (type === "path") {
    const o = object(v, "A path", ["type", "d", "edit", ...PLACE]);
    const paths = drawPath(o.d);
    let it: VectorItem = { kind: "vector", id: newId(), layerId: layer(o.layer ?? undefined, "line"), name: o.name === undefined ? "Path" : name(o.name), paths };
    if (o.edit != null) it.made = editable(who, o.edit, it);
    const s = size(o), b = itemBox(it), bw = b.maxX - b.minX, bh = b.maxY - b.minY;
    const sx = s.width && bw ? s.width / bw : s.height && bh ? s.height / bh : 1, sy = s.height && bh ? s.height / bh : sx;
    if (sx !== 1 || sy !== 1) it = scaleAbout(it, b.minX, b.minY, sx, sy) as VectorItem;
    const [dx, dy] = placeDelta(itemBox(it), place(o));
    return (dx || dy ? translate(it, dx, dy) : it) as VectorItem;
  }
  if (type === "rect" || type === "ellipse" || type === "polygon" || type === "star") {
    const o = object(v, "A shape", ["type", "cornerRadius", "sides", "inner", ...PLACE]), s = size(o);
    if (!s.width || !s.height) throw new No("A shape needs a width and a height.");
    return makeShape({
      type, x: 0, y: 0, ...drop(place(o)), ...s, corner_radius: optional(o.cornerRadius, (r) => num(r, "cornerRadius", 0)), sides: optional(o.sides, (n) => num(n, "sides", 3, 64)),
      inner: optional(o.inner, (n) => num(n, "inner", 0.1, 0.95)), layer_id: layer(o.layer ?? undefined, "line"), name: optional(o.name, name),
    });
  }
  if (type === "text") {
    const o = object(v, "A text", ["type", "text", "size", "font", "bold", "italic", "align", "x", "y", "anchor", "layer", "name"]);
    if (typeof o.text !== "string" || !o.text.trim() || o.text.length > 2000) throw new No("text must have 1 to 2000 characters.");
    const it = await makeText({
      text: o.text.replace(/\r\n?/g, "\n").replace(/[^\n\P{C}]/gu, ""), size: optional(o.size, (n) => num(n, "size", 0.5, 2000)), font: optional(o.font, (f) => plain(f, 100)), bold: optional(o.bold, Boolean), italic: optional(o.italic, Boolean),
      align: optional(o.align, (a) => oneOf(a, "align", ["left", "center", "right"])), x: 0, y: 0, ...drop(place(o)), layer_id: layer(o.layer ?? undefined, "fill"),
    });
    return o.name === undefined ? it : { ...it, name: name(o.name) };
  }
  throw new No("type must be path, rect, ellipse, polygon, star or text.");
}

const layerOut = (l: Layer) => ({ id: l.id, name: l.name, color: l.color, type: { cut: "cut", line: "line", fill: "engrave", image: "image", tool: "tool" }[modeChoice(l) as string] ?? "line", hidden: !!l.hidden, locked: !!l.locked });
const out = (it: Item) => { const { layer_id, ...o } = itemSummary(it); return { ...o, layer: layer_id }; };
/** Only what a plugin may know of a laser: no address, serial number or token. */
export const laserOut = (m: Machine, connected: boolean) => {
  const a = workArea(m);
  return { id: m.id, name: plain(m.name, 80), maker: plain(m.maker, 60), model: plain(m.model, 60), type: m.kind, motion: m.motion, watts: m.watts, width: a.w, height: a.h, connected };
};

const CALLS: Record<string, { needs: Permission | null; writes?: true; f: (who: Caller, a: unknown[]) => unknown }> = {
  "design.info": {
    needs: "design.read",
    f: () => {
      const s = getState(), a = workArea(s.machine);
      return {
        project: projectTitle(s), page: s.pages.find((p) => p.id === s.pageId)?.name ?? "", pages: s.pages.length, units: s.units, width: a.w, height: a.h,
        layers: s.doc.layers.map(layerOut), activeLayer: s.activeLayerId, objects: s.doc.items.length, selection: s.selection,
      };
    },
  },
  "design.list": {
    needs: "design.read",
    f: (_, [v]) => {
      const o = object(v ?? {}, "list", ["selected", "layer"]), s = getState(), sel = new Set(s.selection);
      return s.doc.items.filter((i) => (!o.selected || sel.has(i.id)) && (!o.layer || i.layerId === o.layer)).slice(0, 20000).map(out);
    },
  },
  "design.get": {
    needs: "design.read",
    f: (_, [id]) => { const [it] = objects([id], false); return { ...out(it), ...(it.kind === "vector" ? { path: svgPathData(it, 4 << 20) } : {}) }; },
  },
  "design.add": {
    needs: "design.write", writes: true,
    f: async (who, [v, w]) => {
      const o = object(w ?? {}, "The settings", ["group"]), all = Array.isArray(v) ? v : [v];
      if (!all.length || all.length > 2000) throw new No("Add 1 to 2000 objects at a time.");
      if (getState().doc.items.length + all.length > 50000) throw new No("The design has too many objects.");
      const { tabId, pageId } = getState();
      let made: Item[] = [], points = 0, t0 = performance.now(), breath = t0;
      for (const x of all) {
        const it = await make(who, x);
        points += it.paths.reduce((n, p) => n + p.pts.length, 0);
        if (points > MOST_POINTS) throw new No("That's too much detail to add at once.");
        made.push(it);
        // PiLight stays quick meanwhile, and a request that would take ages is given up
        if (performance.now() - breath > 50) { await new Promise((r) => setTimeout(r)); breath = performance.now(); }
        if (performance.now() - t0 > 8000) throw new No("That took too long. Add fewer objects at a time.");
      }
      if (getState().tabId !== tabId || getState().pageId !== pageId) throw new No("Another design came to the front meanwhile.");
      if (o.group && made.length > 1) { const g = newId("g"); made = made.map((i) => pushGroup(i, g)); }
      addItems(made); // one step for Undo
      return made.map(out);
    },
  },
  "design.redraw": {
    needs: "design.write", writes: true,
    f: (who, [id, v]) => {
      const o = object(v, "The changes", ["d", "values", "box", "name"]), [was] = objects([id], true), made = was.kind === "vector" ? madeOf(was) : null;
      if (!made || made.plugin !== who.id) throw new No("That object isn't one this plugin can edit.");
      const { kind, layerId, groupId, innerGroups, anchor } = was as VectorItem;
      const fresh: VectorItem = { kind, id: was.id, layerId, name: o.name === undefined ? was.name : name(o.name), paths: drawPath(o.d), ...(groupId ? { groupId } : {}), ...(innerGroups ? { innerGroups } : {}), ...(anchor ? { anchor } : {}) };
      const box = drawnBox(o.box, fresh), it = mapItem({ ...fresh, made: { ...made, values: keep(o.values), frame: frameOf(box) } }, intoPlace(made, box));
      const { doc } = getState();
      commit({ ...doc, items: doc.items.map((i) => (i.id === it.id ? it : i)) }, { selection: [it.id] }); // one step for Undo
      return out(it);
    },
  },
  "design.update": {
    needs: "design.write", writes: true,
    f: async (_, [ids, v]) => {
      const o = object(v, "The changes", ["dx", "dy", "rotate", ...PLACE]), items = objects(ids, true);
      if (unionBox(items) === null) throw new No("There's nothing to change.");
      if (typeof o.layer === "string") {
        const l = getState().doc.layers.find((x) => x.id === o.layer);
        if (l?.locked || l?.hidden) throw new No(`The layer ${l.name} is hidden or locked.`);
      } else if (o.layer != null) throw new No("layer must be a layer's id.");
      await designOp("update_items", {
        ids: items.map((i) => i.id), ...drop({ ...place(o), ...size(o), dx: optional(o.dx, (n) => num(n, "dx")), dy: optional(o.dy, (n) => num(n, "dy")), rotate: optional(o.rotate, (n) => num(n, "rotate", -3600, 3600)), layer_id: o.layer ?? undefined, name: optional(o.name, name) }),
      });
      return objects(ids, false).map(out);
    },
  },
  "design.remove": { needs: "design.write", writes: true, f: async (_, [ids]) => { const items = objects(ids, true); await designOp("delete_items", { ids: items.map((i) => i.id) }); return items.length; } },
  "design.select": {
    needs: "design.write", writes: true,
    f: (_, [ids]) => { const l = Array.isArray(ids) && !ids.length ? [] : objects(ids, true).map((i) => i.id); setState({ selection: l }); return l.length; },
  },
  "design.group": { needs: "design.write", writes: true, f: async (_, [ids]) => ((await designOp("group_items", { ids: objects(ids, true).map((i) => i.id) })) as { group: string }).group },
  "design.combine": {
    needs: "design.write", writes: true,
    f: async (_, [ids, how]) => { await designOp("combine_shapes", { ids: objects(ids, true).map((i) => i.id), op: oneOf(how, "The way", ["union", "subtract", "intersect", "exclude"]) }); return selected(); },
  },
  "design.offset": {
    needs: "design.write", writes: true,
    f: async (_, [ids, v]) => {
      const o = object(v, "The settings", ["distance", "corners", "keep"]);
      await designOp("offset_shapes", { ids: objects(ids, true).map((i) => i.id), distance: num(o.distance, "distance", -1000, 1000), corners: optional(o.corners, (c) => oneOf(c, "corners", ["round", "bevel", "sharp"])), keep_original: o.keep !== false });
      return selected();
    },
  },
  "design.addLayer": {
    needs: "design.write", writes: true,
    f: async (_, [v]) => {
      // with PiLight's usual speed and power: a plugin can't set those
      const o = object(v ?? {}, "The layer", ["name", "type"]);
      if (getState().doc.layers.length >= 300) throw new No("The design has too many layers.");
      const r = (await designOp("add_layer", drop({ name: optional(o.name, name), type: optional(o.type, (x) => oneOf(x, "type", ["cut", "line", "engrave"])) }))) as { id: string };
      return layerOut(getState().doc.layers.find((l) => l.id === r.id)!);
    },
  },
  "laser.current": { needs: "laser.read", f: () => { const s = getState(); return s.machine ? laserOut(s.machine, s.connected) : null; } },
  "laser.list": { needs: "laser.read", f: () => { const s = getState(); return s.machines.map((m) => laserOut(m, s.connected && m.id === s.machine?.id)); } },
  "ui.message": {
    needs: null,
    f: (who, [text, kind]) => {
      const s = plain(typeof text === "string" ? text : String(text), 200);
      if (!s) throw new No("The message is empty.");
      if (messages.busy(who.id)) throw new No("Too many messages at once.");
      // always with its name, so it can't pass for PiLight's own
      toast(`${who.name}: ${s}`, kind === "error" ? "error" : "info");
    },
  },
};
/** Without the settings that weren't given */
const drop = (o: Args): Args => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const selected = () => { const s = getState(), sel = new Set(s.selection); return s.doc.items.filter((i) => sel.has(i.id)).map(out); };

/** At most `most` in `ms`, for each plugin. */
export function rate(most: number, ms: number) {
  const at = new Map<string, number[]>();
  return {
    busy(id: string): boolean {
      const now = Date.now(), l = (at.get(id) ?? []).filter((x) => now - x < ms);
      if (l.length < most) l.push(now);
      else return at.set(id, l), true;
      at.set(id, l);
      return false;
    },
    forget: (id: string) => void at.delete(id),
  };
}
const messages = rate(5, 10_000);

export const isWrite = (method: string) => Object.prototype.hasOwnProperty.call(CALLS, method) && !!CALLS[method].writes;

/** Do what a plugin asks, if it may. `args`: as it sent them (JSON). The result is plain data. */
export async function carryOut(who: Caller, method: string, args: string): Promise<unknown> {
  const c = Object.prototype.hasOwnProperty.call(CALLS, method) ? CALLS[method] : null;
  if (!c) throw new No(`There's no ${plain(method, 60)}.`);
  if (c.needs && !who.can(c.needs)) throw new No(`${method} needs the permission ${c.needs} in plugin.json.`);
  const a: unknown = JSON.parse(args);
  if (!Array.isArray(a)) throw new No("The request can't be read.");
  // a job or frame being got ready reads the design: it stays as it is until that's done
  if (c.writes && tabHeld()) throw new No("PiLight is getting a job ready. Try again in a moment.");
  return (await (c.writes ? holdTab(async () => c.f(who, a)) : c.f(who, a))) ?? null;
}
