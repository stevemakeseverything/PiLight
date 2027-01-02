// The laser: planning the output, connecting, jobs, framing, pause / stop, focus, material height and test grids.
import { innerJob } from "../crystal";
import { usesFireControl } from "../plasma";
import { isCutter, isBlade } from "../blade";
import { rotarySteps } from "../rotarySteps";
import { expandSubLayers, fullName } from "../subLayers";
import { pageSendsFor } from "../deviceTabs";
import { fmtLen } from "../units";
import { designName } from "../projectName";
import { defaultSavePath, rememberDir } from "../lastDir";
import { capsFor, framesWithBeam, holdsRedDot, leftoverOffset, linkCaps, measureHow, NO_OFFSET, offsetKey, rotaryRefused, takesHeight, type MeasureHow } from "../caps";
import { openSimWindow } from "../simLink";
import { testTurn } from "../rotarySim";
import { connectionsEnded, takeLaser } from "../takeLaser";
import { patchMachine } from "../machineSettings";
import { connectionOf, linkOf, realLink, simulating } from "../connKinds";
import { getPrefs } from "../prefs";
import { t } from "../i18n";
import { pickSerialPort } from "../serialPorts";
import { ask, message, save } from "@tauri-apps/plugin-dialog";
import { api, events } from "../api";
import { saveLastRuidaSendName } from "../ruidaSendName";
import { unionBox } from "../geom";
import { getState, packedPreview, holdTab, inTab, newSessionId, setState, tabLocal, tabSessions, toast, log, type AppState, type ConnKind } from "../store";
import { jobLost, jobStarted, jobStopping } from "../jobLog";
import { sound } from "../eventSounds";
import { onStart } from "../series";
import type { ConsoleMsg, Machine, Output } from "../types";
import { controllerChanges, parseDollars } from "../grblSettings";
import { aimOffset, dotFrames, frameEnd, frameModeOn, frameMoves, frameSpeedOf, galvoRotaryLoop, galvoRotaryShapes, laserZero, redDotFrame, shapeMoves, userOrigin, userOriginSet } from "../frame";
import { takesGcode, focusMacro, macroLines, type Macro } from "../macros";
import { chunkMm, nextChunks, type HoldPlan } from "../holdJog";
import { textsDrawn } from "./text";
import { advanceVars, hasVariableText, refreshVariableText } from "./production";
import { heldToRanges } from "../pidev/layerFields";
import { withPluginShapes } from "../plugins/layerShapes";
import { before as pluginsFirst, focusByPlugin, focusWays, PILIGHT, pluginFocusing } from "../plugins/steps";
import { maskWaits } from "../mask";
import { runDoc, runKey, runsSelected } from "../runOnly";

// ---------------------------------------------------------------- output

let genSeq = 0;
let outputMachine: unknown = null;
let outputHead = "";
// each laser tab has its own job preview
tabLocal({
  save: () => ({ genSeq, outputMachine, outputHead }),
  load: (v) => {
    genSeq = v?.genSeq ?? 0;
    outputMachine = v?.outputMachine ?? null;
    outputHead = v?.outputHead ?? "";
  },
});

/**
 * The machine as the job will run: in Current position mode the head's
 * position goes in; without one (not connected) the job stays where it is.
 */
/** While a flat-bed calibration (Calibrate Laser… ▸ Position and scale, Scale) is open, jobs and frames go with
 *  the rotary off, whatever the Rotary pane says (the user, 2026-12-10). */
let flatJobs = false;
export function setFlatJobs(on: boolean) { flatJobs = on; }
/** Test My Laser on a laser that doesn't home: its square goes where the head is (front-left corner), and the job ends
 *  there. Such a laser doesn't know where its head is, so a spot on the work area could be past a rail (the user's
 *  Ortur, 2026-12-16). The laser's own Start From stays as it is. */
let jobsHere = false;
export function setJobsHere(on: boolean) { jobsHere = on; }
/** Lining up a camera over the bed: its squares have to go exactly where they're drawn, whatever Start From says. */
let jobsOnBed = false;
export function setJobsOnBed(on: boolean) { jobsOnBed = on; }
/** Where a job from the Current position starts: at the head, or its red dot. */
const aimPoint = (s: ReturnType<typeof getState>) => {
  const dot = s.machine && !jobsHere ? aimOffset(s.machine) : { x: 0, y: 0 };
  return s.status?.hasPos ? { x: s.status.x + dot.x, y: s.status.y + dot.y } : null;
};
const startMode = (m: Machine | null) => (jobsOnBed ? "absolute" : jobsHere ? "current" : m?.startFrom?.mode);
function placedMachine(given0: Machine): Machine {
  const given = flatJobs && given0.rotary?.enabled ? { ...given0, rotary: { ...given0.rotary, enabled: false } } : given0;
  // the manufacturer's pages' G-code, with this laser's values (docs/PIDEV.md §11.6)
  const sends = pageSendsFor(given);
  const m = sends.length ? { ...given, pageSends: sends } : given;
  const sf: Machine["startFrom"] = jobsOnBed ? { ...m.startFrom, mode: "absolute" } : jobsHere ? { ...m.startFrom, mode: "current", anchor: 6 } : m.startFrom;
  const st = getState().status;
  if (sf?.mode === "user") {
    const o = userOrigin(m), user = { ...sf, userX: o.x, userY: o.y, userSet: userOriginSet(m) };
    // it doesn't move the job with the head, but the head goes back where it was afterwards
    return { ...m, startFrom: getState().connected && st?.hasPos ? { ...user, headX: st.x, headY: st.y, headKnown: true } : user };
  }
  if (sf?.mode !== "current") return sf === m.startFrom ? m : { ...m, startFrom: sf };
  if (!getState().connected || !st?.hasPos) return { ...m, startFrom: { ...sf, mode: "absolute" } };
  // the job goes where the red dot is, if that's what the user aims with (not Test My Laser's: it stays right at the head)
  const dot = jobsHere ? { x: 0, y: 0 } : aimOffset(m);
  return { ...m, startFrom: { ...sf, headX: st.x, headY: st.y, headKnown: true, dotX: dot.x, dotY: dot.y } };
}
/** The document as it goes to the laser: sub-layers as layers of their own (src/lib/subLayers.ts), and every layer
 *  value held to its field's range on this laser (docs/PIDEV.md §5). PiLight changes values for no other reason. */
function withinRanges<D extends Pick<import("../types").Doc, "layers" | "items">>(d: D, m: Machine): D {
  const doc = expandSubLayers(d);
  const { layers } = heldToRanges(doc.layers, m);
  return layers === doc.layers || layers.every((l, i) => l === doc.layers[i]) ? doc : { ...doc, layers };
}

/** The same, with what plugins make of the layers they have settings on. Throws if one of them isn't there or fails: the
 *  job isn't what the user asked for without it. */
const laserDoc = <D extends Pick<import("../types").Doc, "layers" | "items">>(d: D, m: Machine, auto = false): Promise<D> => withPluginShapes(withinRanges(d, m), auto);
/** the error the last preview made by itself ended with: said once, not at every change of the design */
let saidAuto = "";
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const headKey = (m: Machine) => (m.startFrom?.headKnown ? `${m.startFrom.mode}:${m.startFrom.headX.toFixed(2)},${m.startFrom.headY.toFixed(2)},${m.startFrom.dotX ?? 0},${m.startFrom.dotY ?? 0}` : "") + (flatJobs ? ":flat" : "") + (jobsOnBed ? ":bed" : "");

/** `auto`: PiLight brings the preview up to date, nobody pressed anything */
export async function generateNow(auto = false) {
  const s = getState();
  if (!s.machine) return null;
  const placed = placedMachine(s.machine);
  const hk = headKey(placed);
  const key = runKey(s);
  if (s.output && s.outputFor === s.doc && s.outputKey === key && outputMachine === s.machine && outputHead === hk) return s.output;
  const seq = ++genSeq;
  const run = runDoc(s.doc, s), machine = s.machine;
  setState({ generating: true, genError: null });
  // the preview is its tab's, even if another tab is in front by the time it's ready
  const tab = s.tabId;
  try {
    const out = await api.generate(await laserDoc(run, machine, auto), placed);
    saidAuto = "";
    inTab(tab, () => {
      if (seq === genSeq) {
        outputMachine = s.machine;
        outputHead = hk;
        setState({ output: out, outputFor: s.doc, outputKey: key, generating: false });
      }
    });
    return out;
  } catch (e) {
    inTab(tab, () => { if (seq === genSeq) setState({ generating: false, genError: errorText(e) }); });
    if (!auto || saidAuto !== errorText(e)) toast(errorText(e), "error");
    if (auto) saidAuto = errorText(e);
    return null;
  }
}

/** No laser gets a crystal's job yet: each kind moves its focus its own way (lib/crystal.ts) */
const innerRefused = () => t("PiLight can plan and show an Inner Engraving job, but can't send it to a laser yet.");

