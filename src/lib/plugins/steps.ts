// Steps: what a plugin does at a set moment while PiLight waits for it, such as before a photo. The camera and focus code
// calls these; the plugin host fills in `stepping`, so that code doesn't depend on it.
import { ask } from "@tauri-apps/plugin-dialog";
import { setMaterialHeight } from "../actions/laser";
import { t } from "../i18n";
import { getState, toast } from "../store";
import { fmtLen } from "../units";

export const STEPS = ["photo.before", "photo.after", "focus.before", "focus.after", "focus.measure"] as const;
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
      if (r.pixels.length !== img.data.length) throw new Error(`${p.name}: ${t("The picture it gave back has another size.")}`);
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
