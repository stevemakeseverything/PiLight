// Fields and pictures a plugin asks for, in its window (`pilight.ui.form`), its panels and a layer's settings, checked.
// The plugin describes them, and PiLight draws them (ui/PluginFields.tsx); nothing of the plugin's is ever used as HTML or
// as a style.
import { No, num, object, oneOf, plain } from "./check";

export type Value = number | string | boolean;
export type Values = Record<string, Value>;
interface Base { id: string; label: string; hint: string }
export type Field =
  | (Base & { type: "number" | "slider"; value: number; min: number; max: number; step: number; unit: string; whole: boolean })
  | (Base & { type: "check"; value: boolean })
  | (Base & { type: "choice"; value: string; options: { value: string; label: string }[] })
  | (Base & { type: "text"; value: string; most: number })
  | (Base & { type: "color"; value: string })
  | { type: "note"; text: string }
  /** panels only: pressing it runs the plugin's `press` */
  | { type: "button"; id: string; label: string; hint: string };
export interface Form { title: string; text: string; ok: string; fields: Field[] }

/** How a picture's lines look: PiLight picks the colors, so they fit the theme */
export const LOOKS = ["line", "accent", "faint", "fill"] as const;
export interface Picture { width: number; height: number; shapes: { d: string; look: (typeof LOOKS)[number] }[] }
/** What the plugin says of the values as they are: a picture, a line under it, or why they can't be used */
export interface Preview { picture: Picture | null; rows: [string, string][]; note: string; problem: string }

const FIELD = /^[a-zA-Z][a-zA-Z0-9]{0,40}$/;
const UNITS = ["mm", "%", "°", "×", "s"];
const PATH = /^[MmLlHhVvCcSsQqTtAaZz\d.,+\-\seE]*$/;
const MOST_PATH = 1_000_000;
const list = (v: unknown, what: string, most: number): unknown[] => {
  if (!Array.isArray(v) || v.length > most) throw new No(`${what} must be a list of at most ${most}.`);
  return v;
};

function field(v: unknown, buttons: boolean): Field {
  const type = oneOf((v as { type?: unknown } | null)?.type, "A field's type", ["number", "slider", "check", "choice", "text", "color", "note", ...(buttons ? ["button" as const] : [])]);
  if (type === "note") return { type, text: plain(object(v, "A note", ["type", "text"]).text, 300) };
  const more = { number: ["min", "max", "step", "unit", "whole"], slider: ["min", "max", "step", "unit", "whole"], check: [], choice: ["options"], text: ["most"], color: [], button: [] }[type];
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
  if (type === "choice") {
    const options = list(o.options, `${what}options`, 300).map((x) => {
      const c = typeof x === "string" ? { value: x, label: x } : object(x, `${what}an option`, ["value", "label"]);
      if (typeof c.value !== "string" || c.value.length > 200) throw new No(`${what}an option's value must be a text.`);
      return { value: c.value, label: plain(c.label, 80) || plain(c.value, 80) };
    });
    if (!options.length || new Set(options.map((x) => x.value)).size !== options.length) throw new No(`${what}give each option its own value.`);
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
export function readFields(v: unknown, buttons = false): Field[] {
  const fields = list(v, "fields", 40).map((x) => field(x, buttons)), ids = fields.flatMap((f) => (f.type === "note" ? [] : [f.id]));
  if (new Set(ids).size !== ids.length) throw new No("Two fields have the same id.");
  return fields;
}

export function readForm(v: unknown): Form {
  const o = object(v, "The window", ["title", "text", "ok", "fields", "values"]);
  let fields = readFields(o.fields);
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

export function readPreview(v: unknown): Preview {
  if (v === null) return { picture: null, rows: [], note: "", problem: "" };
  const o = object(v, "The preview", ["width", "height", "shapes", "rows", "note", "problem"]);
  const rows = list(o.rows ?? [], "rows", 50).map((r): [string, string] => { const [a, b] = list(r, "A row", 2); return [plain(String(a ?? ""), 60), plain(String(b ?? ""), 80)]; });
  const said = { rows, note: plain(o.note, 200), problem: plain(o.problem, 200) };
  if (o.shapes === undefined) return { picture: null, ...said };
  return { picture: { width: num(o.width, "width", 0.001), height: num(o.height, "height", 0.001), shapes: readShapes(o.shapes) }, ...said };
}