export async function exportMachineFile() {
  if (nestShowing() || noneSelected()) return;
  const s = getState();
  if (innerJob(s.doc)) return toast(innerRefused(), "error");
  const out = await generateNow();
  if (!out) return;
  const ext = s.drivers.find((d) => d.controller === s.machine?.controller && d.ready)?.ext ?? "gcode";
  // a laser whose jobs are its own binary files (a Ruida's .rd)
  if (ext !== "gcode" && s.machine) {
    const path = await save({ filters: [{ name: t("Laser job file"), extensions: [ext] }], defaultPath: defaultSavePath(`job.${ext}`, s.projectPath) });
    if (!path) return;
    try {
      await api.saveMachineFile(path, await laserDoc(runDoc(s.doc, s), s.machine), placedMachine(s.machine));
      rememberDir(path);
      toast(t("Saved {file}.", { file: path.split(/[\\/]/).pop()! }));
    } catch (e) {
      toast(String(e), "error");
    }
    return;
  }
  // a vinyl cutter's HPGL (the user, 2026-12-21, PiLight#38)
  if (isBlade(s.machine) && s.machine!.blade?.format !== "gcode") {
    const path = await save({ filters: [{ name: t("HPGL cut file"), extensions: ["plt", "hpgl"] }], defaultPath: defaultSavePath("job.plt", s.projectPath) });
    if (!path) return;
    await api.writeText(path, out.gcode);
    rememberDir(path);
    return toast(t("Exported {v}", { v: String(path.split(/[\\/]/).pop()) }));
  }
  if (out.listedOnly) return toast(t("This job is too big to save as G-code. The laser gets it in its own format."), "error");
  // FireControl's files are .tap, with the line ends of the program that usually writes them
  const fire = usesFireControl(s.machine);
  const path = await save({ filters: [{ name: "G-code file", extensions: fire ? ["tap", "nc"] : [ext, "nc", "gc"] }], defaultPath: defaultSavePath(`job.${fire ? "tap" : ext}`, s.projectPath) });
  if (!path) return;
  await api.writeText(path, fire ? out.gcode.replace(/\n/g, "\r\n") : out.gcode);
  rememberDir(path);
  toast(t("Exported {v}", { v: String(path.split(/[\\/]/).pop()) }));
}

/** Tools ▸ Material Test…: open the generator. */
export function materialTest() {
  if (isCutter(getState().machine)) return toast(t("The Material Test is for lasers. A cutter only cuts lines."), "error");
  setState({ materialTestOpen: true });
}

// ---------------------------------------------------------------- laser

/** The USB port a serial laser is on: the one it used last if it's still there (under a new name too, when its
 *  driver changed), otherwise the first USB serial adapter plugged in (`pickSerialPort`). */
async function findSerialPort(saved: string): Promise<string> {
  const found = pickSerialPort(saved, await api.listPorts().catch(() => []));
  if (!found) {
    // Linux can say why a laser that's plugged in has no port
    const hint = await api.serialPortHint().catch(() => null);
    if (hint === "brltty")
      throw new Error(t("Linux's braille display service (brltty) has taken the laser's USB chip. Remove it with \"sudo apt remove brltty\", then unplug the laser and plug it in again."));
    if (hint === "dialout")
      throw new Error(t("This Linux account isn't allowed to use USB serial ports yet. Run \"sudo usermod -aG dialout $USER\", then log out and back in."));
    throw new Error(t("No laser found on USB. Check the cable and that the laser is switched on."));
  }
  const { port, renamed } = found;
  if (port.name !== saved)
    log({ dir: "info", text: renamed ? t("The laser's USB port is now {name} (its driver changed).", { name: port.name }) : t("Using USB port {name}{v}.", { name: String(port.name), v: String(port.desc ? ` (${port.desc})` : "") }) });
  return port.name;
}

/** Ask the connected GRBL controller for `$$` and collect the replies for a moment. */
export async function readDollars(): Promise<Record<number, number>> {
  const before = getState().console.length;
  await api.sendLine(getState().session, "$$");
  await new Promise((r) => setTimeout(r, 1200));
  const lines = getState().console.slice(before).filter((m) => m.dir === "rx").map((m) => m.text);
  return parseDollars(lines);
}

/** Right after connecting a GRBL laser: read its own settings and use them where the saved ones differ (work area,
 *  max speed, acceleration, max power), with a line in the Console (no pop-up: the user, 2026-12-05). Many boards restart when the port opens, so it waits a
 *  moment and asks twice if the first gets no answer. The virtual laser is skipped (it's set from PiLight). */
async function syncFromController(session: number) {
  const m0 = getState().machine;
  if (!m0 || !capsFor(m0).grblCommands || getState().connKind === "virtual") return;
  const fresh = () => { const s = getState(); return s.connected && s.session === session && !s.progress?.running && s.machine?.id === m0.id; };
  for (const wait of [1500, 2500]) {
    await new Promise((r) => setTimeout(r, wait));
    if (!fresh()) return;
    const d = await readDollars().catch(() => ({}) as Record<number, number>);
    if (!Object.keys(d).length) continue;
    const m = getState().machine;
    if (!m || m.id !== m0.id) return;
    const { patch, changed, kept } = controllerChanges(m, d);
    if (Object.keys(patch).length) patchMachine(patch);
    if (changed.length) {
      log({ dir: "info", text: t("Updated from the laser: {v}.", { v: String(changed.join(", ")) }) });
    }
    if (kept) log({ dir: "info", text: kept });
    // GRBL lasers home here, once PiLight knows whether the laser has homing ($22) switched on
    if (fresh()) unlockAndHome();
    return;
  }
  // the settings never came: go by what was saved
  if (fresh()) unlockAndHome();
}

/** Connect as a new connection with its own number, ending this laser's last one. The number is set first, so
 *  what the laser says while connecting counts. */
async function openConnection(kind: ConnKind, address: string, m: Machine): Promise<number> {
  const old = getState().session;
  const session = newSessionId();
  setState({ session });
  try {
    await connectionsEnded();
    await api.setSimSpeed(getState().simSpeed);
    await api.connect(session, old || null, tabSessions(), kind, address, m);
  } catch (e) {
    // the last connection has gone too
    setState({ connected: false, status: null });
    throw e;
  }
  return session;
}

/** Connect to the laser itself; why it didn't work, or "" (connected, or nothing to connect to). */
async function tryConnect(): Promise<string> {
  const s = getState();
  if (!s.machine) return "";
  if (s.machine.virtualLaser) return void simulateLaser(), "";
  // never a simulation by mistake: the laser's own connection
  const link = realLink(s);
  if (link.connKind === "file") return void exportMachineFile(), "";
  // a network laser whose address was never set: nothing to try
  if (!link.address && linkOf({ ...s.machine, ...link }) !== "usb") return t("It has no network address yet. Set it in Device Settings ▸ Machine ▸ Connection.");
  try {
    let address = link.address;
    if (link.connKind === "serial") {
      address = await findSerialPort(link.address);
      if (address !== link.address) {
        setState({ address });
        patchMachine({ connKind: "serial", address });
      }
    }
    // connected in another tab: that connection comes here
    if (await takeLaser(link.connKind, address, s.machine)) {
      connectedNow(s.machine.name);
      return "";
    }
    const session = await openConnection(link.connKind, address, s.machine);
    setState({ connected: true, connKind: link.connKind, status: null, progress: null });
    connectedNow(s.machine.name);
    void syncFromController(session);
    void askLeftoverOffset();
    // lasers set to home when connected
    if (s.machine.homeOnConnect && !capsFor(s.machine).grblCommands) home(); // GRBL: in syncFromController
    return "";
  } catch (e) {
    return String(e).replace(/^Error: /, "");
  }
}

/** Say a laser connected, where it's seen (the user, 2026-12-21: he used to check the Console), and its sound. */
function connectedNow(name: string) {
  toast(t("Connected to {name}.", { name }));
  sound("connect");
}

/** Just connected to a laser that needs no calibration but has an offset or scale: ask once whether to set them to 0.
 *  Never by itself: they may have been typed in on purpose. */
async function askLeftoverOffset() {
  const s = getState();
  const m = s.machine;
  if (!m || !leftoverOffset(m) || m.offsetKept === offsetKey(m)) return;
  const values = [
    m.offsetX ? `${t("Offset X")} ${fmtLen(m.offsetX, s.units)}` : "",
    m.offsetY ? `${t("Offset Y")} ${fmtLen(m.offsetY, s.units)}` : "",
    m.scaleXPct ? `${t("Scale X")} ${m.scaleXPct} %` : "",
    m.scaleYPct ? `${t("Scale Y")} ${m.scaleYPct} %` : "",
  ].filter(Boolean).join("\n");
  const reset = await ask(
    t("{laser} has these values in Device Settings:\n\n{values}\n\nThey move or stretch every frame and job, but not a photo from the laser's camera, so a design placed on the photo can miss. This laser doesn't need them, and they may be left from an earlier calibration.\n\nSet them to 0?", { laser: m.name, values }),
    { title: t("Offset and scale"), kind: "warning", okLabel: t("Set to 0"), cancelLabel: t("Keep") },
  );
  // another laser was picked, or the values changed, while it was asked: next time
  const now = getState().machine;
  if (!now || now.id !== m.id || offsetKey(now) !== offsetKey(m)) return;
  if (!reset) return patchMachine({ offsetKept: offsetKey(m) });
  patchMachine({ ...NO_OFFSET, offsetKept: undefined });
  log({ dir: "info", text: t("Offset and scale set to 0. They were: {values}.", { values: values.replace(/\n/g, ", ") }) });
  toast(t("Offset and scale are 0 now."), "info");
}

/** Connect without offering a simulation: where PiLight does it by itself, and in the laser test. */
export const connectLaser = () => holdTab(async () => {
  const why = await tryConnect();
  if (why) toast(why, "error");
});

/** The Connect button and menu item: if it doesn't work, a dialog says why and offers to simulate the laser or try again
 *  (`ConnectFailed`). The user chose the offer over simulating by itself (2026-12-12). Whether it connected, or there's
 *  nothing more to say. */
