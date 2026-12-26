// Fields and pictures a plugin asks for, in its window (`pilight.ui.form`), its panels and a layer's settings, checked.
// The plugin describes them, and PiLight draws them (ui/PluginFields.tsx); nothing of the plugin's is ever used as HTML or
// as a style.
import { No, num, object, oneOf, plain } from "./check";

/** One stroke of a brush: which kind, how wide, and where it went (x, y, x, y, …), in the picture's pixels */
export interface Stroke { kind: string; size: number; points: number[] }
export type Value = number | string | boolean | Stroke[];
export type Values = Record<string, Value>;
interface Base { id: string; label: string; hint: string }
export type Field =
  | (Base & { type: "number" | "slider"; value: number; min: number; max: number; step: number; unit: string; whole: boolean })
  | (Base & { type: "check"; value: boolean })
  | (Base & { type: "choice"; value: string; options: { value: string; label: string }[] })
  | (Base & { type: "text"; value: string; most: number })
  | (Base & { type: "color"; value: string })
  /** windows only: the user paints on the picture beside the fields, with one of these kinds of stroke */
  | (Base & { type: "brush"; value: Stroke[]; size: number; options: { value: string; label: string }[] })
  | { type: "note"; text: string }
  /** panels only: pressing it runs the plugin's `press` */
  | { type: "button"; id: string; label: string; hint: string };
export interface Form { title: string; text: string; ok: string; fields: Field[] }

/** How a picture's lines look: PiLight picks the colors, so they fit the theme */
export const LOOKS = ["line", "accent", "faint", "fill"] as const;
export interface Picture { width: number; height: number; shapes: { d: string; look: (typeof LOOKS)[number] }[] }
/** A picture made of pixels, under the shapes */
export interface Pixels { width: number; height: number; pixels: Uint8ClampedArray<ArrayBuffer> }
/** What the plugin says of the values as they are: a picture, a line under it, or why they can't be used */
export interface Preview { picture: Picture | null; image: Pixels | null; rows: [string, string][]; note: string; problem: string }

const FIELD = /^[a-zA-Z][a-zA-Z0-9]{0,40}$/;
const UNITS = ["mm", "%", "°", "×", "s"];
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

