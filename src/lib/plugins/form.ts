// Fields and pictures a plugin asks for, in its window (`pilight.ui.form`), its panels and a layer's settings, checked.
// The plugin describes them, and PiLight draws them (ui/PluginFields.tsx); nothing of the plugin's is ever used as HTML or
// as a style.
import { getPrefs } from "../prefs";
import type { Bend } from "./boxes";
import { No, num, object, oneOf, plain } from "./check";

/** One stroke of a brush: which kind, how wide, and where it went (x, y, x, y, …), in the picture's pixels */
export interface Stroke { kind: string; size: number; points: number[] }
/** Which part of a picture shows, beside the part it began with: how far its middle has moved, in widths and heights of that
 *  part, and how much wider it is (0.5: half as wide, so everything looks twice as big) */
export interface View { x: number; y: number; size: number }
/** A file the user picked: what the plugin sees of it. Where it is on the computer stays with PiLight (files.ts) */
export interface Picked { name: string; size: number; key: string }
/** Where something stands in a window's 3D view: its middle, from the view's own middle (mm, z up), how far it's turned about
 *  x, y and z, in that order (degrees), and its size, mm */
export interface Placed { x: number; y: number; z: number; a: number; b: number; c: number; size: number }
export type Value = number | string | boolean | Stroke[] | View | string[] | Picked | Placed | null;
export type Values = Record<string, Value>;
/** Shown only while the choice (or check box) `field` has one of these values; a file: "there" once there is one, or what its name ends in, such as ".png" */
export interface When { field: string; is: string[] }
interface Base { id: string; label: string; hint: string; when?: When[] }
export type Field =
  | (Base & { type: "number" | "slider"; value: number; min: number; max: number; step: number; unit: string; whole: boolean })
  | (Base & { type: "check"; value: boolean })
  | (Base & { type: "choice"; value: string; options: { value: string; label: string }[] })
  | (Base & { type: "text"; value: string; most: number; /** more than one line */ lines: boolean })
  /** windows only: one of the computer's fonts */
  | (Base & { type: "font"; value: string })
  | (Base & { type: "color"; value: string })
  /** windows only: the user paints on the picture beside the fields, with one of these kinds of stroke */
  | (Base & { type: "brush"; value: Stroke[]; size: number; options: { value: string; label: string }[] })
  /** windows only: colors to pick from, each on or off; the value is a list of those the user turned off */
  | (Base & { type: "colors"; value: string[]; options: Swatch[] })
  /** windows only: the user moves the picture beside the fields about and makes it bigger, as with a map */
  | (Base & { type: "view"; value: View; min: number; max: number })
  /** windows only: a file of one of these kinds, picked or dropped on the window */
  | (Base & { type: "file"; value: Picked | null; extensions: string[] })
  /** windows only: where something in the window's 3D view stands; the user moves, turns and sizes it there too */
  | (Base & { type: "place"; value: Placed; min: number; max: number; reach: number; /** what `size` is; "": its longest side */ sizeLabel: string })
  /** `id` only puts it on a tab. `steps` are numbered; each can come and go with a choice, and the numbers follow */
  | { type: "note"; id: string; title: string; text: string; steps: { text: string; when?: When[] }[]; when?: When[] }
  /** panels only: PiLight keeps it, and the plugin only sees whether there is one */
  | (Base & { type: "password" })
  /** panels only: pressing it runs the plugin's `press`; while the laser works only with `whileRunning` */
  | { type: "button"; id: string; label: string; hint: string; whileRunning: boolean; when?: When[] };
export interface Form { title: string; text: string; ok: string; /** a second button, for something else to do with the same values */ also: string; fields: Field[]; /** ids of the fields PiLight remembers for the next time */ remember: string[]; /** the fields behind each tab, by id. Those in none of them are above the tabs */ tabs: Tab[] }
export interface Tab { label: string; fields: string[] }