export const connectOrOffer = () => holdTab(async (): Promise<boolean> => {
  const why = await tryConnect();
  setState({ connectFailed: why ? { laser: getState().machine?.name ?? "", why } : null });
  return !why;
});

/** Simulate (any laser, the user, 2026-12-12): its jobs run on PiLight's own simulation and burn in the Virtual Laser
 *  window. Only when asked (the offer when Connect fails, or View ▸ Virtual Laser), never by itself: PiLight can't tell "no laser" from "switched off", and
 *  nobody should take a real job for a simulated one. The laser's own connection stays as it is. */
export const simulateLaser = () => holdTab(async () => {
  const s = getState();
  if (!s.machine || s.connected) return;
  // a torch has a height, which the virtual laser doesn't: its simulation is the Preview's
  if (isCutter(s.machine)) return void setState({ view: "gcode" });
  try {
    await openConnection("virtual", "", s.machine);
    // with `connected`, in one go: the Laser pane loads the laser's own connection while it's off
    setState({ connected: true, connKind: "virtual", address: "", status: null, progress: null });
    sound("connect");
  } catch (e) {
    return toast(String(e), "error");
  }
  // not waited for: the tab is held only until it's connected
  openSimWindow().catch((e) => toast(String(e), "error"));
});

/** Connect in Print & Cut: to the laser, or to the virtual one if the laser can't be reached (the user, 2026-12-22; only
 *  there: Connect in the Laser pane asks first). It says so, and the steps keep saying it's the virtual laser. */
export const connectOrSimulate = () => holdTab(async () => {
  const s = getState();
  if (!s.machine) return toast(t("Add a laser first."), "error");
  if (s.connected) return;
  const why = realLink(s).connKind === "file" ? t("PiLight only saves job files for it.") : await tryConnect();
  if (!why) return;
  await simulateLaser();
  const laser = getState().machine?.name ?? "";
  if (simulating(getState())) toast(t("Couldn't connect to {laser}, so this is the virtual laser: nothing is really cut. ({why})", { laser, why }), "info", 9000);
  else toast(why, "error");
});

/** At launch, once the tabs are back: connect the laser of the tab in front the way it connected before. The tab is
 * held meanwhile, or the connection could end up in one tab and "connected" in another (PiLight#187).
 * Quiet when it can't be reached (a note in the console, no error pop-up). */
export const autoConnect = () => holdTab(async () => {
  const s = getState();
  const m = s.machine;
  if (!m || s.connected || !getPrefs().autoConnect) return;
  // the same rule as picking it in the Laser pane: only a connection its driver offers, where it has connected before
  const c = connectionOf(m);
  if (!c.auto) return;
  if (m.virtualLaser) return void simulateLaser();
  const k = c.kind;
  setState({ connKind: k, address: c.address });
  try {
    const address = k === "serial" ? await findSerialPort(m.address ?? "") : m.address ?? "";
    if (address !== (m.address ?? "")) { setState({ address }); patchMachine({ address }); }
    const session = await openConnection(k, address, m);
    setState({ connected: true, status: null, progress: null });
    void syncFromController(session);
    log({ dir: "info", text: t("Connected to {name} automatically.", { name: String(m.name) }) });
    connectedNow(m.name);
    void askLeftoverOffset();
    if (m.homeOnConnect && !capsFor(m).grblCommands) home(); // GRBL: in syncFromController
  } catch (e) {
    log({ dir: "info", text: t("Couldn't connect to {name} automatically ({e}). Press Connect when it's ready.", { name: String(m.name), e: String(e) }) });
  }
});

/** Goes up with every Stop, End series and Disconnect: a job or frame still being got ready checks it, and isn't sent
 *  once it has changed. */
let stops = 0;
export const cancelStart = () => void stops++;
/** a job is being got ready (one at a time: its tab is held in front) */
let starting = false;

const ROTARY_REFUSED = t("PiLight can't turn a rotary on this connection yet, and the design would burn flat. Turn Rotary off first.");

/** What a series repeats: the same laser, connection and page (`SeriesState.key`). */
export const seriesKey = (s = getState()) => `${s.session}|${s.machine?.id ?? ""}|${s.pageId}`;

/** Pending Ruida named-send waiters, keyed by session so a disconnect never leaves `starting` stuck. */
const sendWaiters = new Set<(session: number) => void>();
const abortSendsFor = (session: number) => {
  for (const fn of [...sendWaiters]) fn(session);
};

/** A connection closed, however it did: nothing here runs any more, so nothing may start from it by itself. */
export function connectionClosed() {
  const s = getState();
  abortSendsFor(s.session);
  // not after Disconnect (already off): the laser went away by itself
  if (s.connected) {
    toast(t("The connection to {name} was lost.", { name: s.machine?.name ?? t("the laser") }), "error");
    sound("error");
  }
  const running = !!s.progress?.running;
  // a laser that has the whole job carries on by itself; one PiLight was sending lines to stopped
  const own = linkCaps(s).upload;
  setState({
    connected: false, ...realLink(s), status: null, framing: false, simFrame: null, paused: false, measuring: false, heightPicking: false, laserModel: "", upload: null,
    ...(running ? { progress: { ...s.progress!, running: false } } : {}),
  });
  jobLost(own ? "unknown" : "stopped");
  if (getState().series.kind === "countdown") {
    setState({ series: { kind: "idle" } });
    toast(t("The laser disconnected, so the series ended."), "error");
  }
}

/** False if the user decided not to (a job PiLight is sending stops with the connection). */
export async function disconnectLaser(): Promise<boolean> {
  const s = getState();
  if (s.progress?.running && s.connKind !== "virtual" && !linkCaps(s).upload) {
    const go = await ask(t("A job is running on {laser}. Disconnecting stops it. Disconnect anyway?", { laser: s.machine?.name ?? "" }), {
      title: t("Job running"), kind: "warning", okLabel: t("Stop and disconnect"), cancelLabel: t("Keep it running"),
    });
    if (!go) return false;
  }
  cancelStart();
  abortSendsFor(s.session);
  await api.disconnect(s.session);
  setState({ connected: false, ...realLink(s), status: null });
  return true;
}

/** Galvo cards whose power control PiLight hasn't learned for this source (the driver's `powerKnown`; mirrors Rust
 *  `Machine::power_unknown`). */
export function galvoPowerUnknown(m: Machine): boolean {
  const known = capsFor(m).powerKnown;
  return !!known && !known.includes(m.kind as never);
}

/** Start: the tab is held in front until the job has gone to its laser (it reads the design, then sends it). */
export const startJob = () => (nestShowing() ? Promise.resolve() : startNextRun());

/** The nest panel shows the parts packed, but the design isn't until OK: a job or frame now wouldn't be what's on screen. */
function nestShowing(): boolean {
  if (!packedPreview()) return false;
  toast(t("The nested parts are only a preview. Press OK in the nest panel first, or close it."), "error");
  return true;
}

/** "Selected only" with nothing selected: running nothing is no use, and running everything would be a surprise. */
function noneSelected(): boolean {
  const s = getState();
  if (!runsSelected(s) || s.selection.length) return false;
  toast(t("Selected only is on, but nothing is selected. Select what to run, or turn it off in the Job pane."), "error");
  return true;
}

/** A series' next run starts by itself, of the design as it is, whatever is being previewed. */
export const startNextRun = () => holdTab(async () => {
  // Start has a key (⌘↩) as well as its button: never twice, and never over a running job
  if (starting) return toast(t("The job is already on its way to the laser."), "info");
  starting = true;
  try {
    await startJobNow();
  } finally {
    starting = false;
  }
});

/** Pre-flight checks and job generation shared by Start and Ruida Send. */
async function prepareJobRun(before: number): Promise<{ doc: import("../types").Doc; out: Output } | null> {
  const s = getState();
  const stopped = () => {
    if (stops === before) return false;
    toast(t("Stopped: the job wasn't sent."), "info");
    return true;
  };
  if (pluginFocusing() || noneSelected()) return null;
  if (!s.connected) {
    toast(t("Press Connect in the Laser panel first. To try it without the laser, choose View ▸ Virtual Laser."), "error");
    return null;
  }
  if (s.machine && s.connKind !== "virtual" && galvoPowerUnknown(s.machine)) {
    toast(t("PiLight doesn't know how this laser's card sets the power of its {v} source yet, so it won't burn with it (framing works). It still has to be learned from the manufacturer's software.", { v: String(s.machine.kind === "mopa" ? t("MOPA") : s.machine.kind) }), "error");
    return null;
  }
  if (rotaryRefused(s)) {
    toast(ROTARY_REFUSED, "error");
    return null;
  }
  if (!simulating(s) && innerJob(s.doc)) {
    toast(innerRefused(), "error");
    return null;
  }
  if (startMode(s.machine) === "current" && !s.status?.hasPos) {
    toast(t("Start From is set to Current position, but the laser hasn't reported where the head is yet."), "error");
    return null;
  }
  // a frame still running (galvos loop theirs until stopped) is stopped first, and the job waits for the laser to
  // stop (the user, 2026-12-11). Not through stopLaser: that also ends a series and logs a stopped job.
  if (s.framing && !(await endFrame(s.session))) {
    toast(t("The laser is still framing. Press Stop, then Start again."), "error");
    return null;
  }
  if (stopped()) return null;
  if (!(await heightReady())) return null;
  await textsDrawn(); // words just typed
  if (hasVariableText()) await refreshVariableText(); // dates / times are "now"
  // a mask that's only lying there does nothing yet
  if (maskWaits({ ...getState(), selectedOnly: runsSelected(getState()) }) && !(await ask(t("A mask lies on an image but isn't applied yet, so the whole image will be engraved."), { title: t("Mask not applied"), kind: "warning", okLabel: t("Engrave it whole"), cancelLabel: t("Cancel") }))) return null;
  // the selection may have changed while that was asked or drawn
  if (noneSelected()) return null;
  const doc = runDoc(getState().doc, getState()); // the design as it burns, with that text
  const out = await generateNow();
  if (!out || stopped()) return null;
  if (!out.stats.moves) {
    toast(t("Nothing to burn — add shapes and enable a layer."), "error");
    return null;
  }
  // values outside what this laser takes go at its limit: say which
  const held = s.machine ? heldToRanges(doc.layers, s.machine).held : [];
  if (held.length) {
    log({ dir: "info", text: t("Outside this laser's range, sent at its limit: {v}.", { v: String(held.join("; ")) }) });
    toast(t("{v} outside this laser's range and will be sent at its limit: {v2}{v3}", { v: String(held.length === 1 ? t("One setting is") : t("{length} settings are", { length: String(held.length) })), v2: String(held.slice(0, 3).join("; ")), v3: String(held.length > 3 ? "…" : "") }), "info");
  }
  // cut off at the edge of the work area, or running up past it: said, not stopped
  if (out.offBed) {
    log({ dir: "error", text: out.offBed });
    toast(out.offBed, "error");
  }
  return { doc, out };
}

