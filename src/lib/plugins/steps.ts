// Steps: what a plugin does at a set moment while PiLight waits for it, such as before a photo. The camera and focus code
// calls these; the plugin host fills in `stepping`, so that code doesn't depend on it.
import { ask } from "@tauri-apps/plugin-dialog";
import { canAutoFocus, canMeasureHeight, setMaterialHeight, setsOwnFocus } from "../actions/laser";
import { takesHeight } from "../caps";
import { t } from "../i18n";
import { getState, inTab, setState, toast } from "../store";
import { fmtLen } from "../units";

export const STEPS = ["photo.before", "photo.after", "focus.before", "focus.after", "focus.measure", "focus.instead"] as const;
export type StepAt = (typeof STEPS)[number];

/** What a plugin's step gave back */
export interface StepResult { value: unknown; pixels: Uint8Array | null }
/** A plugin with a step at one moment, for the laser in front */
export interface Stepper {
  plugin: string;
  name: string;
  title: string;
  /** `quiet`: not something the user pressed, so it can't open a window */
  run(info: Record<string, unknown>, pixels: ArrayBuffer | null, quiet: boolean): Promise<StepResult>;
}
export const stepping: { at(when: StepAt): Stepper[] } = { at: () => [] };

const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The plugins' parts before a photo or before focusing. Throws, with a message to show, if it's not to go on. */
export async function before(when: "photo.before" | "focus.before") {
  const { tabId, session } = getState();
  for (const p of stepping.at(when)) {
    let r: StepResult;
    try { r = await p.run({}, null, false); } catch (e) { throw new Error(`${p.name}: ${said(e)}`); }
    if (r.value === false) throw new Error(t("Canceled in {name}.", { name: p.name }));
    // its window may have been open for a while
    if (getState().tabId !== tabId || getState().session !== session) throw new Error(t("Another laser or design came to the front meanwhile. Try again."));
  }
}

/** The bed photo as plugins make it: the same size, with other colors. Null: none of them changed it. */
export async function retouched(img: ImageData, mmPerPixel: number, quiet: boolean): Promise<Uint8ClampedArray<ArrayBuffer> | null> {
  let now: Uint8ClampedArray<ArrayBuffer> | null = null;
  for (const p of stepping.at("photo.after")) {
    const from: Uint8ClampedArray = now ?? img.data;
    let r: StepResult;
    try { r = await p.run({ width: img.width, height: img.height, mmPerPixel }, from.slice().buffer as ArrayBuffer, quiet); } catch (e) { throw new Error(`${p.name}: ${said(e)}`); }
    if (r.pixels) {
      if (r.pixels.length !== img.data.length) throw new Error(`${p.name}: ${t("The image it gave back has another size.")}`);
      now = new Uint8ClampedArray(r.pixels);
      // where the photo ends stays as it was
      for (let i = 3; i < now.length; i += 4) now[i] = img.data[i];
    }
  }
  return now;
}

export const MOST_HEIGHT = 80; // mm, as in the height field
const heightOf = (v: unknown): number => {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > MOST_HEIGHT) throw new Error(t("It didn't give a height from 0 to {most} mm.", { most: String(MOST_HEIGHT) }));
  return Math.round(v * 10) / 10;
};

/** A height from a plugin is only used once the user has said yes: the laser moves its head or bed for it. */
async function offered(p: Stepper, v: unknown) {
  const h = heightOf(v), s = getState(), { units, tabId, machine } = s;
  const yes = await ask(t("{name} says the material height is {height}.\n\nThe laser focuses for this height, and too low a height can make the head touch the material. Use it?", { name: p.name, height: fmtLen(h, units) }),
    { title: t("Material height"), kind: "info", okLabel: t("Use It"), cancelLabel: t("Cancel") });
  if (yes && getState().tabId === tabId && getState().machine?.id === machine?.id) setMaterialHeight(h);
}