/** How a picture's lines look: PiLight picks the colors, so they fit the theme */
export const LOOKS = ["line", "accent", "faint", "fill"] as const;
export interface Picture { width: number; height: number; shapes: { d: string; look: (typeof LOOKS)[number] }[] }
/** Words on a picture, in the font new text gets: `x`, `y` is where the line starts, its middle or its end */
export interface Words { text: string; x: number; y: number; size: number; align: "left" | "center" | "right"; bold: boolean }
/** A picture made of pixels, under the shapes */
export interface Pixels { width: number; height: number; pixels: Uint8ClampedArray<ArrayBuffer> }
/** Something to stand in a 3D view: "glass" is see-through, "limit" only lines. `at`: the middle of its bottom */
export interface Solid { kind: (typeof SOLIDS)[number]; size: [number, number, number]; at: [number, number, number]; look: "glass" | "dark" | "limit" }
export const SOLIDS = ["box", "sphere", "cylinder"] as const;
/** A piece of sheet in a 3D view. Lying flat: its outline as seen from above, y to the front; `lines`: what's engraved on top of it.
 *  With an `x` it stands upright with its left side there: its outline as seen from the left, the front on the right and up above 0 (y below 0) */
export interface Plate { d: string; x: number | null; y: number | null; /** drawn in red: something is wrong with it */ warn: boolean; z: number; thick: number; lines: string; /** from left to right */ bends: Bend[] }
/** A 3D view, in mm with z up: solids, plates, and points (x, y, z for each). `middle`: where the 0, 0, 0 of its places is */
export interface Scene { solids: Solid[]; /** they belong to the window's first place */ plates: Plate[]; middle: [number, number, number]; points: Float32Array<ArrayBuffer>; parts: Part[] }
/** The points from `from` on, `count` of them, made with the "place" field `field` as `placed` ("": the window's first).
 *  `fit`: the size that fits, for that field's Fit button */
export interface Part { field: string; placed: Placed | null; fit: number | null; from: number; count: number }
/** What the plugin says of the values as they are: a picture, a line under it, or why they can't be used */
export interface Preview { scene: Scene | null; /** values the window is to have instead, by field */ values: Record<string, unknown>; picture: Picture | null; image: Pixels | null; rows: [string, string][]; note: string; problem: string; /** a panel's buttons that can't be pressed now */ off: string[]; texts: Words[]; /** new options for a window's choices and colors, by field */ options: Record<string, Option[]> }

export interface Option { value: string; label: string; /** `colors`: #rrggbb */ color?: string }
export type Swatch = Option & { color: string };
const HEX = /^#[0-9a-fA-F]{6}$/;
const FIELD = /^[a-zA-Z][a-zA-Z0-9]{0,40}$/;
const UNITS = ["mm", "%", "°", "×", "s"];
/** the end of a file's name: letters and numbers, in lowercase */
export const EXTENSION = /^[a-z0-9]{1,10}$/;
const PATH = /^[MmLlHhVvCcSsQqTtAaZz\d.,+\-\seE]*$/;
const MOST_PATH = 1_000_000;
const list = (v: unknown, what: string, most: number): unknown[] => {
  if (!Array.isArray(v) || v.length > most) throw new No(`${what} must be a list of at most ${most}.`);
  return v;
};

const MOST_STROKES = 500, MOST_STROKE = 4000;
export const BRUSH = { min: 2, max: 400 };
const readStrokes = (v: unknown, kinds: string[]): Stroke[] => {
  let all = 0;
  return list(v, "Strokes", MOST_STROKES).map((x) => {
    const o = object(x, "A stroke", ["kind", "size", "points"]), points = list(o.points, "A stroke's points", MOST_STROKE).map((n) => num(n, "A point", -10_000, 10_000));
    if (!points.length || points.length % 2 || (all += points.length) > 200_000) throw new No("A stroke's points are x, y, x, y and so on.");
    return { kind: oneOf(o.kind, "A stroke's kind", kinds), size: num(o.size, "A stroke's size", BRUSH.min, BRUSH.max), points };
  });
};
/** The strokes with one more; the same ones if there are as many as there can be */
export const withStroke = (all: Stroke[], s: Stroke): Stroke[] => (all.length < MOST_STROKES && all.reduce((n, x) => n + x.points.length, s.points.length) <= 200_000 ? [...all, { ...s, points: s.points.slice(0, MOST_STROKE) }] : all);

