// Lasers. PiLight ships a catalog of machine profiles (from the Rust side);
// "My Lasers" is the list the user has set up with the Add Laser wizard, and
// is all the Laser panel offers. Kept in machines.json in the app data folder:
// lasers added from scratch in full, and edits to catalog profiles as
// differences, so improved defaults in later versions still come through.
import { invoke } from "@tauri-apps/api/core";
import { getState, setState, toast } from "./store";
import { t } from "./i18n";
import type { Machine } from "./types";
import { knownFacts } from "./knownLasers";
import { connKindsFor } from "./connKinds";
import { removedLike, withRemoved, type RemovedLaser } from "./keptLaser";
import { fillDriverOptions, updateFromDevice } from "./pidev/deviceUpdates";

interface Saved {
  overrides: Record<string, Partial<Machine>>;
  custom: Machine[];
  last?: string;
  /** ids of the user's lasers, in the order they were added */
  mine?: string[];
  /** lasers taken off the list, to give their calibration back if added again (keptLaser.ts) */
  removed?: RemovedLaser[];
}

interface Cache {
  saved: Saved;
  presets: Record<string, Machine>;
  lastJson: string;
  loaded: boolean;
}
// Survive Vite HMR reloads so editing this file while dev is running can never reset `saved` to empty and wipe machines.json
const g = globalThis as { __pilightMachineCache?: Cache };
const cache: Cache = (g.__pilightMachineCache ??= { saved: { overrides: {}, custom: [] }, presets: {}, lastJson: "", loaded: false });

export async function loadMachineSettings() {
  try {
    const raw = await invoke<string>("appdata_load", { name: "machines.json" });
    const v = raw.trim() ? JSON.parse(raw) : {};
    cache.saved = {
      overrides: v.overrides ?? {}, custom: Array.isArray(v.custom) ? v.custom : [], last: v.last,
      mine: Array.isArray(v.mine) ? v.mine : undefined,
      removed: Array.isArray(v.removed) ? v.removed : undefined,
    };
    cache.lastJson = JSON.stringify(cache.saved);
  } catch {
    cache.saved = { overrides: {}, custom: [] };
  } finally {
    cache.loaded = true;
  }
}

/** Fields added since a laser was saved get sensible values. */
export function fillMachine(m: Machine): Machine {
  // virtual lasers saved before 2026-12-03 say `simulator: true`
  const { simulator, ...rest } = m as Machine & { simulator?: boolean };
  return ownConnection(startsWhereDrawn({
    maxHeight: 0, autoFocus: false, camera: false, homeOnConnect: false, connKind: "virtual", address: "",
    ...rest,
    ...(simulator && rest.virtualLaser === undefined ? { virtualLaser: true } : {}),
    // what its manufacturer's file left out (the Bambu Lab R1 is CO2, not the diode PiLight guessed)
    ...knownFacts(rest),
    ...jczDelays(rest),
  }));
}

/** A galvo's head doesn't move and it never says where its beam is, so a job can't start at the "current position": kept from
 *  before it wasn't offered, it refused every job (PiLight#331). The job goes where it's drawn, as its frame did. */
function startsWhereDrawn(m: Machine): Machine {
  return m.motion === "galvo" && m.startFrom?.mode === "current" ? { ...m, startFrom: { ...m.startFrom, mode: "absolute" } } : m;
}

/** A saved connection the laser's driver doesn't offer (a galvo once saved as "serial" with a port from long ago, or
 *  the "virtual" filled in for lasers saved without one) becomes the driver's first (its network one, keeping the
 *  address, for a network laser), with no address otherwise: what the Laser
 *  pane showed for it anyway, and it never connects by itself there (`connectionOf`). */
