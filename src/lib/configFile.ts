// All of PiLight's settings in one file (PiLight#264: "configure one PC, put the file on a network share, import on the
// others"). `.piconfig` (JSON): preferences, themes and icons, devices with everything calibrated on them, the Material
// Library with its photos, and the Art Library. Left out: sign-ins, keys and pairing codes, unsaved work, recent files,
// job history and logs. Plugins are locked to the computer they were installed on, so only their names go along.
// Only what's named here is ever read from a file. Pure, tested in scripts/test-config.ts; actions/config.ts carries it out.
import { t } from "./i18n";
import type { MaterialEntry } from "./library";

export const CONFIG_EXT = "piconfig";
const VERSION = 1;

export const PARTS = ["prefs", "devices", "materials", "art"] as const;
export type Part = (typeof PARTS)[number];

/** What each part keeps in the window's own storage. A name ending in "." stands for every name that starts with it. */
export const KEYS: Record<Part, readonly string[]> = {
  prefs: [
    "pilight.prefs", "pilight.units", "pilight.toolbars", "pilight.dock", "pilight.nesting", "pilight.sizeLock", "pilight.selectedOnly",
    "pilight.focusWith", "pilight.uiScale", "pilight.imgadj.material", "pilight.recentFonts", "pilight.opt.",
  ],
  devices: ["pilight.burnScales.", "pilight.scaled.", "pilight.simOnBed"],
  materials: ["pilight.simMaterials", "pilight.layerColorDefaults"],
  art: [],
};
/** …and in files of its own in the app's data folder */
export const FILES: Record<Part, readonly string[]> = {
  prefs: [],
  devices: ["machines.json", "camera.json", "devices.json", "vendors.json", "setup-checks.json", "macros.json"],
  materials: [],
  art: ["artlib.json"],
};
/** Preferences that stay as they are on each computer: which address its saved AI key is for, and what AI assistants may do there */
const STAYS = ["aiKeyFor", "mcpEnabled", "mcpAllowMotion"] as const;