const START: View = { x: 0, y: 0, size: 1 };
const readView = (v: unknown, min: number, max: number): View => {
  const o = object(v, "A view", ["x", "y", "size"]);
  return { x: num(o.x, "A view's x"), y: num(o.y, "A view's y"), size: Math.min(max, Math.max(min, num(o.size, "A view's size", 0))) };
};
/** The view after making it `k` times as wide, with what's at this spot staying there (-0.5 to 0.5: from edge to edge) */
export const zoomed = (v: View, k: number, f: { min: number; max: number }, x = 0, y = 0): View => {
  const size = Math.min(f.max, Math.max(f.min, v.size * k));
  return { x: v.x + x * (v.size - size), y: v.y + y * (v.size - size), size };
};

const readOptions = (v: unknown, what: string): Option[] => {
  const options = list(v, `${what}options`, 300).map((x) => {
    const c = typeof x === "string" ? { value: x, label: x } : object(x, `${what}an option`, ["value", "label", "color"]);
    if (typeof c.value !== "string" || c.value.length > 200) throw new No(`${what}an option's value must be a text.`);
    if (c.color !== undefined && !(typeof c.color === "string" && HEX.test(c.color))) throw new No(`${what}a color is #rrggbb.`);
    return { value: c.value, label: plain(c.label, 80) || plain(c.value, 80), ...(c.color ? { color: c.color as string } : {}) };
  });
  if (!options.length || new Set(options.map((x) => x.value)).size !== options.length) throw new No(`${what}give each option its own value.`);
  return options;
};

const swatches = (l: Option[], what: string): Swatch[] => l.map((o) => { if (!o.color) throw new No(`${what}each of its options needs a color.`); return o as Swatch; });
/** A window's field with the options the plugin gave anew */
export const withOptions = (f: Field, now?: Option[]): Field =>
  !now ? f : f.type === "choice" ? { ...f, options: now } : f.type === "colors" ? { ...f, options: now.filter((o): o is Swatch => !!o.color) } : f;
const readPlaced = (v: unknown, f: { min: number; max: number; reach: number }): Placed => {
  const o = object(v, "A place", ["x", "y", "z", "a", "b", "c", "size"]), n = (k: "x" | "y" | "z" | "a" | "b" | "c", most: number) => Math.min(most, Math.max(-most, num(o[k] ?? 0, `A place's ${k}`)));
  return { x: n("x", f.reach), y: n("y", f.reach), z: n("z", f.reach), a: n("a", 360), b: n("b", 360), c: n("c", 360), size: Math.min(f.max, Math.max(f.min, num(o.size, "A place's size", 0))) };
};
const readPicked = (v: unknown): Picked | null => {
  if (v === null) return null;
  const o = object(v, "A file", ["name", "size", "key"]);
  if (typeof o.key !== "string" || !/^[\w-]{1,60}$/.test(o.key)) throw new No("A file is one the user picked.");
  return { name: plain(o.name, 200), size: num(o.size, "A file's size", 0, 1e12), key: o.key };
};
const readOff = (v: unknown) => list(v, "value", 300).map((x) => { if (typeof x !== "string" || x.length > 200) throw new No("value is a list of the options that are off."); return x; });