/** Store the current job in a Ruida controller's memory under a custom (or auto-generated) filename without running it. */
export async function storeRuidaJob(name: string): Promise<boolean> {
  if (nestShowing()) return false;
  return holdTab(async () => {
    if (starting) {
      toast(t("The job is already on its way to the laser."), "info");
      return false;
    }
    const s = getState();
    if (!s.connected || !s.machine || !linkCaps(s).fileList) {
      toast(t("Connect to a Ruida laser first."), "error");
      return false;
    }
    if (s.upload) {
      toast(t("The job is still on its way to the laser."), "info");
      return false;
    }
    if (s.progress?.running && !s.framing) {
      toast(t("The laser is still running a job. Stop it or wait for it to finish."), "info");
      return false;
    }
    starting = true;
    const before = stops;
    try {
      const prepared = await prepareJobRun(before);
      if (!prepared) return false;
      const { doc } = prepared;
      const cur = getState();
      if (!cur.machine) return false;
      const jobDoc = await laserDoc(doc, cur.machine);
      const placed = placedMachine(cur.machine);
      const session = cur.session;
      const thickness = cur.materialHeight;

      const sendOnce = async (targetName: string, overwrite: boolean): Promise<{ state: "stored" | "exists" | "failed"; name: string }> => {
        setState({ upload: { state: "preparing", since: Date.now() } });
        let storeMsg: { state: "stored" | "exists"; name: string } | null = null;
        let settled = false;
        let done!: (r: { state: "stored" | "exists" | "failed"; name: string }) => void;
        const p = new Promise<{ state: "stored" | "exists" | "failed"; name: string }>((r) => { done = r; });
        let offStore: (() => void) | undefined;
        let offUp: (() => void) | undefined;
        let offClosed: (() => void) | undefined;
        const onAbort = (sid: number) => {
          if (sid !== session) return;
          setState({ upload: null });
          finish({ state: "failed", name: targetName });
        };
        const finish = (res: { state: "stored" | "exists" | "failed"; name: string }) => {
          if (settled) return;
          settled = true;
          sendWaiters.delete(onAbort);
          offStore?.();
          offUp?.();
          offClosed?.();
          done(res);
        };
        sendWaiters.add(onAbort);
        offStore = await events.ruidaStore((m, sid) => {
          if (sid === session) storeMsg = m;
        });
        offUp = await events.upload((u, sid) => {
          if (sid !== session || u.state === "sending") return;
          if (storeMsg?.state === "exists") return finish({ state: "exists", name: storeMsg.name });
          if (u.state === "done") return finish({ state: "stored", name: storeMsg?.name ?? targetName.trim().toUpperCase() });
          finish({ state: "failed", name: targetName });
        });
        offClosed = await events.closed((sid) => {
          if (sid !== session) return;
          setState({ upload: null });
          finish({ state: "failed", name: targetName });
        });
        if (!getState().connected || getState().session !== session) {
          setState({ upload: null });
          finish({ state: "failed", name: targetName });
          return p;
        }
        try {
          await api.ruidaStoreJob(session, jobDoc, placed, thickness, targetName, overwrite);
        } catch (e) {
          setState({ upload: null });
          toast(String(e), "error");
          finish({ state: "failed", name: targetName });
          return p;
        }
        return p;
      };

      const autoOverwrite = cur.machine.options?.overwriteFiles === "1";
      let res = await sendOnce(name, autoOverwrite);
      if (res.state === "exists") {
        const ok = await ask(
          t("A file named “{name}” already exists in the controller's memory. Overwrite it?", { name: res.name }),
          { title: t("File already exists"), kind: "warning", okLabel: t("Overwrite"), cancelLabel: t("Cancel") },
        );
        if (!ok) {
          toast(t("Cancelled — enter a different file name."), "info");
          return false;
        }
        res = await sendOnce(res.name, true);
      }
      if (res.state !== "stored") return false;
      if (name.trim()) saveLastRuidaSendName(res.name);
      setState({ heightOk: false });
      toast(t("Sent “{name}” to controller memory.", { name: res.name }));
      if (hasVariableText(doc)) await advanceVars();
      return true;
    } finally {
      starting = false;
    }
  });
}

async function startJobNow() {
  const s = getState();
  const before = stops;
  /** Stop (or End series, Disconnect) was pressed since Start: the job isn't sent */
  const stopped = () => {
    if (stops === before) return false;
    toast(t("Stopped: the job wasn't sent."), "info");
    return true;
  };
  if (s.upload) return toast(t("The job is still on its way to the laser."), "info");
  if (s.connected && s.progress?.running && !s.framing) return toast(t("The laser is still running a job. Stop it or wait for it to finish."), "info");
  if (s.connKind === "file" && !s.connected) return exportMachineFile();
  const prepared = await prepareJobRun(before);
  if (!prepared) return;
  const { doc, out } = prepared;
  let gcode = out.gcode;
  if (simulating(s)) {
    await openSimWindow(); // watch it burn, from the first move
    // what the simulation can play (the laser's own code stays in the preview)
    if (s.machine) {
      const [code, fewer] = await api.simulatedGcode(await laserDoc(doc, s.machine), placedMachine(s.machine));
      gcode = code;
      if (fewer) {
        const text = t("This is a long job, so the simulation runs fewer passes of each layer. The laser runs them all.");
        log({ dir: "info", text });
        toast(text, "info");
      }
    }
  }
  if (stopped()) return;
  // "Sending the job to the laser…" from here until the laser has the file (or it fails)
  const uploads = linkCaps(s).upload;
  if (uploads) setState({ upload: { state: "preparing", since: Date.now() } });
  try {
  if (s.machine && linkCaps(s).plannedJob) {
    // xTool V2 (X1, M2, …): send the prepared job file; the machine pairs and runs it on a button press.
    // Galvo cards on USB (BSL): the same planned job; the session turns it into the card's moves.
    const jobDoc = await laserDoc(doc, s.machine);
    await api.sendXtoolV2Job(s.session, jobDoc, placedMachine(s.machine), s.materialHeight);
  } else {
    await api.startJob(s.session, gcode);
  }
  } catch (e) {
    if (uploads) setState({ upload: null });
    throw e;
  }
  // Stop pressed while the job was being planned and handed over reached the laser before the job did: again
  if (stops !== before) {
    if (uploads) setState({ upload: null });
    await api.stopJob(s.session).catch(() => {});
    toast(t("Stopped."), "info");
    return;
  }
  const st = getState();
  // the next Start asks about the material height again
  setState({ series: onStart(st.series, st.seriesCfg, seriesKey(st)), heightOk: false, paused: false, jobPageId: st.pageId, runFrom: aimPoint(s) });
  sound("start");
  jobStarted({
    project: designName(st) ?? "Untitled",
    machine: st.machine?.name ?? "",
    connection: st.connKind,
    layers: out.layerIds.map((id) => fullName(st.doc.layers, id) ?? id),
    estimateS: out.stats.timeS,
    cutMm: out.stats.cutMm,
  });
  // serial numbers and rows move on only when one was engraved
  if (hasVariableText(doc)) await advanceVars();
}

/** Stop a looping frame and wait for the laser to be done with it; false if it's still going. */
async function endFrame(session: number): Promise<boolean> {
  setState({ framing: false, simFrame: null });
  await api.stopJob(session).catch(() => {});
  for (let i = 0; i < 50 && getState().status?.state === "Run"; i++) await new Promise((r) => setTimeout(r, 100));
  return getState().status?.state !== "Run";
}

/** Run a calibration test's own design, not the one on the canvas: the galvo tests send theirs straight to the card. The
 *  Virtual Laser can't take a card's job, so it gets the test as the G-code it plays (the user, 2026-12-27). */
export async function runTest(doc: import("../types").Doc, m: Machine) {
  const s = getState();
  if (!simulating(s)) return api.sendXtoolV2Job(s.session, doc, m, 0);
  const before = stops;
  await openSimWindow();
  const [gcode] = await api.simulatedGcode(doc, m);
  if (stops === before) await api.startJob(s.session, gcode);
}