export function ownConnection(m: Machine): Machine {
  const ks = connKindsFor(m);
  if (ks.some(([k]) => k === m.connKind)) return m;
  // a network laser moved to a driver with another network connection (an Aliencell X1 saved on GRBL's "tcp", now
  // on its own "aliencell") keeps its address, less a port the old connection named
  const onNet = (k?: string) => k === "tcp" || k === "aliencell" || k === "wecreat" || k === "ruida" || k === "xtool-v2" || k === "xtool-wifi";
  const net = ks.find(([k]) => onNet(k));
  if (net && onNet(m.connKind) && m.address) return { ...m, connKind: net[0], address: m.address.replace(/:\d+$/, "") };
  return { ...m, connKind: ks[0][0], address: "" };
}

/** JCZ lasers saved on 2026-12-04 before the delays were in µs: the Omni 1's recorded words (polygon 10, end 30,
 *  jump 8) become LightBurn's µs values they stood for (100, 300, 10 / 85). */
function jczDelays(m: Machine): Partial<Machine> {
  const g = m.galvo;
  if (m.controller !== "bjjcz" || !g || g.polygonDelay !== 10 || g.endDelay !== 30 || g.minJumpDelay !== 8) return {};
  return { galvo: { ...g, polygonDelay: 100, endDelay: 300, minJumpDelay: 10, maxJumpDelay: 85, jumpDistanceLimit: 10 } };
}

/** A machine as the user has it: preset + their changes. */
export const withOverrides = (m: Machine): Machine => {
  const o = cache.saved.overrides[m.id];
  if (!o) return fillMachine(m);
  return fillMachine({ ...m, ...o, rotary: { ...m.rotary, ...o.rotary }, startFrom: { ...m.startFrom, ...o.startFrom, headX: 0, headY: 0 } });
};

export const isCustom = (id: string) => !cache.presets[id];

/** The catalog profiles, as shipped (for the Add Laser wizard). */
export const catalog = (): Machine[] => Object.values(cache.presets).map(fillMachine);

/**
 * Built-in profiles in, the user's lasers out. The first time this version
 * runs, "my lasers" becomes everything the user had set up or used.
 */
export function machineList(list: Machine[]): Machine[] {
  cache.presets = Object.fromEntries(list.map((m) => [m.id, m]));
  const base = list[0];
  const custom = cache.saved.custom.map((c) => fillMachine({ ...base, ...c, rotary: { ...base.rotary, ...c.rotary }, startFrom: { ...base.startFrom, ...c.startFrom } }));
  const all = [...list.map(withOverrides), ...custom];
  if (!cache.saved.mine) {
    const ids = [...cache.saved.custom.map((c) => c.id), ...Object.keys(cache.saved.overrides), ...(cache.saved.last ? [cache.saved.last] : [])];
    cache.saved.mine = [...new Set(ids)].filter((id) => all.some((m) => m.id === id));
    persist();
  }
  return cache.saved.mine.map((id) => all.find((m) => m.id === id)).filter((m): m is Machine => !!m);
}

export const lastMachineId = () => cache.saved.last;

function persist() {
  if (!cache.loaded) return;
  const json = JSON.stringify(cache.saved);
  if (json === cache.lastJson) return;
  cache.lastJson = json;
  invoke("appdata_save", { name: "machines.json", json }).catch((e) => {
    // tried again with the next change
    if (cache.lastJson === json) cache.lastJson = "";
    toast(t("Couldn't save the device settings: {e}", { e: String(e) }), "error");
  });
}

/** Remember a machine's settings (called whenever it changes). */
export function rememberMachine(m: Machine | null) {
  if (!m) return;
  const clean: Machine = { ...m, startFrom: { ...m.startFrom, headX: 0, headY: 0 } };
  const p = cache.presets[m.id];
  if (!p) {
    cache.saved.custom = cache.saved.custom.some((c) => c.id === m.id) ? cache.saved.custom.map((c) => (c.id === m.id ? clean : c)) : [...cache.saved.custom, clean];
  } else {
    // only what differs from the built-in profile
    const diff: Partial<Machine> = {};
    const pf = fillMachine(p);
    for (const k of Object.keys(clean) as (keyof Machine)[]) {
      if (k === "id") continue;
      if (JSON.stringify(clean[k]) !== JSON.stringify(pf[k])) (diff as Record<string, unknown>)[k] = clean[k];
    }
    if (Object.keys(diff).length) cache.saved.overrides[m.id] = diff;
    else delete cache.saved.overrides[m.id];
  }
  if (!cache.saved.mine?.includes(m.id)) cache.saved.mine = [...(cache.saved.mine ?? []), m.id];
  persist();
}