/** The laser has measured the material: plugins may suggest another height. */
export async function measured() {
  for (const p of stepping.at("focus.after")) {
    const height = getState().materialHeight;
    try {
      const { value } = await p.run({ height }, null, false);
      if (value != null && value !== false && heightOf(value) !== height) await offered(p, value);
    } catch (e) {
      toast(`${p.name}: ${said(e)}`, "error");
    }
  }
}

/** A plugin's own way to measure, from its button beside Measure */
export async function measureWith(p: Stepper) {
  try {
    const { value } = await p.run({ height: getState().materialHeight }, null, false);
    if (value != null && value !== false) await offered(p, value);
  } catch (e) {
    toast(`${p.name}: ${said(e)}`, "error");
  }
}

// ---- focusing instead of PiLight (the user, 2026-12-26): any number of plugins can do something before or after, but only
// one of them, or PiLight, focuses a laser. With more than one way the user picks, for each laser.

const PICKED = "pilight.focusWith";
const picks = (): Record<string, unknown> => { try { const v = JSON.parse(localStorage.getItem(PICKED) ?? "{}"); return v && typeof v === "object" ? v : {}; } catch { return {}; } };
export function focusWith(who: string) {
  const { machine } = getState();
  if (!machine) return;
  try { localStorage.setItem(PICKED, JSON.stringify({ ...picks(), [machine.id]: who })); } catch { /* not kept, then */ }
  setState({}); // the buttons look again
}
export const PILIGHT = "pilight";
/** Who can focus this laser, and who does: a plugin, PiLight, or null (more than one plugin could, and the user hasn't picked) */
export function focusWays(s = getState()): { plugins: Stepper[]; own: boolean; now: Stepper | typeof PILIGHT | null } {
  const plugins = stepping.at("focus.instead");
  if (!plugins.length) return { plugins, own: true, now: PILIGHT };
  const pick = s.machine && picks()[s.machine.id], own = canAutoFocus(s) || canMeasureHeight(s) || takesHeight(s.machine) || pick === PILIGHT;
  // picked PiLight: a plugin never takes over for it, also when the laser isn't connected and can't focus right now
  if (pick === PILIGHT) return { plugins, own, now: PILIGHT };
  return { plugins, own, now: plugins.find((p) => p.plugin === pick) ?? (plugins.length === 1 ? plugins[0] : null) };
}

/** Who focuses, for what's on screen to follow */
export const focusKey = (s = getState()) => { const { now } = focusWays(s); return now === null || now === PILIGHT ? now : now.plugin; };
/** The plugin focusing right now: the head may be moving, so nothing else starts */
let focusing: string | null = null;
export function pluginFocusing(): boolean {
  if (focusing === null) return false;
  toast(t("Wait until {name} has focused the laser.", { name: focusing }), "info");
  return true;
}

/** The user pressed Focus on a laser a plugin focuses. If it fails PiLight doesn't focus as well: the head could move twice. */
export async function focusByPlugin(p: Stepper) {
  const { tabId, measuring, progress, framing } = getState();
  if (measuring || pluginFocusing()) return;
  if (framing) return toast(t("The laser is still framing. Press Stop first."), "error");
  if (progress?.running) return toast(t("The laser is still running a job. Stop it or wait for it to finish."), "error");
  let ready = false;
  focusing = p.name;
  setState({ measuring: true });
  try {
    await before("focus.before");
    ready = true;
    const { value } = await p.run({ height: getState().materialHeight }, null, false);
    if (value === false) return toast(t("Canceled in {name}.", { name: p.name }));
    const height = typeof value === "number" ? heightOf(value) : null;
    toast(t("{name} focused the laser.", { name: p.name }));
    // jobs only use the height on lasers that focus for it
    if (height !== null && getState().tabId === tabId && setsOwnFocus()) { await offered(p, height); await measured(); }
  } catch (e) {
    // one that stopped it beforehand is already named
    toast(ready ? `${p.name}: ${said(e)}` : said(e), "error");
  } finally {
    focusing = null;
    inTab(tabId, () => setState({ measuring: false }));
  }
}