/** Trace a calibration test's outline until Stop; on the Virtual Laser its window draws it, as Frame does. */
export async function frameTest(path: [number, number][], m: Machine) {
  const s = getState();
  if (!simulating(s)) return api.frameXtoolV2(s.session, path, m, 0);
  openSimWindow().catch(() => {});
  setState({ simFrame: { shapes: [path], loops: true }, framing: true, dotOn: false });
}

/** Hold the red dot at the middle of the field, until it's pressed again, Stop, Frame or Start (the user, 2026-12-23). */
export const showRedDot = () => holdTab(async () => {
  const s = getState(), m = s.machine;
  if (!s.connected || !m) return toast(t("Connect to the device first."), "error");
  if (!holdsRedDot(m) || (s.connKind !== "usb-galvo" && !simulating(s))) return;
  if (starting || s.upload || (s.progress?.running && !s.framing)) return toast(t("The laser is still running a job. Stop it or wait for it to finish."), "info");
  const before = stops;
  if (s.framing && !(await endFrame(s.session))) return toast(t("The laser is still framing. Press Stop first."), "error");
  if (stops !== before) return;
  const { path, machine } = redDotFrame(m);
  if (simulating(s)) {
    openSimWindow().catch(() => {});
    return setState({ simFrame: { shapes: [path], loops: true }, framing: true, dotOn: true });
  }
  await api.frameXtoolV2(s.session, path, machine, 0)
    .then(() => setState({ framing: true, dotOn: true }))
    .catch((e) => toast(String(e), "error"));
});

/** Said on the Frame button and in the Console, where the frame may be the beam. */
export const beamFrameNote = () => t("UV lasers can frame with the laser beam itself at low power, not a red light. Wear the right safety glasses while it frames.");

/** What Frame traces: the job, plus tool layers (never burned, but framed: guides and jigs show where the
 * work goes). With output-on tool layers the frame is planned from a copy where they're plain line layers; the job is
 * placed by them too (`tools_box` in plan.rs), so the two line up. */
async function frameOutput() {
  const s = getState();
  if (!s.machine) return null;
  if (!s.doc.layers.some((l) => l.mode === "tool" && l.enabled)) return generateNow();
  const doc = runDoc({
    ...s.doc,
    layers: s.doc.layers.map((l) => (l.mode === "tool" ? { ...l, mode: "line" as const, passes: 1, guide: true } : l)),
  }, s);
  try {
    return await api.generate(await laserDoc(doc, s.machine), placedMachine(s.machine));
  } catch (e) {
    toast(errorText(e), "error");
    return null;
  }
}

/** The job's shapes for an outline frame, on the design where the job goes; null: frame the rubber band instead (said). */
async function silhouetteShapes(out: Output, s: AppState): Promise<[number, number][][] | null> {
  const m = s.machine!;
  const doc = runDoc({ ...s.doc, layers: s.doc.layers.map((l) => (l.mode === "tool" ? { ...l, mode: "line" as const, passes: 1, guide: true } : l)) }, s);
  const shapes = await laserDoc(doc, m).then((d) => api.silhouette(d, placedMachine(m), out.moved ?? [0, 0])).catch((e) => { log({ dir: "error", text: errorText(e) }); return []; });
  if (shapes.length) return shapes;
  toast(t("There are too many shapes to outline one by one, so this frames the rubber band round them."), "info");
  return null;
}


/** Frame: trace the job's box or outline. `laserOff` (the AI assistant's frame) never turns the beam on, whatever
 * the laser's settings. */
/** Frame: the tab is held in front until the frame has gone to its laser. */
export const frameJob = (opts: { laserOff?: boolean } = {}) => holdTab(() => frameJobNow(opts));

/** Frame offset in design coords when framing a Tube-2-only job on a dual-tube Ruida with offset enabled.
 *  Returns [0, 0] for Tube 1, both tubes together, or mixed jobs. */
function ruidaFrameShift(m: Machine, doc: import("../types").Doc): [number, number] {
  if (m.controller !== "ruida" || m.options?.tubes !== "2" || m.options?.head2OffsetOn !== "1") return [0, 0];
  const used = new Set(doc.items.map((i) => i.layerId));
  const burning = doc.layers.filter((l) => l.enabled && l.mode !== "tool" && used.has(l.id));
  if (!burning.length || !burning.every((l) => l.laserSource === "2")) return [0, 0];
  const ox = Number(m.options?.head2OffsetX ?? "0") || 0;
  const oy = Number(m.options?.head2OffsetY ?? "0") || 0;
  // Convert machine-space (-ox, -oy) shift into design-space shift for this machine's origin
  const dx = m.origin === "rearRight" ? ox : -ox;
  const dy = m.origin === "frontLeft" ? oy : -oy;
  return [dx, dy];
}

async function frameJobNow(opts: { laserOff?: boolean }) {
  if (nestShowing() || pluginFocusing()) return;
  await textsDrawn(); // words just typed
  const s = getState();
  if (!s.connected) return toast(t("Press Connect in the Laser panel first. To try it without the laser, choose View ▸ Virtual Laser."), "error");
  // Frame has a key (⌘F) as well as its button: never over a running job, which it would end
  const busy = () => starting || !!getState().upload || !!getState().progress?.running;
  const BUSY = t("The laser is running a job. Frame when it's done, or stop it first.");
  if (busy()) return toast(BUSY, "info");
  if (s.framing && !s.dotOn) return; // already tracing
  if (s.machine && capsFor(s.machine).noFrame && !simulating(s)) return toast(t("PiLight can't frame on this laser yet. Take a photo to see where the job goes."), "error");
  if (rotaryRefused(s)) return toast(ROTARY_REFUSED, "error");
  if (jobsHere && !s.status?.hasPos) return toast(t("The laser hasn't reported where the head is yet. Try again in a moment."), "error");
  if (noneSelected()) return;
  const before = stops;
  // the red dot is on: the frame takes over from it
  if (s.framing && !(await endFrame(s.session))) return toast(t("The laser is still framing. Press Stop first."), "error");
  if (stops !== before) return;
  setState({ runFrom: aimPoint(s) });
  const out = await frameOutput();
  if (!out || !s.machine || stops !== before) return;
  if (busy()) return toast(BUSY, "info");
  const b = out.stats.bbox;
  // An empty job's bbox comes back as Infinity, which JSON turns into null —
  // and isFinite(null) is true, so guard on the move count and real numbers.
  const finite = (v: number | null | undefined) => typeof v === "number" && isFinite(v);
  if (!out.stats.moves || !finite(b.minX) || !finite(b.minY) || !finite(b.maxX) || !finite(b.maxY) || b.maxX < b.minX) {
    return toast(t("Nothing to frame — add a shape on a layer with its output on."), "error");
  }
  const m = s.machine;
  // it goes past the edge of the work area: said, not stopped, as at Start, with what Start from does to it (PiLight#238)
  if (out.offBed && (b.minX < -0.01 || b.minY < -0.01 || b.maxX > m.bedW + 0.01 || b.maxY > m.bedH + 0.01)) {
    log({ dir: "error", text: out.offBed });
    toast(out.offBed, "error");
  }
  const mode = frameModeOn(s.frameMode, m);
  const shapes = mode === "outline" ? await silhouetteShapes(out, s) : null;
  if (stops !== before) return;
  if (busy()) return toast(BUSY, "info");
  const rubberBand = mode !== "box"; // and for shapes that can't be traced one by one
  if (simulating(s)) {
    // the Virtual Laser's window draws the frame: with the laser off there'd be nothing to see (the user, 2026-12-22)
    const round = rubberBand && out.hull?.length >= 3 ? out.hull.map(([x, y]) => [x, y] as [number, number]) : [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]] as [number, number][];
    // a galvo card's goes on until Stop, as on the laser; one that takes G-code traces it once
    const loops = m.motion === "galvo" && !capsFor(m).gcodeJobs;
    openSimWindow().catch(() => {});
    setState({ simFrame: { shapes: shapes ?? [[...round, round[0]]], loops }, ...(loops ? { framing: true, dotOn: false } : {}) });
    if (loops) return;
  }
  if (linkCaps(s).plannedJob) {
    // xTool V2 (X1…): the machine traces the outline with its red dot, started on its button;
    // galvo cards on USB (BSL): the session traces it laser-off until Stop
    // a galvo's rotary frame starts on the line its strips burn on (galvoRotaryLoop, frame.ts)
    const loop = galvoRotaryLoop(
      rubberBand && out.hull && out.hull.length >= 3
        ? out.hull.map(([x, y]) => [x, y] as [number, number])
        : [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]],
      m,
    );
    // galvo lasers (USB cards, xTool galvos) keep tracing until stopped: the Frame button then reads "Framing…"
    // (and the P3 keeps the frame ready for its button until then)
    const loops = s.connKind === "usb-galvo" || m.motion === "galvo" || capsFor(m).frameWaits;
    const [sdx, sdy] = ruidaFrameShift(m, runDoc(s.doc, s));
    const shiftPt = ([x, y]: [number, number]): [number, number] => [x + sdx, y + sdy];
    const sent = shapes
      ? api.frameShapes(s.session, galvoRotaryShapes(shapes, m).map((sh) => sh.map(shiftPt)), placedMachine(m), s.materialHeight)
      : api.frameXtoolV2(s.session, [...loop, loop[0]].map(shiftPt), placedMachine(m), s.materialHeight);
    return sent
      .then(() => {
        if (loops) setState({ framing: true, dotOn: false });
        if (framesWithBeam(m)) log({ dir: "info", text: beamFrameNote() });
      })
      .catch((e) => toast(String(e), "error"));
  }
  const tm = (x: number, y: number) => {
    if (m.origin === "frontLeft") return [x, m.bedH - y];
    if (m.origin === "center") return [x - m.bedW / 2, m.bedH / 2 - y];
    if (m.origin === "rearRight") return [m.bedW - x, y];
    return [x, y];
  };
  const f = Math.round(frameSpeedOf(m) * 60);
  const st = getState().status;
  const hull = out.hull;
  let moves: string[];
  const r = m.rotary;
  if (r?.enabled && m.motion === "gantry") {
    // same surface → rotation mapping as the job (top edge stays put)
    const corners =
      rubberBand && hull && hull.length >= 3
        ? [...hull, hull[0]]
        : [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY], [b.minX, b.minY]];
    const surf = Math.PI * (r.kind === "roller" ? r.rollerDiameter : r.objectDiameter);
    const k = (r.axis === "y" ? rotarySteps(r) / r.yStepsPerMm : 360) / surf;
    const sign = r.reverse ? -1 : 1;
    moves = corners.map(([x, y]) => {
      const d = sign * k * (y - b.minY);
      if (r.axis === "a") {
        const [mx] = tm(x, b.minY);
        return `G1 X${mx.toFixed(3)} A${d.toFixed(3)} F${f}`;
      }
      const [mx, my] = tm(x, b.minY + d);
      return `G1 X${mx.toFixed(3)} Y${my.toFixed(3)} F${f}`;
    });
  } else {
    // Trace the loop starting at the point nearest the head, so each side is
    // drawn once and the head finishes exactly where it began (in
    // Current-position mode that point is the job's anchor — no doubled side).
    // with the red dot: the head goes where the dot then lands on the outline (Device Settings ▸ Red dot or crosshair)
    const [ox, oy] = dotFrames(m) ? [m.redDot!.x, m.redDot!.y] : [0, 0];
    const loop = (
      rubberBand && hull && hull.length >= 3
        ? hull
        : [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]]
    ).map(([x, y]) => tm(x - ox, y - oy));
    let start = 0;
    if (st?.hasPos) {
      let best = Infinity;
      loop.forEach(([x, y], i) => {
        const d = (x - st.mx) ** 2 + (y - st.my) ** 2;
        if (d < best) {
          best = d;
          start = i;
        }
      });
    }
    const path = loop.map((_, i) => loop[(start + i) % loop.length]);
    path.push(path[0]); // close the loop back to the start point
    moves = path.map(([x, y]) => `G1 X${x.toFixed(3)} Y${y.toFixed(3)} F${f}`);
  }
  // xTool jobs start with G92 X0 Y0 at the head's position, so a frame must
  // use the same origin and return there, or the next job would shift.
  // GRBL lasers (and the virtual laser, a GRBL simulation) may frame with a faint beam (Device Settings ▸ "Frame with the laser on low")
  const end = frameEnd(m, startMode(m), st?.hasPos ? [st.mx, st.my] : null, tm(userOrigin(m).x, userOrigin(m).y) as [number, number]);
  // a frame on the A axis has already turned the object back to where it began
  const back = end ? [`G0 X${end[0].toFixed(3)}${r?.enabled && r.axis === "a" ? "" : ` Y${end[1].toFixed(3)}`}`] : [];
  const sim = simulating(s); // plain GRBL, whatever the laser is
  const laserOn = opts?.laserOff !== true && !!m.frameLowPower && takesGcode(m) && !dotFrames(m);
  if (shapes && !(capsFor(m).headOrigin && !sim)) {
    const traced = shapes.map((sh) => sh.map(([x, y]) => tm(x, y) as [number, number]));
    return api.frameJob(s.session, ["G90", ...shapeMoves(traced, f, sim ? { ...m, sMax: 1000 } : m, laserOn), ...back].join("\n"));
  }
  const lines =
    capsFor(m).headOrigin && !sim
      ? [...(m.homeFirst ? ["M28"] : []), "G92 X0 Y0", "G90", "M5", ...moves, `G0 X0 Y0 F${f}`]
      : ["G90", ...frameMoves(moves, sim ? { ...m, sMax: 1000 } : m, laserOn), ...back];
  await api.frameJob(s.session, lines.join("\n"));
}