function field(v: unknown, buttons: boolean, brush: boolean): Field {
  const type = oneOf((v as { type?: unknown } | null)?.type, "A field's type", ["number", "slider", "check", "choice", "text", "color", "note", ...(buttons ? ["button" as const] : []), ...(brush ? ["brush" as const] : [])]);
  if (type === "note") return { type, text: plain(object(v, "A note", ["type", "text"]).text, 300) };
  const more = { number: ["min", "max", "step", "unit", "whole"], slider: ["min", "max", "step", "unit", "whole"], check: [], choice: ["options"], text: ["most"], color: [], button: [], brush: ["options", "size"] }[type];
  const o = object(v, "A field", ["type", "id", "label", "hint", "value", ...more]);
  if (typeof o.id !== "string" || !FIELD.test(o.id)) throw new No("A field's id is letters and numbers, starting with a letter.");
  const base = { id: o.id, label: plain(o.label, 60) || o.id, hint: plain(o.hint, 200) }, what = `${o.id}: `;
  if (type === "number" || type === "slider") {
    if (type === "slider" && (o.min === undefined || o.max === undefined)) throw new No(`${what}a slider needs min and max.`);
    const min = num(o.min ?? -100_000, `${what}min`), max = num(o.max ?? 100_000, `${what}max`), whole = o.whole === true;
    if (max <= min) throw new No(`${what}max must be more than min.`);
    const step = num(o.step ?? (whole || max - min > 20 ? 1 : 0.1), `${what}step`, 0.001), value = Math.min(max, Math.max(min, num(o.value ?? min, `${what}value`)));
    return { ...base, type, min, max, step, value: whole ? Math.round(value) : value, unit: o.unit === undefined ? "" : oneOf(o.unit, `${what}unit`, UNITS), whole };
  }
  if (type === "button") return { ...base, type };
  if (type === "check") return { ...base, type, value: o.value === true };
  if (type === "choice" || type === "brush") {
    const options = list(o.options, `${what}options`, 300).map((x) => {
      const c = typeof x === "string" ? { value: x, label: x } : object(x, `${what}an option`, ["value", "label"]);
      if (typeof c.value !== "string" || c.value.length > 200) throw new No(`${what}an option's value must be a text.`);
      return { value: c.value, label: plain(c.label, 80) || plain(c.value, 80) };
    });
    if (!options.length || new Set(options.map((x) => x.value)).size !== options.length) throw new No(`${what}give each option its own value.`);
    if (type === "brush") return { ...base, type, options, size: num(o.size ?? 40, `${what}size`, BRUSH.min, BRUSH.max), value: readStrokes(o.value ?? [], options.map((x) => x.value)) };
    return { ...base, type, options, value: options.find((x) => x.value === o.value)?.value ?? options[0].value };
  }
  if (type === "text") {
    const most = num(o.most ?? 200, `${what}most`, 1, 2000);
    return { ...base, type, most, value: plain(o.value, most) };
  }
  if (o.value !== undefined && !(typeof o.value === "string" && /^#[0-9a-fA-F]{6}$/.test(o.value))) throw new No(`${what}a color is #rrggbb.`);
  return { ...base, type, value: (o.value as string | undefined) ?? "#000000" };
}

/** A list of fields. `buttons`: they may have buttons among them (a panel) */
export function readFields(v: unknown, buttons = false, brush = false): Field[] {
  const fields = list(v, "fields", 40).map((x) => field(x, buttons, brush)), ids = fields.flatMap((f) => (f.type === "note" ? [] : [f.id]));
  if (new Set(ids).size !== ids.length) throw new No("Two fields have the same id.");
  if (fields.filter((f) => f.type === "brush").length > 1) throw new No("A window can have one brush.");
  return fields;
}

export function readForm(v: unknown): Form {
  const o = object(v, "The window", ["title", "text", "ok", "fields", "values"]);
  let fields = readFields(o.fields, false, true);
  // the values to start with, such as those of what's being edited: any that don't fit are left as the fields have them
  if (o.values != null) { const at = valuesOf(fields, o.values); fields = fields.map((f) => ("value" in f ? ({ ...f, value: at[f.id] } as Field) : f)); }
  if (!fields.length) throw new No("The window has no fields.");
  const title = plain(o.title, 60);
  if (!title) throw new No("The window has no title.");
  return { title, text: plain(o.text, 500), ok: plain(o.ok, 24), fields };
}

/** The fields' values: those in `saved` (from a project or an older version of the plugin, so any of them may be
 *  missing or wrong), and else what each starts with */
export const valuesOf = (fields: Field[], saved?: unknown): Values => {
  const from = (saved && typeof saved === "object" ? saved : {}) as Record<string, unknown>;
  return Object.fromEntries(fields.flatMap((f): [string, Value][] => {
    if (f.type === "note" || f.type === "button") return [];
    const v = Object.prototype.hasOwnProperty.call(from, f.id) ? from[f.id] : undefined;
    if (f.type === "brush") { try { return [[f.id, readStrokes(v, f.options.map((o) => o.value))]]; } catch { return [[f.id, f.value]]; } }
    if (typeof v !== typeof f.value) return [[f.id, f.value]];
    if (f.type === "number" || f.type === "slider") {
      const n = Number.isFinite(v) ? Math.min(f.max, Math.max(f.min, v as number)) : f.value;
      return [[f.id, f.whole ? Math.round(n) : n]];
    }
    if (f.type === "choice") return [[f.id, f.options.some((o) => o.value === v) ? (v as string) : f.value]];
    if (f.type === "text") return [[f.id, plain(v, f.most)]];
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

export function readPreview(v: unknown, pixels: Uint8Array | null = null): Preview {
  if (v === null) return { picture: null, image: null, rows: [], note: "", problem: "" };
  const o = object(v, "The preview", ["width", "height", "shapes", "image", "rows", "note", "problem"]);
  const rows = list(o.rows ?? [], "rows", 50).map((r): [string, string] => { const [a, b] = list(r, "A row", 2); return [plain(String(a ?? ""), 60), plain(String(b ?? ""), 80)]; });
  let image: Pixels | null = null;
  if (o.image != null) {
    const i = object(o.image, "image", ["width", "height"]), width = num(i.width, "image.width", 1, 2048), height = num(i.height, "image.height", 1, 2048);
    if (pixels?.length !== width * height * 4) throw new No("image needs a width, a height and pixels: four bytes for each. Only a window can show one.");
    image = { width, height, pixels: new Uint8ClampedArray(pixels.buffer as ArrayBuffer, pixels.byteOffset, pixels.length) };
  }
  const said = { image, rows, note: plain(o.note, 200), problem: plain(o.problem, 200) };
  if (o.shapes === undefined) return { picture: null, ...said };
  return { picture: { width: num(o.width, "width", 0.001), height: num(o.height, "height", 0.001), shapes: readShapes(o.shapes) }, ...said };
}