const readWhen = (v: unknown): { when?: When[] } => {
  if (v === undefined) return {};
  // one condition, or some that all have to be met
  return { when: list(Array.isArray(v) ? v : [v], "when", 5).map((v) => { const o = object(v, "when", ["field", "is"]); return { field: plain(o.field, 40), is: list(o.is, "when: is", 300).map(String) }; }) };
};
/** Whether a field shows, for the values as they are */
export const showing = (f: { when?: When[] }, values: Values) => (f.when ?? []).every((w) => { const v = values[w.field]; return w.is.includes(v === null ? "" : typeof v === "object" ? "there" : String(v)) || (!!v && typeof v === "object" && "name" in v && w.is.some((x) => x[0] === "." && v.name.toLowerCase().endsWith(x))); });

/** What a text field holds, on one line or more */
const said = (v: unknown, most: number, lines: boolean) => (lines && typeof v === "string" ? v.split(/\r\n?|\n/).map((l) => plain(l, most)).join("\n").slice(0, most) : plain(v, most));

function field(v: unknown, buttons: boolean, brush: boolean): Field {
  const type = oneOf((v as { type?: unknown } | null)?.type, "A field's type", ["number", "slider", "check", "choice", "text", "color", "note", ...(buttons ? ["button" as const, "password" as const] : []), ...(brush ? ["brush" as const, "view" as const, "colors" as const, "file" as const, "place" as const, "font" as const] : [])]);
  if (type === "note") { 
    const o = object(v, "A note", ["type", "id", "title", "text", "steps", "when"]);
    if (o.id !== undefined && !(typeof o.id === "string" && FIELD.test(o.id))) throw new No("A note's id is letters and numbers, starting with a letter.");
    const steps = o.steps == null ? [] : list(o.steps, "A note's steps", 30).map((x) => { const y = typeof x === "string" ? { text: x } : object(x, "A step", ["text", "when"]); return { text: plain(y.text, 400), ...readWhen((y as { when?: unknown }).when) }; });
    return { type, id: (o.id as string | undefined) ?? "", title: plain(o.title, 60), text: plain(o.text, 300), steps, ...readWhen(o.when) };
  }
  const more = { number: ["min", "max", "step", "unit", "whole"], slider: ["min", "max", "step", "unit", "whole"], check: [], choice: ["options"], text: ["most", "lines"], font: [], color: [], button: ["whileRunning"], password: [], brush: ["options", "size"], view: ["min", "max"], colors: ["options"], file: ["extensions"], place: ["min", "max", "reach", "sizeLabel"] }[type];
  const o = object(v, "A field", ["type", "id", "label", "hint", "value", "when", ...more]);
  if (typeof o.id !== "string" || !FIELD.test(o.id)) throw new No("A field's id is letters and numbers, starting with a letter.");
  const base = { id: o.id, label: plain(o.label, 60) || o.id, hint: plain(o.hint, 200), ...readWhen(o.when) }, what = `${o.id}: `;
  if (type === "number" || type === "slider") {
    if (type === "slider" && (o.min === undefined || o.max === undefined)) throw new No(`${what}a slider needs min and max.`);
    const min = num(o.min ?? -100_000, `${what}min`), max = num(o.max ?? 100_000, `${what}max`), whole = o.whole === true;
    if (max <= min) throw new No(`${what}max must be more than min.`);
    const step = num(o.step ?? (whole || max - min > 20 ? 1 : 0.1), `${what}step`, 0.001), value = Math.min(max, Math.max(min, num(o.value ?? min, `${what}value`)));
    return { ...base, type, min, max, step, value: whole ? Math.round(value) : value, unit: o.unit === undefined ? "" : oneOf(o.unit, `${what}unit`, UNITS), whole };
  }
  if (type === "password") return { ...base, type };
  if (type === "button") return { ...base, type, whileRunning: o.whileRunning === true };
  if (type === "check") return { ...base, type, value: o.value === true };
  if (type === "view") {
    const min = num(o.min ?? 0.01, `${what}min`, 1e-6, 1), max = num(o.max ?? 100, `${what}max`, 1, 1e6);
    return { ...base, type, min, max, value: o.value === undefined ? { ...START } : readView(o.value, min, max) };
  }
  if (type === "file") {
    const extensions = list(o.extensions, `${what}extensions`, 20).map((x) => { if (typeof x !== "string" || !EXTENSION.test(x)) throw new No(`${what}extensions are such as "stl", without the dot.`); return x; });
    if (!extensions.length) throw new No(`${what}extensions says which files it takes.`);
    return { ...base, type, extensions, value: readPicked(o.value ?? null) };
  }
  if (type === "place") {
    const f = { min: num(o.min ?? 1, `${what}min`, 0.01), max: num(o.max ?? 1000, `${what}max`, 0.01), reach: num(o.reach ?? 1000, `${what}reach`, 0) };
    if (f.max <= f.min) throw new No(`${what}max must be more than min.`);
    return { ...base, type, ...f, sizeLabel: plain(o.sizeLabel, 60), value: readPlaced(o.value ?? { size: f.max }, f) };
  }
  if (type === "choice" || type === "brush" || type === "colors") {
    const options = readOptions(o.options, what);
    if (type === "colors") return { ...base, type, options: swatches(options, what), value: readOff(o.value ?? []) };
    if (type === "brush") return { ...base, type, options, size: num(o.size ?? 40, `${what}size`, BRUSH.min, BRUSH.max), value: readStrokes(o.value ?? [], options.map((x) => x.value)) };
    return { ...base, type, options, value: options.find((x) => x.value === o.value)?.value ?? options[0].value };
  }
  if (type === "text") {
    const most = num(o.most ?? 200, `${what}most`, 1, 20000);
    return { ...base, type, most, lines: o.lines === true, value: said(o.value, most, o.lines === true) };
  }
  if (type === "font") return { ...base, type, value: plain(o.value, 100) || getPrefs().textFont };
  if (o.value !== undefined && !(typeof o.value === "string" && /^#[0-9a-fA-F]{6}$/.test(o.value))) throw new No(`${what}a color is #rrggbb.`);
  return { ...base, type, value: (o.value as string | undefined) ?? "#000000" };
}

/** Which tab a window shows: the one the user picked, or the first with something in it while that one is empty; -1 without tabs */
export const tabAt = (form: Form, values: Values, picked: number): number => {
  const some = form.tabs.map((x) => form.fields.some((f) => x.fields.includes(f.id) && showing(f, values)));
  return some[picked] ? picked : some.indexOf(true);
};
/** Whether a field is on that tab, or above them all */
export const onTab = (form: Form, f: Field, at: number): boolean => {
  const i = form.tabs.findIndex((x) => x.fields.includes(f.id));
  return i < 0 || i === at;
};

/** A list of fields. `buttons`: they may have buttons among them (a panel) */
export function readFields(v: unknown, buttons = false, brush = false): Field[] {
  const fields = list(v, "fields", 80).map((x) => field(x, buttons, brush)), ids = fields.flatMap((f) => (f.id ? [f.id] : []));
  if (new Set(ids).size !== ids.length) throw new No("Two fields have the same id.");
  if (fields.filter((f) => f.type === "brush" || f.type === "view").length > 1) throw new No("A window can have one brush or view.");
  if (fields.filter((f) => f.type === "place").length > 4) throw new No("A window can have 4 places.");
  for (const w of fields.flatMap((f) => [...(f.when ?? []), ...(f.type === "note" ? f.steps.flatMap((x) => x.when ?? []) : [])])) if (!fields.some((f) => (f.type === "choice" || f.type === "check" || f.type === "file") && f.id === w.field)) throw new No("when needs the id of a choice, a check box or a file beside it.");
  return fields;
}

/** `last`: what the user chose the time before, for the fields the window remembers */
export function readForm(v: unknown, last?: Values): Form {
  const o = object(v, "The window", ["title", "text", "ok", "fields", "values", "remember", "tabs", "also"]);
  let fields = readFields(o.fields, false, true);
  const remember = o.remember == null ? [] : list(o.remember, "remember", 40).map((id) => {
    if (!fields.some((f) => f.type !== "note" && f.type !== "brush" && f.type !== "view" && f.type !== "colors" && f.type !== "file" && f.type !== "place" && f.id === id)) throw new No("remember is a list of the window's fields, by id, and not a brush, view, file or place.");
    return id as string;
  });
  const before = Object.fromEntries(Object.entries(last ?? {}).filter(([id]) => remember.includes(id)));
  // the values to start with, such as those of what's being edited: any that don't fit are left as the fields have them
  if (o.values != null || remember.length) { const at = valuesOf(fields, { ...before, ...(o.values as object | null) }); fields = fields.map((f) => ("value" in f ? ({ ...f, value: at[f.id] } as Field) : f)); }
  if (!fields.length) throw new No("The window has no fields.");
  const title = plain(o.title, 60);
  if (!title) throw new No("The window has no title.");
  const tabs = o.tabs == null ? [] : list(o.tabs, "tabs", 6).map((x) => {
    const y = object(x, "A tab", ["label", "fields"]), label = plain(y.label, 40), ids = list(y.fields, "A tab's fields", 80) as string[];
    if (!label) throw new No("A tab needs a label.");
    if (!ids.length || ids.some((id) => !id || !fields.some((f) => f.id === id))) throw new No("A tab's fields is a list of the window's fields, by id.");
    return { label, fields: ids };
  });
  const tabbed = tabs.flatMap((x) => x.fields);
  if (new Set(tabbed).size !== tabbed.length) throw new No("A field is in two tabs.");
  const also = plain(o.also, 24);
  if (also && fields.some((f) => f.type !== "note" && f.id === "also")) throw new No("A window with a second button can't have a field called also.");
  return { title, text: plain(o.text, 500), ok: plain(o.ok, 24), also, fields, remember, tabs };
}

/** The fields' values: those in `saved` (from a project or an older version of the plugin, so any of them may be
 *  missing or wrong), and else what each starts with */
export const valuesOf = (fields: Field[], saved?: unknown): Values => {
  const from = (saved && typeof saved === "object" ? saved : {}) as Record<string, unknown>;
  return Object.fromEntries(fields.flatMap((f): [string, Value][] => {
    if (f.type === "note" || f.type === "button" || f.type === "password") return [];
    const v = Object.prototype.hasOwnProperty.call(from, f.id) ? from[f.id] : undefined;
    if (f.type === "brush") { try { return [[f.id, readStrokes(v, f.options.map((o) => o.value))]]; } catch { return [[f.id, f.value]]; } }
    if (f.type === "view") { try { return [[f.id, readView(v, f.min, f.max)]]; } catch { return [[f.id, f.value]]; } }
    if (f.type === "colors") { try { return [[f.id, readOff(v)]]; } catch { return [[f.id, f.value]]; } }
    if (f.type === "file") { try { return [[f.id, v === undefined ? f.value : readPicked(v)]]; } catch { return [[f.id, f.value]]; } }
    if (f.type === "place") { try { return [[f.id, readPlaced(v, f)]]; } catch { return [[f.id, f.value]]; } }
    if (typeof v !== typeof f.value) return [[f.id, f.value]];
    if (f.type === "number" || f.type === "slider") {
      const n = Number.isFinite(v) ? Math.min(f.max, Math.max(f.min, v as number)) : f.value;
      return [[f.id, f.whole ? Math.round(n) : n]];
    }
    if (f.type === "choice") return [[f.id, f.options.some((o) => o.value === v) ? (v as string) : f.value]];
    if (f.type === "text") return [[f.id, said(v, f.most, f.lines)]];
    if (f.type === "font") return [[f.id, plain(v, 100) || f.value]];
    if (f.type === "color") return [[f.id, /^#[0-9a-fA-F]{6}$/.test(v as string) ? (v as string) : f.value]];
    return [[f.id, v as Value]];
  }));
};

const readShapes = (v: unknown): Picture["shapes"] => {
  let size = 0;
  return list(v, "shapes", 1000).map((x) => {
    const s = object(x, "A shape", ["d", "look"]);
    if (typeof s.d !== "string" || (size += s.d.length) > MOST_PATH || !PATH.test(s.d)) throw new No(size > MOST_PATH ? "The picture has too much detail." : "d must be SVG path data.");
    return { d: s.d, look: s.look === undefined ? "line" as const : oneOf(s.look, "look", LOOKS) };
  });
};

/** What a plugin's tool shows while it's dragged: shapes in the design's mm, and a few words */
export interface ToolView { shapes: Picture["shapes"]; note: string; problem: string }
export function readToolView(v: unknown): ToolView {
  if (v === null) return { shapes: [], note: "", problem: "" };
  const o = object(v, "The tool's picture", ["shapes", "note", "problem"]);
  return { shapes: readShapes(o.shapes ?? []), note: plain(o.note, 100), problem: plain(o.problem, 200) };
}

/** `panels.redraw(id, { after })`: how long until then, in ms */
export const redrawAfter = (options: unknown): number =>
  Math.max(200, 1000 * num(object(options ?? {}, "The settings", ["after"]).after ?? 0, "after", 0, 3600));

function readScene(v: unknown, bytes: Uint8Array | null): Scene {
  const o = object(v, "scene", ["solids", "plates", "middle", "placed", "fit", "parts"]);
  const three = (x: unknown, what: string, min?: number) => { const l = list(x, what, 3).map((n) => num(n, what, min, 10_000)); if (l.length !== 3) throw new No(`${what} must be x, y and z.`); return l as [number, number, number]; };
  const solids = list(o.solids ?? [], "solids", 20).map((x): Solid => {
    const s = object(x, "A solid", ["kind", "size", "at", "look"]);
    return { kind: oneOf(s.kind, "A solid's kind", SOLIDS), size: three(s.size, "A solid's size", 0.01), at: s.at === undefined ? [0, 0, 0] : three(s.at, "A solid's at"), look: s.look === undefined ? "glass" : oneOf(s.look, "look", ["glass", "dark", "limit"]) };
  });
  let detail = 0;
  const path = (d: unknown) => { if (typeof d !== "string" || !PATH.test(d)) throw new No("A plate's d must be SVG path data, in mm."); if ((detail += d.length) > 2 * MOST_PATH) throw new No("The plates have too much detail."); return d; };
  const plates = list(o.plates ?? [], "plates", 500).map((x): Plate => {
    const s = object(x, "A plate", ["d", "x", "y", "z", "thick", "lines", "bends", "warn"]);
    if ((s.x != null || s.y != null) && (s.z != null || s.lines != null || s.bends != null)) throw new No("A plate with an x or a y stands upright: it has no z, no lines and no bends.");
    if (s.x != null && s.y != null) throw new No("A plate that stands upright has an x or a y, not both.");
    if (s.warn !== undefined && typeof s.warn !== "boolean") throw new No("A plate's warn is true or false.");
    let end = -Infinity;
    const bends = list(s.bends ?? [], "bends", 20).map((x): Bend => {
      const b = object(x, "A bend", ["from", "to", "angle"]), from = num(b.from, "A bend's from", 0, 10_000), to = num(b.to, "A bend's to", 0, 10_000);
      if (to - from < 0.01 || from < end) throw new No("Bends go from left to right, without overlapping.");
      end = to;
      return { from, to, angle: num(b.angle, "A bend's angle", -360, 360) };
    });
    return { d: path(s.d), x: s.x == null ? null : num(s.x, "A plate's x", -10_000, 10_000), y: s.y == null ? null : num(s.y, "A plate's y", -10_000, 10_000), warn: s.warn === true, z: num(s.z ?? 0, "A plate's z", -10_000, 10_000), thick: num(s.thick, "A plate's thick", 0.01, 1000), lines: path(s.lines ?? ""), bends };
  });
  if (bytes && bytes.length % 12) throw new No("points are x, y and z for each, in a Float32Array.");
  const points = bytes ? new Float32Array(bytes.slice().buffer) : new Float32Array();
  if (!points.every(Number.isFinite)) throw new No("A point isn't a number.");
  const all = points.length / 3;
  let from = 0;
  const part = (p: Record<string, unknown>, field: string, count: number): Part => {
    from += count;
    return { field, placed: p.placed == null ? null : readPlaced(p.placed, { min: 0.001, max: 100_000, reach: 100_000 }), fit: p.fit == null ? null : num(p.fit, "fit", 0), from: from - count, count };
  };
  if (o.parts != null && (o.placed != null || o.fit != null)) throw new No("With parts, placed and fit are each part's own.");
  const parts = o.parts == null ? [part(o, "", all)] : list(o.parts, "parts", 4).map((x) => {
    const p = object(x, "A part", ["field", "placed", "fit", "count"]), count = num(p.count, "A part's count", 0, all);
    if (typeof p.field !== "string" || !FIELD.test(p.field) || !Number.isInteger(count)) throw new No("A part needs the id of its place field, and how many points are its own.");
    return part(p, p.field, count);
  });
  if (from !== all) throw new No("The parts' counts must add up to the number of points.");
  return { solids, plates, points, parts, middle: o.middle === undefined ? [0, 0, 0] : three(o.middle, "middle") };
}

export function readPreview(v: unknown, pixels: Uint8Array | null = null): Preview {
  if (v === null) return { scene: null, values: {}, picture: null, image: null, rows: [], note: "", problem: "", off: [], texts: [], options: {} };
  const o = object(v, "The preview", ["width", "height", "shapes", "image", "rows", "note", "problem", "off", "texts", "options", "scene", "values"]);
  const off = list(o.off ?? [], "off", 40).map(String);
  const rows = list(o.rows ?? [], "rows", 50).map((r): [string, string] => { const [a, b] = list(r, "A row", 2); return [plain(String(a ?? ""), 60), plain(String(b ?? ""), 80)]; });
  let image: Pixels | null = null;
  if (o.image != null) {
    const i = object(o.image, "image", ["width", "height"]), width = num(i.width, "image.width", 1, 2048), height = num(i.height, "image.height", 1, 2048);
    if (pixels?.length !== width * height * 4) throw new No("image needs a width, a height and pixels: four bytes for each.");
    image = { width, height, pixels: new Uint8ClampedArray(pixels.buffer as ArrayBuffer, pixels.byteOffset, pixels.length) };
  }
  const texts = list(o.texts ?? [], "texts", 100).map((x): Words => {
    const s = object(x, "A text", ["text", "x", "y", "size", "align", "bold"]);
    return { text: plain(s.text, 200), x: num(s.x, "A text's x"), y: num(s.y, "A text's y"), size: num(s.size, "A text's size", 0.01), align: s.align === undefined ? "left" : oneOf(s.align, "align", ["left", "center", "right"]), bold: s.bold === true };
  });
  const options = Object.fromEntries(o.options == null ? [] : Object.entries(object(o.options, "options", Object.keys(o.options as object))).slice(0, 40).map(([id, l]) => [id, readOptions(l, `${plain(id, 40)}: `)]));
  const scene = o.scene == null ? null : readScene(o.scene, image ? null : pixels);
  const values = o.values == null ? {} : object(o.values, "values", Object.keys(o.values as object));
  const said = { scene, values, image, rows, note: plain(o.note, 200), problem: plain(o.problem, 200), off, texts, options };
  if (o.shapes === undefined) return { picture: null, ...said };
  return { picture: { width: num(o.width, "width", 0.001), height: num(o.height, "height", 0.001), shapes: readShapes(o.shapes) }, ...said };
}