/** Pause, or carry on when paused: by what the laser reports (Hold), else by what was asked last. */
export async function pauseResume() {
  const s = getState();
  const held = s.status?.state === "Hold";
  if (!s.connected || (!s.progress?.running && !held)) return;
  const link = linkCaps(s);
  if (link.controlsOnLaser) return toast(t("Use the button on the laser to pause and carry on."), "info");
  if (link.noPause) return toast(t("PiLight can't pause this laser. Use Stop."), "error");
  // these only go on from their own button
  if (link.buttonResumes) return held ? toast(t("Press the button on the laser to carry on (lid closed)."), "info") : api.realtime(s.session, 0x21);
  const resume = held || s.paused;
  setState({ paused: !resume });
  if (!resume) sound("pause");
  await api.realtime(s.session, resume ? 0x7e : 0x21);
}

/** Lasers with auto focus PiLight can start: on a link that has it (ComMarker COX on USB) the head finds the best height with
 *  its sensor; a G-code laser does it itself, on its focus macro's commands. */
export const canAutoFocus = (s = getState()) => linkCaps(s).autoFocus || !!focusMacro(s.machine);

/** Plugins' part before the laser measures or focuses. False: it isn't to go on, and the user has been told why. */
async function pluginsReady(): Promise<boolean> {
  try {
    await pluginsFirst("focus.before");
    if (getState().connected) return true;
    toast(t("Connect to the device first."), "error");
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), "error");
  }
  setState({ measuring: false, heightPicking: false });
  return false;
}

export async function focusLaser() {
  const { now } = focusWays();
  if (now === null) return toast(t("Pick what focuses this laser first, under Focus with."), "error");
  if (now !== PILIGHT) return focusByPlugin(now);
  const s = getState();
  if (!s.connected || !s.machine) return toast(t("Connect to the device first."), "error");
  const macro = focusMacro(s.machine);
  if (macro) return focusByMacro(macro);
  // a galvo card's sensor only measures, so PiLight needs the lens's distance; a Ruida knows its own
  const own = !capsFor(s.machine).galvoCard;
  // the Mecpow X1 needs no distance: it's told the material's height
  const height = takesHeight(s.machine);
  // each lens has its own (the user, 2026-12-27)
  const distance = s.machine.galvo?.focusDistance ?? 0;
  if (!height && !own && !(distance > 0)) {
    setState({ machineDraft: s.machine });
    return toast(t("Enter the Focus distance for this lens first (under Features), then press Focus."), "error");
  }
  if ((own || height) && simulating(s)) return toast(t("The Virtual Laser can't focus, so nothing moves."), "info");
  if (simulating(s)) return toast(t("The Virtual Laser has no height sensor, so nothing moves. A real one would focus at {d}.", { d: fmtLen(distance, s.units) }), "info");
  setState({ measuring: true });
  if (!(await pluginsReady())) return;
  try {
    const m = s.machine;
    // the Mecpow X1: told the material's height, it sets its head itself
    const how: MeasureHow = height ? { kind: "height", height: s.materialHeight, output: m.galvo?.focusOutput ?? -1, maxHeight: m.maxHeight ?? 0 } : own ? { kind: "own" } : { kind: "sensor", distance, steps: cardZSteps(m) };
    await api.measureHeight(s.session, { x: 0, y: 0 }, placedMachine(m), how);
  } catch (e) {
    setState({ measuring: false });
    toast(String(e), "error");
  }
}

/** A G-code laser focuses itself: send what starts it. */
async function focusByMacro({ gcode, name, confirm }: Macro) {
  const lines = macroLines(gcode);
  if (simulating(getState())) return toast(t("The Virtual Laser can't focus, so nothing moves. A real one would be sent: {v}", { v: lines.join(" · ") }), "info");
  if (confirm && !(await ask(t("Run “{name}”?\n\n{v}", { name, v: lines.join("\n") }), { title: t("Run macro"), kind: "info", okLabel: t("Run"), cancelLabel: t("Cancel") }))) return;
  if (!(await pluginsReady())) return;
  for (const line of lines) {
    try {
      await api.sendLine(getState().session, line);
    } catch (e) {
      return toast(t("Macro “{name}” stopped at {line}: {e}", { name, line, e: String(e) }), "error");
    }
  }
}

/** Read the height sensor, moving nothing: what it says comes back as a height event with `distance`. */
export async function readSensor() {
  const s = getState();
  if (!s.machine) return;
  setState({ measuring: true });
  await api.measureHeight(s.session, { x: 0, y: 0 }, s.machine, { kind: "sensor" }).catch((e) => {
    setState({ measuring: false });
    toast(String(e), "error");
  });
}

export async function stopLaser() {
  cancelStart();
  jobStopping();
  setState({ framing: false, simFrame: null, paused: false, series: { kind: "idle" } });
  const s = getState();
  await api.stopJob(s.session).catch((e) => {
    if (getState().connected) toast(t("Stop didn't reach the laser: stop it at the laser. ({e})", { e: String(e) }), "error");
  });
}

/** What a GRBL laser is sent once it's connected: many start locked by an alarm and won't move (Creality's Falcon A1, PiLight#62),
 *  so unlock it, then home if it's set to (the user, 2026-12-22). A laser that isn't locked and doesn't home gets nothing. */