export interface ConfigFile {
  pilightConfig: number;
  /** when (ISO) and by which PiLight */
  saved: string;
  app: string;
  kept: Record<string, string>;
  files: Record<string, unknown>;
  /** the user's own theme files: name and text */
  themes: [string, string][];
  /** the user's icon sets: name, then each icon's id and SVG */
  icons: [string, [string, string][]][];
  materials: MaterialEntry[];
  plugins: { id: string; name: string }[];
  /** imported art libraries: too big to go inside, so the backup is a ZIP with this file and each of theirs */
  libraries?: { id: string; name: string; count: number }[];
  /** where this settings file was opened from (not saved in it); unset: the libraries named are this computer's own */
  from?: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const pairs = (v: unknown): [string, string][] => (Array.isArray(v) ? v.filter((x): x is [string, string] => Array.isArray(x) && x.length === 2 && str(x[0]) && typeof x[1] === "string") : []);

export const keyIn = (part: Part, key: string) => KEYS[part].some((k) => (k.endsWith(".") ? key.startsWith(k) && key.length > k.length : key === k));
const partOfKey = (key: string) => PARTS.find((p) => keyIn(p, key));
const partOfFile = (name: string) => PARTS.find((p) => FILES[p].includes(name));

/** The saved preferences without what belongs to one computer; `here`: that computer's own, put in their place. */
export function movePrefs(raw: string, here?: string | null): string {
  const read = (s?: string | null) => { try { const v = JSON.parse(s ?? "null"); return isObj(v) ? v : {}; } catch { return {}; } };
  const p = read(raw), mine = read(here);
  for (const k of STAYS) {
    delete p[k];
    if (mine[k] !== undefined) p[k] = mine[k];
  }
  return JSON.stringify(p);
}

export function makeConfig(c: Omit<ConfigFile, "pilightConfig">): ConfigFile {
  const kept = Object.fromEntries(Object.entries(c.kept).filter(([k]) => partOfKey(k)).map(([k, v]) => [k, k === "pilight.prefs" ? movePrefs(v) : v]));
  return { pilightConfig: VERSION, ...c, kept };
}

/** "PiLight settings 2026-12-29.piconfig" */
export const configName = (day: string) => `PiLight settings ${day}.${CONFIG_EXT}`;

/** A laser with enough to it that PiLight can show it (`fillMachine` adds what older ones lack) */
const isLaser = (m: unknown) => isObj(m) && str(m.id) && str(m.name) && Number(m.bedW) > 0 && Number(m.bedH) > 0;

/** What a file holds in place of one of PiLight's own, or undefined if it isn't what belongs there. */
function readFile(name: string, v: unknown): unknown {
  if (name === "devices.json" || name === "vendors.json") return Array.isArray(v) ? v.filter(isObj) : undefined;
  if (!isObj(v)) return undefined;
  if (name === "artlib.json") return Array.isArray(v.entries) ? { ...v, entries: v.entries.filter(isObj) } : undefined;
  if (name === "camera.json") return v.calibs === undefined || isObj(v.calibs) ? v : undefined;
  if (name !== "machines.json") return v;
  const overrides = isObj(v.overrides) ? Object.fromEntries(Object.entries(v.overrides).filter(([, m]) => isObj(m))) : {};
  return { ...v, overrides, custom: Array.isArray(v.custom) ? v.custom.filter(isLaser) : [], ...(Array.isArray(v.mine) ? { mine: v.mine.filter(str) } : {}) };
}

/** Reads a settings file; throws what's wrong with it, in words. Anything PiLight doesn't know is left out. */
export function readConfig(raw: string): ConfigFile {
  let v: Partial<ConfigFile>;
  try { v = JSON.parse(raw); } catch { throw new Error(t("That settings file can't be read. It may be damaged or incomplete.")); }
  if (!isObj(v) || typeof v.pilightConfig !== "number") throw new Error(t("That isn't a PiLight settings file."));
  if (v.pilightConfig > VERSION) throw new Error(t("That settings file was made by a newer PiLight. Update PiLight, then try again."));
  const files: Record<string, unknown> = {};
  for (const [name, f] of Object.entries(isObj(v.files) ? v.files : {})) {
    const ok = partOfFile(name) ? readFile(name, f) : undefined;
    if (ok !== undefined) files[name] = ok;
  }
  const libraries = Array.isArray(v.libraries)
    ? v.libraries.filter((l) => isObj(l) && str(l.name) && typeof l.id === "string" && /^lb\w+$/.test(l.id)).map((l) => ({ id: l.id, name: l.name, count: Number(l.count) || 0 }))
    : undefined;
  return {
    ...(libraries ? { libraries } : {}),
    pilightConfig: VERSION,
    saved: str(v.saved) ? v.saved : "",
    app: str(v.app) ? v.app : "",
    kept: Object.fromEntries(Object.entries(isObj(v.kept) ? v.kept : {}).filter((x): x is [string, string] => typeof x[1] === "string" && !!partOfKey(x[0]))),
    files,
    themes: pairs(v.themes).filter(([n]) => /\.json$/i.test(n)),
    icons: (Array.isArray(v.icons) ? v.icons : []).filter((x) => Array.isArray(x) && str(x[0])).map((x): [string, [string, string][]] => [x[0], pairs(x[1])]),
    materials: (Array.isArray(v.materials) ? v.materials : []).filter((e) => isObj(e) && str(e.id) && isObj(e.settings) && typeof e.material === "string"),
    plugins: (Array.isArray(v.plugins) ? v.plugins : []).filter((p) => isObj(p) && str(p.id) && str(p.name)).map(({ id, name }) => ({ id, name })),
  };
}

/** How many of each it holds: devices on the list, material settings, drawings; for preferences 1 or 0. */
export function countIn(c: ConfigFile, part: Part): number {
  if (part === "prefs") return Object.keys(c.kept).some((k) => partOfKey(k) === "prefs") || c.themes.length || c.icons.length ? 1 : 0;
  if (part === "materials") return c.materials.length;
  if (part === "art") return ((c.files["artlib.json"] as { entries?: unknown[] } | undefined)?.entries ?? []).length + (c.libraries ?? []).reduce((n, l) => n + l.count, 0);
  const m = c.files["machines.json"] as { mine?: string[]; custom?: unknown[]; overrides?: object } | undefined;
  return m ? m.mine?.length ?? (m.custom?.length ?? 0) + Object.keys(m.overrides ?? {}).length : 0;
}

/** What to write for these parts. A key or file of a part that isn't in the settings file goes (null), so the part ends up
 *  as it was where the file was made. `here`: every name in the window's storage now, and its preferences. */
export function writesFor(c: ConfigFile, parts: Part[], here: { keys: string[]; prefs: string | null }): { keys: [string, string | null][]; files: [string, string][] } {
  const keys: [string, string | null][] = [], files: [string, string][] = [];
  for (const part of parts) {
    for (const k of here.keys) if (keyIn(part, k) && !(k in c.kept)) keys.push([k, null]);
    for (const [k, v] of Object.entries(c.kept)) if (keyIn(part, k)) keys.push([k, k === "pilight.prefs" ? movePrefs(v, here.prefs) : v]);
    for (const f of FILES[part]) files.push([f, f in c.files ? JSON.stringify(c.files[f]) : ""]);
  }
  return { keys, files };
}