/** Note which machine is in use, so it's picked again next launch. */
export function rememberChoice(id: string) {
  if (cache.saved.last === id) return;
  cache.saved.last = id;
  persist();
}

/** Update the current machine (and keep the machine list in sync). */
export function patchMachine(patch: Partial<Machine>) {
  const m = getState().machine;
  if (!m) return;
  saveMachine({ ...m, ...patch });
}

/** Store a whole machine (new or edited), add it to My Lasers and make it current. */
export function saveMachine(next: Machine) {
  const { machine: was, connected, session } = getState();
  // a laser just set up from a device file remembers what the device gave it
  next = fillDriverOptions(catalog(), next) ?? next;
  if (!next.deviceBase && !next.virtualLaser) next = updateFromDevice(catalog(), next)?.machine ?? next;
  setState((s) => ({
    machine: next,
    machines: s.machines.some((x) => x.id === next.id) ? s.machines.map((x) => (x.id === next.id ? next : x)) : [...s.machines, next],
    output: null,
  }));
  // connected with the old ones, the head would be shown in the wrong place until it reconnects (PiLight#238), and a
  // Marlin laser would still be switched the old way
  if (connected && was?.id === next.id && (PLACE.some((k) => (was[k] ?? 0) !== (next[k] ?? 0)) || JSON.stringify(was.options ?? {}) !== JSON.stringify(next.options ?? {}))) void invoke("laser_place", { session, machine: next }).catch(() => {});
  rememberMachine(next);
  rememberChoice(next.id);
}
/** What says where the head is on the design, and what a Marlin laser's connection goes by */
const PLACE = ["bedW", "bedH", "origin", "scaleXPct", "scaleYPct", "offsetX", "offsetY", "sMax", "maxRate"] as const;

/** Take a laser off My Lasers. It's kept aside, so adding the same model again can give its calibration back. */
export function deleteMachine(id: string) {
  const gone = getState().machines.find((m) => m.id === id);
  if (gone) cache.saved.removed = withRemoved(cache.saved.removed ?? [], gone, new Date().toISOString());
  cache.saved.custom = cache.saved.custom.filter((c) => c.id !== id);
  delete cache.saved.overrides[id];
  cache.saved.mine = (cache.saved.mine ?? []).filter((x) => x !== id);
  if (cache.saved.last === id) cache.saved.last = undefined;
  persist();
  setState((s) => {
    const machines = s.machines.filter((m) => m.id !== id);
    return { machines, machine: s.machine?.id === id ? machines[0] ?? null : s.machine, output: null };
  });
}

/** A removed laser like this one, whose calibration can come back (the Add Laser wizard asks). */
export function removedLaserLike(m: Machine): RemovedLaser | undefined {
  const here = new Set(getState().machines.map((x) => x.id));
  return removedLike((cache.saved.removed ?? []).filter((r) => !here.has(r.machine.id)), m);
}

/** It's back on the list: no longer kept aside. */
export function forgetRemoved(id: string) {
  cache.saved.removed = (cache.saved.removed ?? []).filter((r) => r.machine.id !== id);
  persist();
}

/** Put a built-in profile back to how it shipped. */
export function resetMachine(id: string): Machine | null {
  const p = cache.presets[id];
  if (!p) return null;
  delete cache.saved.overrides[id];
  persist();
  const pf = fillMachine(p);
  setState((s) => ({ machines: s.machines.map((m) => (m.id === id ? pf : m)), machine: s.machine?.id === id ? pf : s.machine, output: null }));
  return pf;
}

let idSeq = 0;
export const newLaserId = () => `laser-${Date.now().toString(36)}${(idSeq++).toString(36)}`;
export const newMachineId = newLaserId;