export const startLines = (m: Pick<Machine, "homeOnConnect"> | null, state: string | undefined): string[] => {
  const homes = !!m?.homeOnConnect;
  return [...(homes || !!state?.startsWith("Alarm") ? ["$X"] : []), ...(homes ? ["$H"] : [])];
};
async function unlockAndHome() {
  const { session, machine, status } = getState();
  try {
    const lines = startLines(machine, status?.state);
    const last = getState().console.at(-1);
    for (const l of lines) await api.sendLine(session, l);
    if (lines.includes("$H")) await unlockIfHomingFails(session, last);
  } catch (e) {
    toast(String(e), "error");
  }
}

/** GRBL's homing alarms: 6 to 9, and grblHAL's / FluidNC's 14 (a switch still pressed when homing starts). */
export const homingAlarm = (text: string) => /^ALARM:([6-9]|14)\b/.test(text);

/** Homing on connecting didn't work: GRBL locks itself again, and the laser couldn't be moved at all (PiLight#62). Unlock
 *  it once and say so. Only for the homing PiLight started; `last` is the Console's last line from before it. */
export async function unlockIfHomingFails(session: number, last: ConsoleMsg | undefined, tick = 500, forMs = 90000) {
  for (let waited = 0; waited < forMs; waited += tick) {
    await new Promise((r) => setTimeout(r, tick));
    const s = getState();
    if (!s.connected || s.session !== session) return;
    const said = s.console.slice(last ? s.console.indexOf(last) + 1 : 0);
    if (!said.some((m) => m.dir === "error" && homingAlarm(m.text))) continue;
    await new Promise((r) => setTimeout(r, tick * 2)); // it restarts itself after the alarm
    if (!getState().connected || getState().session !== session) return;
    await api.sendLine(session, "$X");
    toast(t("The laser couldn't home, so PiLight unlocked it. The laser doesn't know where its head is, so check with Frame before you start. If it never homes, turn off Home when connected in Device Settings."), "error");
    return;
  }
}

/** The Home button. A locked GRBL laser is unlocked first: some won't home otherwise (PiLight#62). */
export const home = async () => {
  const { session, machine, status } = getState();
  try {
    if (machine && capsFor(machine).grblCommands && status?.state?.startsWith("Alarm")) await api.sendLine(session, "$X");
    await api.sendLine(session, "$H");
  } catch (e) {
    toast(String(e), "error");
  }
};

function jogLine(dx: number, dy: number, step: number, feed: number) {
  // design Y is down; machine Y direction depends on origin
  const m = getState().machine;
  const ySign = m?.origin === "rearLeft" || m?.origin === "rearRight" ? 1 : -1;
  const xSign = m?.origin === "rearRight" ? -1 : 1;
  return `$J=G91 G21 X${(dx * step * xSign).toFixed(3)} Y${(dy * step * ySign).toFixed(3)} F${feed}`;
}

export function jog(dx: number, dy: number, step: number, feed: number) {
  api.sendLine(getState().session, jogLine(dx, dy, step, feed)).catch((e) => toast(String(e), "error"));
}

/** Holding an arrow keeps the head moving: GRBL lasers that say where they are. The others move a step at a time. */
export const canHoldJog = (s = getState()) => !!s.machine && s.connected && !s.progress?.running && !!s.status?.hasPos && capsFor(s.machine).grblCommands && !linkCaps(s).noJog;

let endHold: (() => void) | null = null;
export const stopHoldJog = () => endHold?.();

/** Move until `stopHoldJog`, a refusal by the laser (its own limits), or the length of the bed. */
export function startHoldJog(dx: number, dy: number, feed: number) {
  stopHoldJog();
  const s = getState();
  if (!canHoldJog(s)) return;
  const { session } = s;
  const line = jogLine(dx, dy, chunkMm(feed), feed);
  const most = Math.max(s.machine!.bedW, s.machine!.bedH);
  const lastError = () => { const c = getState().console; for (let i = c.length - 1; i >= 0; i--) if (c[i].dir === "error") return c[i]; };
  const before = lastError();
  let plan: HoldPlan = { until: 0, gone: 0 };
  const tick = () => {
    const now = getState();
    if (now.session !== session || !canHoldJog(now) || now.status?.state.startsWith("Alarm") || lastError() !== before) return stopHoldJog();
    const next = nextChunks(plan, performance.now(), feed, most);
    plan = next.plan;
    for (let i = 0; i < next.n; i++) api.sendLine(session, line).catch(() => stopHoldJog());
  };
  const timer = setInterval(tick, 40);
  endHold = () => {
    endHold = null;
    clearInterval(timer);
    // GRBL's jog cancel: what it still has isn't run
    api.realtime(session, 0x85).catch(() => {});
  };
  tick();
}

/** Where Go to origin takes the head, on the design: the origin set under Start from while that's in use, otherwise the
 *  laser's own zero. */
export function originPoint(m: Machine): { x: number; y: number } {
  return m.startFrom?.mode === "user" ? userOrigin(m) : laserZero(m);
}

export function goToOrigin() {
  const s = getState();
  const m = s.machine;
  if (!m || !s.connected || s.progress?.running) return;
  if (!s.status?.hasPos) return toast(t("PiLight doesn't know where the head is yet."), "error");
  const p = originPoint(m);
  // an origin the user set was set with the red dot, if there is one: the dot goes back to it
  const dot = m.startFrom?.mode === "user" && userOriginSet(m) ? aimOffset(m) : { x: 0, y: 0 };
  jog(p.x - dot.x - s.status.x, p.y - dot.y - s.status.y, 1, Math.min(m.maxRate || 3000, 6000));
}

/** GRBL's one-byte steps for speed and power while a job runs: back to 100%, +10, -10. */
const OVERRIDE = { speed: { reset: 0x90, up: 0x91, down: 0x92 }, power: { reset: 0x99, up: 0x9a, down: 0x9b } };

/** Change the speed or power of the job that's running (PiLight#163). The layers keep theirs, and the next job starts at
 *  100% (grbl.rs `start`). */
export function overrideJob(what: "speed" | "power", step: "up" | "down" | "reset") {
  const s = getState();
  if (!s.connected || !s.progress?.running || !s.status?.overrides) return;
  api.realtime(s.session, OVERRIDE[what][step]).catch((e) => toast(String(e), "error"));
}

/** Why a click on the design can't move the laser head now, or null when it can. */
export function cantMoveLaser(s = getState()): string | null {
  if (s.machine?.motion === "galvo") return t("This laser aims with mirrors, so there's no head to move.");
  if (!s.machine || !s.connected) return t("Connect to the laser first, so PiLight knows where the head is.");
  if (linkCaps(s).noJog) return t("PiLight can't move this laser's head over this connection.");
  if (!s.status?.hasPos) return t("PiLight doesn't know where the head is yet.");
  return null;
}

/** a click while the head was still on its way to an earlier one: it goes there from where it stops */
let nextSpot: { x: number; y: number } | null = null;
let headSent = 0, spotTimer = 0;
/** the head may still be moving, or what it says about where it is may be from before it did */
const headMoving = () => performance.now() - headSent < 500 || /^(Jog|Run|Home)/.test(getState().status?.state ?? "");

/** Move the laser head (beam off) to a point of the design, clicked with the Move Laser tool. The jog is relative, so
 *  it's sent only once the head stands still: a click on the way stops it (GRBL) or waits for it, and the last one counts. */
export function moveLaserTo(p: { x: number; y: number }) {
  const s = getState(), m = s.machine, why = cantMoveLaser(s);
  // a click outside the work area does nothing (the user, 2026-12-31)
  if (m && (p.x < 0 || p.y < 0 || p.x > m.bedW || p.y > m.bedH)) return;
  if (!m || why) return toast(why ?? "", "error");
  if (s.progress?.running) return toast(t("The laser is still running a job. Stop it or wait for it to finish."), "error");
  nextSpot = p;
  if (headMoving() && capsFor(m).grblCommands) {
    api.realtime(s.session, 0x85).catch(() => {}); // GRBL's jog cancel
    headSent = performance.now();
  }
  const { session } = s, until = performance.now() + 60_000;
  clearInterval(spotTimer);
  const go = () => {
    const now = getState();
    const stop = !nextSpot || now.session !== session || now.machine?.id !== m.id || !!cantMoveLaser(now) || !!now.progress?.running || performance.now() > until;
    if (!stop && headMoving()) return;
    clearInterval(spotTimer);
    if (!stop) {
      jog(nextSpot!.x - now.status!.x, nextSpot!.y - now.status!.y, 1, Math.min(m.maxRate || 3000, 6000));
      headSent = performance.now();
    }
    nextSpot = null;
  };
  spotTimer = window.setInterval(go, 100);
  go();
}

/** Move the laser head (beam off) over a point of the selection: (fx, fy) = 0 / 0.5 / 1 across and down its box.
 *  A relative jog from where the head says it is, so it doesn't matter whether the laser reports machine or work
 *  coordinates. GRBL lasers with a moving head only. */
export function moveLaserToSelection(fx: number, fy: number) {
  const s = getState();
  const m = s.machine;
  const b = unionBox(s.doc.items.filter((i) => s.selection.includes(i.id)));
  if (!m || !b) return;
  if (!s.connected || !s.status?.hasPos) return toast(t("Connect to the laser first, so PiLight knows where the head is."), "error");
  const tx = b.minX + fx * (b.maxX - b.minX), ty = b.minY + fy * (b.maxY - b.minY);
  if (tx < 0 || ty < 0 || tx > m.bedW || ty > m.bedH) return toast(t("That point is off the work area."), "error");
  jog(tx - s.status.x, ty - s.status.y, 1, Math.min(m.maxRate || 3000, 6000));
}

/** One rotary jog: turn the object so its surface moves `surface` mm in design Y (+ = down the design),
 * with the same surface → rotation scale as jobs. `feed` is the speed on the surface, mm/min. */
export function rotaryLine(surface: number, feed: number) {
  const m = getState().machine!;
  const r = m.rotary;
  const turn = Math.PI * (r.kind === "roller" ? r.rollerDiameter : r.objectDiameter);
  const k = (r.axis === "y" ? rotarySteps(r) / Math.max(r.yStepsPerMm, 1e-9) : 360) / Math.max(turn, 1e-9);
  let d = (r.reverse ? -1 : 1) * k * surface;
  // design Y is down; on the Y port the machine Y direction depends on the origin (as jog)
  if (r.axis === "y" && m.origin !== "rearLeft" && m.origin !== "rearRight") d = -d;
  // never faster than the machine allows (A: degrees/min, capped at 20 turns a minute)
  const f = Math.max(1, Math.round(Math.min(r.axis === "y" ? m.maxRate : 7200, feed * k)));
  return `$J=G91 G21 ${r.axis === "y" ? "Y" : "A"}${d.toFixed(3)} F${f}`;
}

/** Move pane, rotary on: turn the object by `step` mm of its surface (dir −1 = ▲, +1 = ▼). */
export function rotaryJog(dir: 1 | -1, step: number, feed: number) {
  const s = getState();
  if (!s.machine || !s.connected) return toast(t("Connect to the device first."), "error");
  api.sendLine(getState().session, rotaryLine(dir * step, feed)).catch((e) => toast(String(e), "error"));
}

/** One Z jog: `up` mm more room between the head and the material (− = closer), by Reverse Z, as a job's Z steps go
 *  (gcode.rs `z_dir`). Slow: Z screws are, and GRBL holds it to the laser's own Z speed. */
export const zLine = (m: Machine, up: number) => `$J=G91 G21 Z${((m.zReverse ? -1 : 1) * up).toFixed(3)} F600`;

/** The Move pane has Z buttons: Device Settings ▸ Motorized Z is on, and the laser takes G-code Z moves (the user,
 *  2026-12-22, PiLight#137). A laser that focuses itself has a powered Z too (the user, 2026-12-27); a galvo card needs
 *  the sensor, to check the way up. Never one that's told the material's height (the Mecpow X1): it would take the steps
 *  of a move for a height. */
export function canJogZ(m: Machine | null | undefined) {
  if (!m || takesHeight(m)) return false;
  const c = capsFor(m), focuses = c.autoFocusSetting && !!m.autoFocus;
  return c.jogZ && (m.motion === "galvo" ? c.galvoCard && focuses : !!m.zAxis || focuses);
}

/** Below 0 where the lift is wired the other way round. */
const cardZSteps = (m: Machine) => (m.galvo?.zReverse ? -1 : 1) * (m.galvo?.zStepsPerMm || 800);

/** What a galvo card needs to know besides: its Z steps per mm (the COX's when nobody has said). */
const zSteps = (s: AppState) => (s.machine && capsFor(s.machine).galvoCard && !simulating(s) ? ` K${cardZSteps(s.machine)}` : "");

export function jogZ(up: number) {
  const s = getState();
  if (!s.machine || !s.connected || s.progress?.running || !canJogZ(s.machine)) return;
  api.sendLine(s.session, zLine(s.machine, up) + zSteps(s)).catch((e) => toast(String(e), "error"));
}

/** Rotary test: turn the object once round (its circumference on the surface), then back to where it was.
 * A correct setup brings a mark on the object right round to where it started. */
export function rotaryTest() {
  const s = getState();
  if (!s.machine || !s.connected) return toast(t("Connect to the device first."), "error");
  if (simulating(s)) {
    if (s.progress?.running && !s.framing) return toast(t("The laser is still running a job. Stop it or wait for it to finish."), "info");
    const { tabId } = s;
    // once its window is there to show it
    openSimWindow()
      .then(() => { const m = getState().machine; if (m && getState().tabId === tabId) setState({ simTurn: testTurn(m, Date.now()) }); })
      .catch((e) => toast(String(e), "error"));
    return;
  }
  // galvo cards turn the motor by steps: one turn of the roller / chuck, then back
  if (s.machine.motion === "galvo") {
    const per = rotarySteps(s.machine.rotary);
    const steps = per * (s.machine.rotary.reverse ? -1 : 1);
    (async () => {
      await api.rotaryTurn(s.session, steps, per);
      await api.rotaryTurn(s.session, -steps, per);
    })().catch((e) => toast(String(e), "error"));
    return;
  }
  const circ = Math.PI * s.machine.rotary.objectDiameter;
  // about 3 s each way
  const feed = (circ / 3) * 60;
  (async () => {
    await api.sendLine(s.session, rotaryLine(circ, feed));
    await api.sendLine(s.session, rotaryLine(-circ, feed));
  })().catch((e) => toast(String(e), "error"));
}

/** This laser can measure the material (its driver's capabilities, src/lib/caps.ts). */
export const canMeasureHeight = (s = getState()) => capsFor(s.machine).measure !== "none";

/** Lasers that set their own focus height from the material height. */
export const setsOwnFocus = (s = getState()) => capsFor(s.machine).ownFocus;

export function setMaterialHeight(h: number, how: "measured" | "typed" = "typed") {
  const v = Math.max(0, Math.round(h * 10) / 10);
  const m = getState().machine;
  const heightSet = m ? { machineId: m.id, how, at: Date.now() } : null;
  setState({ materialHeight: v, heightSet, heightOk: true });
  try {
    localStorage.setItem("pilight.materialHeight", String(v));
    localStorage.setItem("pilight.materialHeightSet", JSON.stringify(heightSet));
  } catch {
    /* not saved; fine */
  }
}

/** "5 minutes ago", "today at 10:42", "on Dec 4". */
function whenSaid(at: number): string {
  const min = Math.round((Date.now() - at) / 60000);
  if (min < 1) return "just now";
  if (min < 60) return t("{min} minute{s} ago", { min: String(min), s: String(min === 1 ? "" : "s") });
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (d.toDateString() === new Date().toDateString()) return t("today at {time}", { time: String(time) });
  return `on ${d.toLocaleDateString([], { month: "short", day: "numeric" })} at ${time}`;
}

/** Lasers whose jobs focus from a red-dot material height (the xTool X1): before Start, make sure the height is the material's.
 *  None for this laser yet: measure or type it first. Not measured or typed since the last Start: ask whether
 *  it's still the material on the laser (the user, 2026-12-06: the X1's first Start went with an old height). */
async function heightReady(): Promise<boolean> {
  const s = getState();
  // lasers that measure with the red dot at a point (the X1): their jobs set the head's focus from the number
  // (the user, 2026-12-06: X1 only; the P-series and the xTool galvos don't ask)
  const fromHeight = capsFor(s.machine).measure === "atPoint";
  if (!s.machine || s.connKind === "virtual" || !setsOwnFocus(s) || !fromHeight || s.heightOk) return true;
  const set = s.heightSet?.machineId === s.machine.id ? s.heightSet : null;
  const measure = canMeasureHeight(s);
  if (!set) {
    await message(
      t("PiLight doesn't know how thick the material is yet, and this laser focuses for it.\n\n{v}, then press Start again.", { v: String(measure ? t("Press Measure in the Job pane to measure it, or type its height there") : t("Type its height in the Job pane")) }),
      { title: t("Material height"), kind: "warning" },
    );
    return false;
  }
  return ask(
    t("The material height is {materialHeight}, {how} {v}.\n\nIs that the material on the laser now? If not, cancel and {v2} in the Job pane.", { materialHeight: String(fmtLen(s.materialHeight, s.units)), how: String(set.how), v: String(whenSaid(set.at)), v2: String(measure ? t("measure it again") : t("type its height")) }),
    { title: t("Material height"), kind: "info", okLabel: t("Start"), cancelLabel: t("Cancel") },
  );
}

/** Show the material-height target so it can be placed (then "Measure here" measures). */
export function startHeightPick() {
  const s = getState();
  if (!s.machine || !s.connected || !linkCaps(s).tools) return toast(t("Connect to the laser over the network first."), "error");
  // a galvo (F2 Ultra) measures at the field's center: no target to place
  if (capsFor(s.machine).measure === "center") return void measureMaterial();
  setState({ heightPicking: true, markPicking: 0 });
}

export const cancelHeightPick = () => setState({ heightPicking: false });

/** Measure the material height with the laser's red dot, at the target on the canvas. */
export async function measureMaterial() {
  const s = getState();
  if (!s.machine || !s.connected || !linkCaps(s).tools) return toast(t("Connect to the laser over the network first."), "error");
  setState({ measuring: true });
  if (!(await pluginsReady())) return;
  try {
    const m = s.machine;
    const how = measureHow(capsFor(m));
    if (!how) {
      setState({ measuring: false, heightPicking: false });
      return toast(t("PiLight hasn't been set up to measure with this model yet — type the material height instead."), "error");
    }
    // the F2 Ultra measures at the field's center (its own auto-focus); the X1 with its red dot and the P-series
    // with its distance sensor at the target
    const center = { x: m.bedW / 2, y: m.bedH / 2 };
    await api.measureHeight(s.session, how.kind === "center" ? center : (s.heightTarget ?? center), placedMachine(m), how);
  } catch (e) {
    setState({ measuring: false, heightPicking: false });
    toast(String(e), "error");
  }
}
