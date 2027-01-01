// Feature plugins, on PiLight's side: which are installed and on, starting each in its own sandbox when it's needed,
// passing its requests to the gate (gate.ts), telling it what happens (events.ts), and ending it if it misbehaves.
// Unsigned ones run in any build (the user, 2026-12-25), after a warning when they're installed; signed ones only in
// official builds (registry_stub.rs says how).
import { isCrystal } from "../crystal";
import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ask } from "@tauri-apps/plugin-dialog";
import wasmUrl from "@jitl/quickjs-wasmfile-release-sync/wasm?url";
import nodeOptimizer from "./included/node-optimizer.piplugin?url";
import { allPages, getState, joinUndo, setState, subscribeStore, switchPage, toast, type Tool } from "../store";
import { getPrefs } from "../prefs";
import { dropPluginPanes, setPluginPanes, showPane, type PaneId } from "../dock";
import { pluginMenu } from "../actions/menu";
import { setPluginFiles } from "../actions/importing";
import { language, t } from "../i18n";
import { LIMITS } from "./engine";
import { watch } from "./events";
import { changedOf, madeOf, madeSize, partsOf, type Made } from "./made";
import type { Doc, Item } from "../types";
import { readForm, readPreview, readToolView, redrawAfter, valuesOf, type Form, type Picked, type Preview, type ToolView, type Values } from "./form";
import { carryOut, isWrite, laserNow, rate, type Caller } from "./gate";
import { iconFile } from "./icon";
import { isMisfit, plain } from "./check";
import { pictures, WithPixels } from "./pictures";
import { extensionOf, Files } from "./files";
import { MAPS } from "./maps";
import { readDevices, readPictureRequest, readRequest, readSecrets, type NetRequest } from "./network";
import { newer } from "../pidev/load";
import { blockOf, readBlocked, readList, updateFor, type Block, type Listed, type PluginList } from "./online";
import { tryPlugins, whyWithout } from "./startup";
import { API } from "./boot";
import { readBox, type PluginBox } from "./boxes";
import { stepping, type StepResult, type Stepper } from "./steps";
import { EVENTS, madeFor, readPackage, type BoxSpec, type Command, type LaserSpec, type Package, type Permission, type When, platform, platformNames } from "./manifest";
import type { FromWorker, ToWorker } from "./worker";

export interface LogLine { at: number; kind: "info" | "error"; text: string }
export interface Plugin extends Package {
  on: boolean;
  /** it came with PiLight: it can be turned off, not removed */
  included: boolean;
  running: boolean;
  /** why PiLight ended it, until it's started again */
  ended: string | null;
  log: LogLine[];
  /** what each of its panels says now, and its fields' values (remembered) */
  views: Record<string, Preview>;
  values: Record<string, Values>;
  /** the devices on the network the user lets it talk to ("192.168.1.50:80") */
  devices: string[];
  /** the password fields filled in, and the device each may go to ("": not agreed yet); the passwords are in the computer's store (secrets.rs) */
  secrets: Record<string, string>;
  /** the only lasers it's to be there for, by id (`laser.useWith`); null: all it's made for */
  only: string[] | null;
  /** which time it was read: another each time it's installed */
  stamp: number;
}
/** The window a plugin has open; only one at a time */
export interface OpenForm {
  plugin: string;
  /** its plugin's name, always shown, so it can't pass for PiLight's own; empty for PiLight's own */
  by: string;
  form: Form;
  /** what the plugin said of the values so far; null: it doesn't show a picture, or hasn't yet */
  preview: Preview | null;
  pictures: boolean;
  /** the values the picture shows, and whether a newer one is on its way */
  shown: Values | null;
  working: boolean;
  /** the user picks a file for one of its fields; null: they changed their mind */
  pick(field: string): Promise<Picked | null>;
  /** …or dropped one on the window: for the field that takes it */
  drop(paths: string[]): Promise<{ field: string; file: Picked } | null>;
  change(v: Values): void;
  /** the values, or null: canceled */
  /** `also`: with the window's second button */
  close(v: Values | null, also?: boolean): void;
}
interface State {
  plugins: Plugin[];
  form: OpenForm | null;
  /** none run for now: the user started PiLight without them, or it froze right after they started */
  paused: "asked" | "trouble" | null;
  /** Developer Mode: plugin files made for this computer can be loaded */
  developer: boolean;
  /** this computer's ID (computer_id.rs), "" if it couldn't be read */
  computer: string;
  /** this build has a list of plugins to look in, and the list once it's been read */
  hasList: boolean;
  list: PluginList | null;
  /** the plugins PiLight has turned off, by the newest list seen (kept) */
  blocked: Block[];
}

let state: State = { plugins: [], form: null, paused: null, developer: false, computer: "", hasList: false, list: null, blocked: [] };
const subs = new Set<() => void>();
const set = (p: Partial<State>) => { state = { ...state, ...p }; subs.forEach((f) => f()); };
const patch = (id: string, p: Partial<Plugin>) => set({ plugins: state.plugins.map((x) => (x.manifest.id === id ? { ...x, ...p } : x)) });
const find = (id: string) => state.plugins.find((p) => p.manifest.id === id);
export const getPlugins = () => state;
export const usePlugins = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => state);

const note = (id: string, kind: LogLine["kind"], text: string) => {
  const p = find(id);
  if (p) patch(id, { log: [...p.log.slice(-199), { at: Date.now(), kind, text }] });
};

// ---------------------------------------------------------------- one plugin running

let wasm: Promise<ArrayBuffer> | null = null;
/** how long PiLight waits for a plugin's part at a set moment, not counting a window it has open for the user, ms */
const STEP_MS = 20_000;
/** as long for focusing instead of PiLight: a slow head can take a while */
const FOCUS_MS = 60_000;
/** how long after its own limit a sandbox that doesn't answer is ended from outside, ms */
const GRACE = 3000;

class Running implements Caller {
  readonly id: string;
  readonly name: string;
  readonly listens = new Set<string>();
  private worker: Worker | null = null;
  private waiting: ToWorker[] = [];
  private up = false;
  /** messages it hasn't dealt with yet: the time by which the oldest has to be */
  private owed: number[] = [];
  private watch = 0;
  /** how many messages it was sent, and has dealt with */
  private sent = 0;
  private dealt = 0;
  private asked: { id: number; method: string; args: string; pixels: Uint8Array | null }[] = [];
  private busy = false;
  private runs = new Map<number, { tab: string; command: { title: string }; changes: number; /** the design before and after its changes */ undo?: { first: Doc; last: Doc }; forms: number; canceled: boolean; refused?: Set<string>; tool?: Tool; step?: { quiet: boolean; done(r: StepResult): void; fail(e: Error): void } }>();
  /** its open window: the request it came with, whether a picture is on its way, and the values to ask about next */
  private form: { id: number; asked: Values | null; next: Values | null; last: Values; typed?: ReturnType<typeof setTimeout> } | null = null;
  private files = new Files(() => this.p.solids);
  private seq = 0;
  /** its open panels: whether one is being drawn, and has to be again */
  private panes = new Map<string, { asked: boolean; again: boolean }>();
  private later = new Map<string, { at: number; timer: ReturnType<typeof setTimeout> }>();
  /** layers' shapes and boxes' parts it was asked for */
  private shaping = new Map<number, { done: (v: unknown) => void; fail: (e: Error) => void }>();
  /** the tool being dragged with: whether a picture of it is on its way, and where the mouse has got to since */
  private tool: { id: string; asked: boolean; next: string | null } | null = null;
  private ownWrites = rate(30, 10_000);
  /** its requests to devices under way, and whether the user is being asked about one */
  private sending = 0;
  private asking = false;

  constructor(private p: Package) {
    this.id = p.manifest.id;
    this.name = p.manifest.name;
    p.manifest.events.forEach((e) => this.listens.add(e));
  }
  can(x: Permission) { return this.p.manifest.permissions.includes(x); }
  has(command: string) { return this.p.manifest.commands.some((c) => c.id === command); }
  get dead() { return this.worker === null && this.up; }

  async start() {
    try {
      const bytes = await (wasm ??= fetch(wasmUrl).then((r) => { if (!r.ok) throw new Error(r.statusText); return r.arrayBuffer(); }));
      if (running.get(this.id) !== this) return; // switched off meanwhile
      const w = (this.worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name: this.id }));
      this.up = true;
      w.onmessage = (e: MessageEvent<FromWorker>) => this.heard(e.data);
      w.onerror = (e) => this.end(e.message || t("It couldn't be started."));
      let last = Date.now();
      this.watch = window.setInterval(() => {
        // while the computer slept or PiLight itself was busy, its answer couldn't get here: that time doesn't count
        const now = Date.now(), lost = now - last - 500;
        last = now;
        if (lost > 500) this.owed = this.owed.map((x) => x + lost);
        else if (this.owed.length && now > this.owed[0]) this.end(t("It stopped answering."));
      }, 500);
      const { id, name, version } = this.p.manifest;
      this.post({ do: "start", wasm: bytes, source: this.p.source, native: this.p.native, info: { id, name, version, pilight: APP_VERSION, app: APP_ID, language: language(), texts: this.p.texts }, limits: LIMITS }, LIMITS.startMs + 5000);
      this.waiting.splice(0).forEach((m) => this.send(m));
      patch(this.id, { running: true, ended: null });
    } catch (e) {
      wasm = null;
      this.end(e instanceof Error ? e.message : String(e));
    }
  }

  private send(m: ToWorker) {
    if (!this.worker) return void (this.up || this.waiting.push(m));
    this.post(m, m.do === "event" || m.do === "draw" || m.do === "drag" || m.do === "box" ? LIMITS.eventMs : m.do === "step" || m.do === "shape" ? LIMITS.stepMs : LIMITS.commandMs);
  }
  private post(m: ToWorker, ms: number) {
    // each is allowed its time after the ones before it
    this.owed.push(Math.max(Date.now(), this.owed[this.owed.length - 1] ?? 0) + ms + GRACE);
    this.sent++;
    this.worker!.postMessage(m, (m.do === "step" || m.do === "answer") && m.pixels ? [m.pixels] : []);
  }

  private heard(m: FromWorker) {
    if (!this.worker) return;
    if (m.is === "idle") {
      this.owed.shift();
      this.dealt++;
      // the next one's time starts now, not when it was sent
      if (this.owed.length) this.owed[0] = Math.min(this.owed[0], Date.now() + LIMITS.commandMs + GRACE);
    } else if (m.is === "asks") {
      const answer = this.p.signed === null ? Promise.resolve("") : invoke<string>("plugin_answer", { id: this.id, question: m.question }).catch(() => "");
      void answer.then((a) => this.worker?.postMessage({ do: "opened", answer: a } satisfies ToWorker));
    } else if (m.is === "log") note(this.id, m.kind, m.text);
    else if (m.is === "ended") this.end(m.why);
    else if (m.is === "done") {
      const r = this.runs.get(m.run);
      this.runs.delete(m.run);
      if (r && m.error !== null) {
        note(this.id, "error", `${r.command.title}: ${m.error}`);
        const misfit = isMisfit(m.error) && t("{name} doesn't work with this version of PiLight. Update it in Tools ▸ Plugins…, or remove it there.", { name: this.name });
        toast(misfit ? (state.developer ? `${misfit}\n(${m.error})` : misfit) : `${this.name}: ${m.error}`, "error");
      }
      if (r?.tool) toolDone(r.tool);
    } else if (m.is === "step") {
      const r = this.runs.get(m.run);
      this.runs.delete(m.run);
      if (!r?.step) return;
      if (r.canceled) r.step.done({ value: false, pixels: null }); // Cancel in its window always works
      else if (m.error !== null) { note(this.id, "error", `${r.command.title}: ${m.error}`); r.step.fail(new Error(plain(m.error, 200))); }
      else r.step.done({ value: JSON.parse(m.json), pixels: m.pixels });
    } else if (m.is === "call") {
      this.asked.push(m);
      if (!this.busy) void this.answerAll();
    }
  }

  /** how long PiLight worked on its requests since it last had a rest from them, ms */
  private worked = 0;
  /** Its requests, one after another, never taking more than about half of PiLight's time. */
  private async answerAll() {
    this.busy = true;
    while (this.asked.length && this.worker) {
      const { id, method, args, pixels } = this.asked.shift()!, t0 = performance.now();
      let ok = true, text: string, picture: ArrayBuffer | undefined;
      try {
        // answered when the user closes it; the plugin's other requests go on meanwhile
        if (method === "ui.form") { this.openForm(id, args); continue; }
        if (method === "ui.read" || method === "ui.convert" || method === "ui.image" || method === "ui.subject" || method === "ui.depth" || method === "ui.saveFile" || method === "ui.savePart" || method === "ui.saved") {
          void this.file(method, JSON.parse(args) as unknown[], pixels)
            .then((r) => (r instanceof WithPixels ? { ok: true, text: JSON.stringify(r.value), pixels: r.pixels } : { ok: true, text: JSON.stringify(r) }), (e) => ({ ok: false, text: e instanceof Error ? e.message : String(e) }))
            .then((a) => { if (this.worker) this.send({ do: "answer", id, ...a, long: this.runs.size > 0 }); });
          continue;
        }
        // a slow device doesn't hold up its other requests either
        if (method.startsWith("network.") || method.startsWith("maps.")) {
          void (method.startsWith("maps.") ? this.map(method, args) : this.request(method, args))
            .then((r) => (r instanceof WithPixels ? { ok: true, text: JSON.stringify(r.value), pixels: r.pixels } : { ok: true, text: JSON.stringify(r) }), (e) => ({ ok: false, text: e instanceof Error ? e.message : String(e) }))
            .then((a) => { if (this.worker) this.send({ do: "answer", id, ...a, long: this.runs.size > 0 }); });
          continue;
        }
        const r = await this.carry(method, args, pixels);
        if (r instanceof WithPixels) picture = r.pixels;
        text = JSON.stringify(r instanceof WithPixels ? r.value : r) ?? "null";
      } catch (e) {
        ok = false;
        text = e instanceof Error ? e.message : String(e);
      }
      if (!this.worker) break;
      this.send({ do: "answer", id, ok, text, long: this.runs.size > 0, pixels: picture });
      // a timer takes 4 ms at least: many small requests share one, or thousands of them would take half a minute
      this.worked += performance.now() - t0;
      if (this.worked >= 8) { await new Promise((r) => setTimeout(r, Math.min(1000, this.worked))); this.worked = 0; }
    }
    this.busy = false;
  }

  /** Files the user picked for it, and one it saves where they say */
  private async file(method: string, args: unknown[], bytes: Uint8Array | null) {
    if (method === "ui.read") return this.files.read(args);
    if (method === "ui.convert") return this.files.convert(args);
    if (method === "ui.image" || method === "ui.subject" || method === "ui.depth") return this.files.image(args, method.slice(3) as "image" | "subject" | "depth");
    if (method === "ui.savePart") return this.files.part(args, bytes);
    if (method === "ui.saved") return this.files.end(args);
    if (!this.runs.size) throw new Error("A file can only be saved from one of the plugin's buttons.");
    if (state.form) throw new Error("A file can only be saved once the window is closed.");
    return this.files.start(args);
  }
  /** One of its commands, for a file dropped on the design */
  async open(c: Command, path: string) { this.command(c, JSON.stringify({ file: await this.files.take(path) })); }

  private async carry(method: string, args: string, pixels: Uint8Array | null): Promise<unknown> {
    if (method === "events.on") {
      const [name] = JSON.parse(args) as unknown[];
      if (typeof name !== "string" || !Object.prototype.hasOwnProperty.call(EVENTS, name)) throw new Error(`There's no event ${String(name).slice(0, 60)}.`);
      const needs = EVENTS[name];
      if (needs && !this.can(needs)) throw new Error(`${name} needs the permission ${needs} in plugin.json.`);
      this.listens.add(name);
      return null;
    }
    if (method === "laser.useWith") {
      if (!this.can("laser.read")) throw new Error("laser.useWith needs the permission laser.read in plugin.json.");
      const [ids] = JSON.parse(args) as unknown[];
      if (ids !== null && !(Array.isArray(ids) && ids.length && ids.every((x) => getState().machines.some((m) => m.id === x)))) throw new Error("useWith takes a list of the lasers' ids (from laser.list), or null for all of them.");
      useWith(this.id, ids as string[] | null);
      return null;
    }
    if (method === "ui.preview") return this.previewed(args, pixels);
    if (method === "panel.view") return this.drawn(args, pixels);
    if (method === "panel.values") {
      const [panel] = JSON.parse(args) as [string], p = find(this.id);
      if (!p?.manifest.panels.some((x) => x.id === panel)) throw new Error(`There's no panel ${plain(String(panel), 40)}.`);
      return panelValues(p, panel);
    }
    if (method === "tool.view") return this.dragged(args);
    if (method === "panel.redraw") {
      // five times a second at most, however often it asks; `after` a while, if it likes: the soonest one counts
      const [panel, options] = JSON.parse(args) as [string, unknown], wait = redrawAfter(options), now = performance.now(), due = this.later.get(panel);
      if (this.panes.has(panel) && !(due && due.at <= now + wait)) {
        clearTimeout(due?.timer);
        this.later.set(panel, { at: now + wait, timer: setTimeout(() => { this.later.delete(panel); if (this.worker) this.redraw(panel); }, wait) });
      }
      return null;
    }
    if (method === "layer.shapes" || method === "box.parts") {
      const [id, v, wrong] = args.length > 16_000_000 ? [Number(/^\[(\d+)/.exec(args)?.[1]), null, "That's too much detail."] : (JSON.parse(args) as unknown[]), s = this.shaping.get(id as number);
      this.shaping.delete(id as number);
      if (wrong !== undefined) s?.fail(new Error(wrong === "interrupted" ? t("It took too long.") : plain(wrong, 200)));
      else s?.done(v);
      return null;
    }
    if (!isWrite(method)) return carryOut(this, method, args, pixels);
    if (this.form) throw new Error("The design can't change while the plugin's window is open.");
    const run = [...this.runs.values()].pop();
    if (this.tool) throw new Error("The design can't change until the mouse is let go.");
    if (run?.step) throw new Error("The design can't change during a photo or while focusing.");
    if (run) {
      // what a button started changes the design it was pressed for, not one brought to the front since
      if (run.tab !== getState().tabId) throw new Error("Another design came to the front meanwhile.");
      if (++run.changes > 1000) {
        this.end(t("It made too many changes at once."));
        throw new Error("Too many changes.");
      }
    } else if (this.ownWrites.busy(this.id)) {
      // answering events with changes that cause more events: it would never end
      this.end(t("It kept changing the design by itself."));
      throw new Error("Too many changes.");
    }
    watcher?.flush(null); // what the user did before this isn't the plugin's doing
    const before = getState().doc;
    try {
      return await carryOut(this, method, args, pixels);
    } finally {
      watcher?.flush(this.id);
      // all one button does is one Undo, unless the user changed something in between
      const { doc, tabId } = getState();
      if (run && doc !== before && tabId === run.tab) {
        if (run.undo?.last === before) joinUndo(run.undo.first);
        run.undo = { first: run.undo?.last === before ? run.undo.first : before, last: doc };
      }
    }
  }

  // -------- devices on the network

  private async request(method: string, args: string): Promise<unknown> {
    if (method !== "network.request" && method !== "network.picture") throw new Error(`There's no ${plain(method, 60)}.`);
    if (!this.can("network.local")) throw new Error(`${method} needs the permission network.local in plugin.json.`);
    if (args.length > 1_000_000) throw new Error("That's too much data in one request.");
    const [url, options] = JSON.parse(args) as unknown[], photo = method === "network.picture" ? readPictureRequest(url, options) : null;
    const request: NetRequest = photo?.request ?? readRequest(url, options);
    if (this.sending >= 4) throw new Error("Four requests are under way already: wait for one to finish (await).");
    if (asksOften.busy(this.id)) throw new Error("Too many requests: 50 in 10 seconds at most.");
    this.sending++;
    try {
      const device = await invoke<string>("plugin_device", { url: request.url });
      if (request.auth) await storing;
      if (request.auth && !Object.prototype.hasOwnProperty.call(find(this.id)?.secrets ?? {}, request.auth.password)) throw new Error(`There's no password in ${plain(request.auth.password, 40)} yet.`);
      await this.allow(device, request.auth?.password, request.url.startsWith("https:"));
      const { machines, address } = getState();
      const what = { plugin: this.id, request, allowed: find(this.id)?.devices ?? [], lasers: [...machines.map((m) => m.address ?? ""), address ?? ""].filter(Boolean) };
      if (!photo) return await invoke("plugin_request", what);
      const { pixels, ...size } = await pictures.open(await invoke<string>("plugin_picture", what), photo.size);
      return new WithPixels(size, pixels);
    } finally {
      this.sending--;
    }
  }
  /** Maps come from the internet, so only while one of its buttons is being carried out, and it can't use that to reach anything else */
  private async map(method: string, args: string): Promise<unknown> {
    const f = Object.prototype.hasOwnProperty.call(MAPS, method) ? MAPS[method] : null;
    if (!f) throw new Error(`There's no ${plain(method, 60)}.`);
    if (!this.can("maps")) throw new Error(`${method} needs the permission maps in plugin.json.`);
    if (args.length > 2000) throw new Error("That's too much data in one request.");
    if (!this.runs.size) throw new Error("Maps can only be downloaded from one of the plugin's buttons.");
    if (this.sending >= 4) throw new Error("Four requests are under way already: wait for one to finish (await).");
    if (asksOften.busy(this.id)) throw new Error("Too many requests: 50 in 10 seconds at most.");
    this.sending++;
    try { return await f(JSON.parse(args) as unknown[]); } finally { this.sending--; }
  }
  /** Go on only if the user lets it talk to this device, and send it the password typed in `secret`. They're asked once, after pressing one of its buttons: never out of the blue, or while the laser works. */
  private async allow(device: string, secret?: string, safe = false) {
    const known = () => !!find(this.id)?.devices.includes(device), allowed = () => known() && (secret === undefined || find(this.id)?.secrets[secret] === device);
    const about = secret === undefined ? device : `${device} ${secret}`;
    if (allowed()) return;
    const run = [...this.runs.values()].pop();
    if (!run || run.step?.quiet) throw new Error(`${device} isn't allowed yet. Press the plugin's button that uses it, and PiLight asks.`);
    const mine = asked.then(async () => {
      if (allowed()) return;
      const s = getState();
      if (!this.worker) throw new Error(t("It was stopped."));
      if (run.refused?.has(about)) throw new Error(`${device} wasn't allowed.`);
      if ((run.refused?.size ?? 0) >= 3) throw new Error("Three devices weren't allowed already.");
      if (s.progress?.running || s.framing) throw new Error("PiLight can't ask about a new device while the laser is working.");
      this.asking = true;
      const yes = await ask(
        (secret === undefined ? t("{name} wants to talk to {device} on your network.", { name: this.name, device })
          : t("{name} wants to send the password you typed in “{field}” to {device} on your network.", { name: this.name, device, field: passwordLabel(find(this.id), secret) }) + (safe ? "" : " " + t("It goes there without encryption, so others on your network could read it."))) + "\n\n" +
        t("Allow it only if you know this device. It could pass on what it's sent. Never allow a laser: some start with a single network message."),
        { title: t("Plugins"), kind: "warning", okLabel: t("Allow"), cancelLabel: t("Don't Allow") },
      ).finally(() => { this.asking = false; });
      if (!yes) {
        (run.refused ??= new Set()).add(about);
        throw new Error(`${device} wasn't allowed.`);
      }
      const p = find(this.id);
      if (!p || !this.worker) throw new Error(t("It was stopped."));
      patch(this.id, { devices: known() ? p.devices : [...p.devices, device], ...(secret === undefined ? {} : { secrets: { ...p.secrets, [secret]: device } }) });
      await save();
    });
    asked = mine.catch(() => {});
    await mine;
  }

  // -------- its window

  private openForm(id: number, args: string) {
    const run = [...this.runs.values()].pop(), s = getState();
    if (!run) throw new Error("A window can only open from one of the plugin's buttons.");
    if (run.step?.quiet) throw new Error("A window can't open now.");
    if (run.canceled) throw new Error("The user closed the window.");
    if (++run.forms > 20) throw new Error("Too many windows.");
    if (state.form) throw new Error("Another plugin window is open.");
    if (s.progress?.running || s.framing) throw new Error("A window can't open while the laser is working.");
    if (run.tab !== s.tabId) throw new Error("Another design came to the front meanwhile.");
    if (args.length > 200_000) throw new Error("That's too much for one window.");
    const [v, pictures] = JSON.parse(args) as unknown[], form = readForm(v, find(this.id)?.values[CHOSEN]);
    this.form = { id, asked: null, next: null, last: valuesOf(form.fields) };
    const words = form.fields.flatMap((x) => (x.type === "text" ? [x.id] : []));
    set({ form: {
      pick: (field) => { const x = form.fields.find((y) => y.type === "file" && y.id === field); return x?.type === "file" ? this.files.pick(x.extensions, x.label) : Promise.resolve(null); },
      drop: async (paths) => {
        for (const path of paths) for (const x of form.fields) if (x.type === "file" && x.extensions.includes(extensionOf(path))) return { field: x.id, file: await this.files.take(path) };
        return null;
      },
      plugin: this.id, by: find(this.id)?.included ? "" : this.name, form, preview: null, pictures: pictures === true, shown: null, working: false,
      change: (x) => {
        const f = this.form;
        if (pictures !== true || f?.id !== id) return;
        // while a text is typed: the picture waits for a pause
        const typing = words.some((w) => x[w] !== f.last[w]) || f.typed !== undefined;
        f.last = x;
        if (typing && !state.form?.working) set({ form: { ...state.form!, working: true } });
        clearTimeout(f.typed);
        f.typed = typing ? setTimeout(() => { f.typed = undefined; if (this.form === f) this.ask(f.last); }, 400) : undefined;
        if (!typing) this.ask(x);
      },
      close: (x, also) => {
        if (this.form?.id !== id) return;
        this.form = null;
        set({ form: null });
        if (!x) run.canceled = true;
        else if (form.remember.length) {
          const p = find(this.id);
          if (p) { patch(this.id, { values: { ...p.values, [CHOSEN]: { ...p.values[CHOSEN], ...Object.fromEntries(form.remember.map((f) => [f, x[f]])) } } }); void save(); }
        }
        this.send({ do: "answer", id, ok: true, text: JSON.stringify(x && also ? { ...x, also: true } : x), long: true });
        // canceled in the middle of a long calculation: it's started afresh, so it can be used again at once
        const upTo = this.sent;
        if (!x) setTimeout(() => { if (this.worker && this.dealt < upTo) afresh(this.id, this); }, 1000);
      },
    } });
    if (pictures === true) this.ask(valuesOf(form.fields));
  }
  /** Ask for a picture of these values: one at a time, and then of the latest. */
  private ask(v: Values) {
    const f = this.form!;
    if (state.form && !state.form.working) set({ form: { ...state.form, working: true } });
    if (f.asked) { f.next = v; return; }
    f.asked = v;
    this.send({ do: "preview", id: f.id, json: JSON.stringify(v) });
  }
  private previewed(args: string, pixels: Uint8Array | null) {
    const f = this.form;
    if (!f?.asked) return null; // closed meanwhile, or never asked for
    if (args.length > 2_000_000) throw new Error("The picture has too much detail.");
    const [id, v] = JSON.parse(args) as unknown[];
    if (id !== f.id) return null;
    // a picture that can't be shown isn't the values' fault, so they can still be used
    const preview = this.read(v, "preview", pixels);
    const next = f.next, shown = f.asked;
    f.asked = f.next = null;
    if (next) this.ask(next);
    // what it had the window change, unless the user has gone on meanwhile
    if (Object.keys(preview.values).length) {
      if (next || f.typed !== undefined) preview.values = {};
      else {
        // the others stay just as they are: a space at the end of a text may have a word coming
        const now = valuesOf(state.form!.form.fields, { ...shown, ...preview.values });
        f.last = preview.values = { ...shown, ...Object.fromEntries(Object.entries(now).filter(([id]) => id in preview.values)) };
      }
    }
    set({ form: { ...state.form!, preview, shown, working: !!next } });
    return null;
  }

  private read(v: unknown, what: string, pixels: Uint8Array | null = null): Preview {
    try { return readPreview(v, pixels); } catch (e) { note(this.id, "error", `${what}: ${e instanceof Error ? e.message : String(e)}`); }
    return { scene: null, values: {}, picture: null, image: null, rows: [], note: "", problem: "", off: [], texts: [], options: {} };
  }

  // -------- its panels

  /** A panel came into view or its values changed: ask what to show under them, one at a time. */
  redraw(panel: string, open = false) {
    let p = this.panes.get(panel);
    if (!p) { if (!open) return; this.panes.set(panel, (p = { asked: false, again: false })); }
    if (p.asked) { p.again = true; return; }
    p.asked = true;
    this.send({ do: "draw", panel, json: JSON.stringify(panelValues(find(this.id)!, panel)) });
  }
  closePanel(panel: string) { this.panes.delete(panel); }
  private drawn(args: string, pixels: Uint8Array | null) {
    if (args.length > 2_000_000) throw new Error("The picture has too much detail.");
    const [panel, v] = JSON.parse(args) as [string, unknown], p = this.panes.get(panel), now = find(this.id);
    if (!p?.asked || !now) return null;
    patch(this.id, { views: { ...now.views, [panel]: this.read(v, panel, pixels) } });
    // while a slider is dragged: the picture has time to be shown
    setTimeout(() => {
      p.asked = false;
      if (p.again && this.worker) { p.again = false; this.redraw(panel); }
    }, 60);
    return null;
  }
  press(panel: string, button: string, label: string) {
    if (this.runs.size) return toast(t("{name} is still working.", { name: this.name }));
    const run = ++this.seq;
    this.runs.set(run, { tab: getState().tabId, command: { title: label }, changes: 0, forms: 0, canceled: false });
    this.send({ do: "press", run, panel, json: JSON.stringify([button, panelValues(find(this.id)!, panel)]) });
  }

  // -------- its tools

  /** The mouse went down with one of its tools. False: it's still working on the last one. */
  grab(id: string): boolean {
    if (this.runs.size) { toast(t("{name} is still working.", { name: this.name })); return false; }
    this.tool = { id, asked: false, next: null };
    return true;
  }
  /** One picture at a time, and then of where the mouse has got to */
  drag(json: string) {
    const d = this.tool;
    if (!d) return;
    if (d.asked) { d.next = json; return; }
    d.asked = true;
    this.send({ do: "drag", tool: d.id, json });
  }
  private dragged(args: string) {
    const d = this.tool;
    if (!d?.asked) return null;
    let view: ToolView = { shapes: [], note: "", problem: "" };
    try {
      if (args.length > 2_000_000) throw new Error("The picture has too much detail.");
      const [id, v] = JSON.parse(args) as unknown[];
      if (id !== d.id) return null;
      view = readToolView(v);
    } catch (e) {
      note(this.id, "error", `${d.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
    d.asked = false;
    showTool(view);
    if (d.next !== null) { const next = d.next; d.next = null; this.drag(next); }
    return null;
  }
  drop(tool: Tool, title: string, json: string) {
    const d = this.tool;
    this.tool = null;
    if (!d) return;
    const run = ++this.seq;
    this.runs.set(run, { tab: getState().tabId, command: { title }, changes: 0, forms: 0, canceled: false, tool });
    this.send({ do: "drop", run, tool: d.id, json });
  }
  letGo() { this.tool = null; }

  // -------- steps

  step(when: string, title: string, info: Record<string, unknown>, pixels: ArrayBuffer | null, quiet: boolean): Promise<StepResult> {
    if (this.runs.size) return Promise.reject(new Error(t("{name} is still working.", { name: this.name })));
    const run = ++this.seq;
    return new Promise((done, fail) => {
      let left = when === "focus.instead" ? FOCUS_MS : STEP_MS;
      const clock = setInterval(() => {
        // the user's own time in its window, or with a question about it, doesn't count
        if (this.form || this.asking || (left -= 250) > 0) return;
        clearInterval(clock);
        this.runs.delete(run);
        fail(new Error(t("It took too long.")));
      }, 250);
      const over = <T,>(f: (x: T) => void) => (x: T) => { clearInterval(clock); f(x); };
      this.runs.set(run, { tab: getState().tabId, command: { title: title || when }, changes: 0, forms: 0, canceled: false, step: { quiet, done: over(done), fail: over(fail) } });
      this.send({ do: "step", run, when, json: JSON.stringify(info), pixels });
    });
  }

  // -------- layers

  /** The shapes of a layer it has settings on, for the job */
  shapes(json: string) { return this.work((id) => ({ do: "shape", id, json })); }
  /** The parts of one of its boxes */
  box(box: string, json: string) { return this.work((id) => ({ do: "box", id, box, json })); }
  private work(m: (id: number) => ToWorker): Promise<unknown> {
    const id = ++this.seq;
    return new Promise((done, fail) => {
      const late = setTimeout(() => { this.shaping.delete(id); fail(new Error(t("It took too long."))); }, 20_000);
      const over = <T,>(f: (x: T) => void) => (x: T) => { clearTimeout(late); f(x); };
      this.shaping.set(id, { done: over(done), fail: over(fail) });
      this.send(m(id));
    });
  }

  command(c: Command, made?: string) {
    if (this.runs.size) return toast(t("{name} is still working.", { name: this.name }));
    const run = ++this.seq;
    this.runs.set(run, { tab: getState().tabId, command: c, changes: 0, forms: 0, canceled: false });
    this.send({ do: "command", run, name: c.id, made });
  }
  event(name: string, json: string) {
    // one that can't keep up misses some, rather than having them pile up
    if (this.owed.length > 200 || this.waiting.length > 200) return;
    this.send({ do: "event", name, json });
  }

  /** PiLight ends it: it did something it can't go on from. */
  private end(why: string) {
    if (running.get(this.id) === this) running.delete(this.id);
    this.stop();
    note(this.id, "error", why);
    patch(this.id, { running: false, ended: why });
    toast(t("{name} was stopped. {why}", { name: this.name, why }), "error");
  }
  /** Whether it's still at something begun in a tab that has closed */
  strayed(tabs: string[]) { return [...this.runs.values()].some((r) => !tabs.includes(r.tab)); }
  openPanels() { return [...this.panes.keys()]; }
  stop() {
    this.files.stop();
    clearInterval(this.watch);
    this.worker?.terminate();
    this.worker = null;
    this.up = true;
    const runs = [...this.runs.values()];
    this.runs.clear();
    this.tool = null;
    for (const r of runs) { r.step?.fail(new Error(t("It was stopped."))); if (r.tool) toolDone(r.tool); }
    this.panes.clear();
    this.shaping.forEach((s) => s.fail(new Error(t("It was stopped."))));
    this.shaping.clear();
    if (this.form) { this.form = null; set({ form: null }); }
    this.asked = [];
  }
}

setPluginFiles({ open: openInPlugin, extensions: () => active().flatMap((p) => p.manifest.files.flatMap((f) => f.extensions)) });
pluginMenu.run = runPluginCommand;

/** the last question about a device: the next waits for it */
let asked: Promise<void> = Promise.resolve();
const asksOften = rate(50, 10_000);
/** Don't let a plugin talk to a device any more. */
export function forgetDevice(id: string, device: string) {
  const p = find(id);
  if (!p) return;
  patch(id, { devices: p.devices.filter((d) => d !== device), secrets: Object.fromEntries(Object.entries(p.secrets).map(([f, d]) => [f, d === device ? "" : d])) });
  void save();
}
const passwordLabel = (p: Plugin | undefined, field: string) => p?.manifest.panels.flatMap((x) => x.fields).flatMap((f) => (f.type === "password" && f.id === field ? [f.label] : []))[0] ?? field;
/** passwords this computer couldn't store: there until PiLight quits, so not in the plugins' file */
const passing = new Set<string>();
/** The user typed a password in a panel, or took it out (""). A new one may only go somewhere once they've agreed again. */
export function setPassword(id: string, panel: string, field: string, text: string) { return (storing = storePassword(id, panel, field, text)); }
/** the last one on its way: a button pressed right after typing it waits for it */
let storing: Promise<void> = Promise.resolve();
async function storePassword(id: string, panel: string, field: string, text: string) {
  try {
    const kept = await invoke<boolean>("plugin_password", { plugin: id, field, text }), p = find(id);
    if (!p) return;
    const { [field]: _, ...rest } = p.secrets;
    passing[kept ? "delete" : "add"](`${id}/${field}`);
    if (!kept) toast(t("This computer has nowhere safe to keep a password, so PiLight forgets it when you quit."));
    patch(id, { secrets: text ? { ...rest, [field]: "" } : rest });
    openPanel(id, panel);
    await save();
  } catch (e) { toast(String(e), "error"); }
}

let APP_VERSION = "", APP_ID = "";
const running = new Map<string, Running>();
let watcher: ReturnType<typeof watch> | null = null;

/** The running plugin, started if it wasn't. */
function run(p: Plugin): Running {
  let r = running.get(p.manifest.id);
  if (!r) {
    r = new Running(p);
    running.set(p.manifest.id, r);
    void r.start();
  }
  return r;
}
function halt(id: string) {
  running.get(id)?.stop();
  running.delete(id);
}

/** Stop a plugin in the middle of something and start it again */
function afresh(id: string, r: Running) {
  if (running.get(id) !== r) return;
  const panels = r.openPanels();
  halt(id);
  patch(id, { running: false });
  panels.forEach((x) => openPanel(id, x));
}

/** Beside its panels' values: what was chosen last in its windows, for the fields they remember (no panel can have this id) */
const CHOSEN = "last chosen";
/** The values of a panel's fields */
export const panelValues = (p: Plugin, panel: string): Values => {
  const fields = p.manifest.panels.find((x) => x.id === panel)?.fields ?? [];
  // of a password, only whether there is one
  return { ...valuesOf(fields, p.values[panel]), ...Object.fromEntries(fields.flatMap((f) => (f.type === "password" ? [[f.id, Object.prototype.hasOwnProperty.call(p.secrets, f.id)]] : []))) };
};

/** The plugins that run: the ones that are on, unless PiLight has turned them off */
const runs = (s: State) => s.paused ? [] : s.plugins.filter((p) => p.on && forHere(s, p) && !blockedIn(s, p));
/** Why PiLight has turned a plugin off, or null */
export const blockedIn = (s: State, p: Package) => blockOf(s.blocked, p.manifest.id, p.manifest.version);
/** A plugin runs if it came with PiLight, from its list (signed), or in a file made for this computer. So does a signed one
 *  that's installed: its file was checked when it was loaded. */
export const forHere = (s: State, p: Plugin) => p.included || (forPlatform(p) && (p.signed !== null || p.manifest.computers.includes(s.computer)));
export const forPlatform = (p: Package) => p.manifest.platforms.includes(platform());
function checkPlatform(p: Package) { if (!forPlatform(p)) throw new Error(t("{name} is only for {platforms}.", { name: p.manifest.name, platforms: platformNames(p.manifest.platforms) })); }
const active = () => runs(state);

/** Whether a part of a plugin is there for the laser in front: what plugin.json says of it, and the lasers it chose itself.
 *  One that chose lasers since removed is there for all again, so it can be set up anew. */
function here(p: Plugin, lasers: LaserSpec[] = []): boolean {
  const { machine, machines } = getState();
  if (!madeFor(p.manifest.lasers, machine) || !madeFor(lasers, machine)) return false;
  return !p.only?.some((id) => machines.some((m) => m.id === id)) || p.only.includes(machine?.id ?? "");
}
/** Nothing of the plugin is there for the laser in front (its parts may still differ) */
export const elsewhere = (p: Plugin) => !here(p);
/** It's there for just these lasers from now on; null: for all it's made for */
export function useWith(id: string, ids: string[] | null) {
  const p = find(id), only = ids && [...new Set(ids)];
  if (!p || JSON.stringify(p.only) === JSON.stringify(only)) return;
  patch(id, { only });
  settle();
  void save();
}
/** Another laser came to the front, or this one changed: what's there for it may be something else. */
let front = "";
subscribeStore(() => {
  const { machine: m, machines } = getState();
  const picky = state.plugins.some((p) => p.only || p.manifest.lasers.length || [...p.manifest.commands, ...p.manifest.panels, ...p.manifest.tools, ...p.manifest.boxes].some((x) => x.lasers.length));
  const now = picky ? JSON.stringify([m?.id, m?.kind, m?.maker, m?.model, machines.length]) : "";
  if (now === front) return;
  front = now;
  set({});
  settle();
});

/** A tab closed: a plugin still at something there is started afresh, so it doesn't go on for a laser and a design that
 *  are gone, or count as "still working" in the other tabs (the user, 2026-12-28). */
let tabsWere = getState().tabs;
subscribeStore(() => {
  const { tabs } = getState();
  if (tabs === tabsWere) return;
  tabsWere = tabs;
  for (const [id, r] of [...running]) {
    if (r.strayed(tabs)) afresh(id, r);
  }
});

/** The newer version in PiLight's list, if this PiLight can use it. */
export const updateOf = (s: State, p: Plugin) => {
  const u = p.signed !== null ? updateFor(s.list, p.manifest.id, p.manifest.version) : null;
  return u && u.api <= API ? u : null;
};

/** After anything about the plugins changed: the menus, and whether anything needs watching. */
function settle() {
  const l = active();
  for (const id of [...running.keys()]) if (!l.some((p) => p.manifest.id === id)) { halt(id); if (find(id)) patch(id, { running: false }); }
  const listen = l.some((p) => !p.included || p.manifest.events.length > 0); // no work for the ones everybody has
  if (listen && !watcher) watcher = watch(tell);
  else if (!listen) { watcher?.stop(); watcher = null; }
  const items = l.flatMap((p) => p.manifest.menus.filter((m) => m.menu !== "workspace" && here(p, commandOf(p, m.command).lasers)).map((m) => ({ menu: m.menu, id: commandId(p, m.command), title: titleOf(p, m.command) })));
  // its panels: tabs on the right, and in the View menu
  const panes = l.flatMap((p) => p.manifest.panels.filter((x) => here(p, x.lasers)).map((x) => ({ id: paneId(p, x.id), title: x.title, hint: t("{name} plugin", { name: p.manifest.name }) })));
  setPluginPanes(panes);
  items.push(...panes.map((x) => ({ menu: "view" as const, id: `view.panel.${x.id}`, title: x.title })));
  // the tool in use may have gone
  if (getState().tool.startsWith("plugin:") && !toolOf(getState().tool)) { toolView = null; setState({ tool: "select" }); }
  // a job made with other plugins on isn't this one
  const pluginJob = l.filter((p) => p.manifest.layer).map((p) => `${p.manifest.id}@${p.manifest.version}:${p.stamp}`).join();
  if (getState().pluginJob !== pluginJob) setState({ pluginJob });
  const icons = Object.fromEntries(l.flatMap((p) => p.manifest.commands.filter((c) => c.icon).map((c) => [commandId(p, c.id), iconFile(c.icon!)])));
  void Promise.resolve(invoke("set_plugin_menu", { items, icons, any: state.plugins.some((p) => !p.included), updates: hasUpdates(state) })).catch(() => {});
}

function tell(name: string, data: unknown, by: string | null) {
  let json: string | null = null, plain: string | null = null;
  const needs = EVENTS[name];
  for (const p of active()) {
    const { id, permissions, events } = p.manifest;
    if (id === by || (needs && !permissions.includes(needs))) continue;
    const r = running.get(id);
    // it wakes a plugin that asked for that, unless PiLight had to end it
    if (r ? !r.listens.has(name) : p.ended || !events.includes(name)) continue;
    // which laser it's about is only for those that may see the lasers
    run(p).event(name, permissions.includes("laser.read") ? (json ??= JSON.stringify(data)) : (plain ??= JSON.stringify({ ...(data as object), laser: undefined })));
  }
}

// ---------------------------------------------------------------- buttons

const commandId = (p: Package, c: string) => `plugin:${p.manifest.id}:${c}`;
const commandOf = (p: Package, c: string) => p.manifest.commands.find((x) => x.id === c)!;
const titleOf = (p: Package, c: string) => commandOf(p, c).title;
export interface Button { id: string; title: string; plugin: string; command: Command; position: "start" | "end" }
/** The buttons plugins put in a place: a toolbar, or the right-click menu */
export const buttonsFor = (s: State, bar: string): Button[] =>
  runs(s).flatMap((p) =>
    [...(bar === "workspace" ? p.manifest.menus.filter((m) => m.menu === bar) : p.manifest.toolbar.filter((b) => b.bar === bar))].filter((b) => here(p, commandOf(p, b.command).lasers)).map((b) => {
      const command = p.manifest.commands.find((c) => c.id === b.command)!;
      return { id: commandId(p, b.command), title: command.title, plugin: p.included ? "" : p.manifest.name, command, position: "position" in b ? b.position : "end" };
    }));

/** The right-click menu's items for what's selected, or while editing nodes. With shapes and pictures selected, those for either; one that would only
 *  open what Edit in … opens is left out. */
export function rightClickItems(s: State, sel: Item[], nodes = false): Button[] {
  const now: When[] = nodes ? ["nodes"] : sel.length ? [...new Set(sel.map((i): When => (i.kind === "image" ? "pictures" : "shapes")))] : ["nothing"];
  if (sel.some(isCrystal)) return []; // its image isn't one to change
  const wanted = new Set(runs(s).flatMap((p) => p.manifest.menus.filter((m) => m.menu === "workspace" && (m.when ? m.when.some((w) => now.includes(w)) : !nodes)).map((m) => commandId(p, m.command))));
  const e = sel.length === 1 && sel[0].kind === "image" ? editorOf(s, sel[0]) : null, editing = e && commandId(e.p, e.command.id);
  return buttonsFor(s, "workspace").filter((b) => wanted.has(b.id) && b.id !== editing);
}

export interface OwnPanelButton extends Omit<Button, "position"> { whileRunning: boolean }
/** The buttons plugins put at the bottom of one of PiLight's own panels */
export const panelButtonsFor = (s: State, panel: PaneId): OwnPanelButton[] =>
  runs(s).flatMap((p) => p.manifest.panelButtons.filter((b) => b.panel === panel && here(p, commandOf(p, b.command).lasers)).map((b) => {
    const command = commandOf(p, b.command);
    return { id: commandId(p, b.command), title: command.title, plugin: p.included ? "" : p.manifest.name, command, whileRunning: b.whileRunning };
  }));

/** A plugin's menu item or button was pressed ("plugin:<its id>:<command>"). */
export function runPluginCommand(id: string) {
  const [, plugin, name] = id.split(":");
  const p = active().find((x) => x.manifest.id === plugin), c = p?.manifest.commands.find((x) => x.id === name);
  if (!p || !c || !here(p, c.lasers)) return;
  if (c.needs === "selection" && !getState().selection.length) return toast(t("Select something first."));
  run(p).command(c);
}

/** The plugins' buttons that open files of this kind */
const openers = (path: string) => active().flatMap((p) => p.manifest.files.flatMap((f) => { const c = commandOf(p, f.command); return f.extensions.includes(extensionOf(path)) && here(p, c.lasers) ? [{ p, c }] : []; }));
/** A file was dropped on the design or picked for Import: a plugin that takes such files opens it. False: none does */
export async function openInPlugin(path: string): Promise<boolean> {
  const all = openers(path);
  if (all.length < 2) { if (all[0]) await run(all[0].p).open(all[0].c, path); return !!all.length; }
  // more than one could: the user says which
  const [{ Menu }, { popupMenu }] = await Promise.all([import("@tauri-apps/api/menu"), import("../panelsWindow")]);
  await popupMenu(await Menu.new({ items: all.map(({ p, c }) => ({ text: c.title, action: () => void run(p).open(c, path) })) }));
  return true;
}

/** One of the plugins has an update: a dot on the Plugins… icon, in the menu and on the toolbar */
export const hasUpdates = (s: State) => s.plugins.some((p) => updateOf(s, p) !== null);

/** The plugin that can edit an object it made, if it's there and on */
export function editorOf(s: State, it: Item | undefined) {
  const made = it?.kind === "vector" ? madeOf(it) : it && changedOf(it), p = made && runs(s).find((x) => x.manifest.id === made.plugin), command = p?.manifest.commands.find((c) => c.id === made!.command);
  return made && p && command && (!("from" in made) || pictures.has(made.from)) ? { made, p, command } : null;
}
/** Edit was pressed on something a plugin made: its command runs again, told what it's to change. */
export function editMade(it: Item) {
  const e = editorOf(state, it), id = it.id, has = (p: { doc: { items: Item[] } }) => p.doc.items.some((i) => i.id === id && i.partOf === it.partOf);
  if (!e) return;
  // it may be on another page than the part that was clicked
  if (!has(getState())) {
    const page = allPages().find(has);
    if (!page) return;
    switchPage(page.id);
    setState({ selection: [id] });
  }
  const items = allPages().flatMap((p) => p.doc.items);
  const { width, height } = it.kind === "image" ? { width: it.w, height: it.h } : madeSize(e.made as Made), n = (v: number) => +v.toFixed(3);
  run(e.p).command(e.command, JSON.stringify({ id, name: it.name, layer: it.layerId, width: n(width), height: n(height), values: e.made.values, ...(it.partOf ? { parts: partsOf(items, it) } : {}) }));
}

// ---------------------------------------------------------------- panels and layers

const paneId = (p: Package, panel: string): PaneId => `plugin:${p.manifest.id}:${panel}`;
/** The plugin and panel a tab on the right is of */
export function paneOf(s: State, id: PaneId) {
  const [, plugin, panel] = id.split(":"), p = s.plugins.find((x) => x.manifest.id === plugin), spec = p?.manifest.panels.find((x) => x.id === panel);
  return p && spec ? { p, spec } : null;
}
/** Its panel came into view. `again`: the user starts a plugin PiLight had to end */
export function openPanel(id: string, panel: string, again = false) {
  const p = active().find((x) => x.manifest.id === id);
  if (p && (again || !p.ended)) run(p).redraw(panel, true);
}
export const closePanel = (id: string, panel: string) => running.get(id)?.closePanel(panel);
export function setPanelValues(id: string, panel: string, v: Values) {
  const p = find(id);
  if (!p) return;
  patch(id, { values: { ...p.values, [panel]: v } });
  openPanel(id, panel);
  clearTimeout(saving);
  saving = window.setTimeout(() => void save(), 1000);
}
let saving = 0;
export const laserBusy = (s: ReturnType<typeof getState>) => !!s.progress?.running || s.framing || !!s.upload;
export function pressPanel(id: string, panel: string, button: string, label: string) {
  const p = active().find((x) => x.manifest.id === id);
  const f = p?.manifest.panels.find((x) => x.id === panel)?.fields.find((x) => x.type === "button" && x.id === button);
  // the panel shows these off already: this is for a press that crossed with the change
  if (!p || f?.type !== "button" || (laserBusy(getState()) && !f.whileRunning) || p.views[panel]?.off.includes(button)) return;
  // a password typed just before is put away first, so the plugin sees it's there
  void storing.then(() => run(p).press(panel, button, label));
}
// ---------------------------------------------------------------- drawing tools and steps

const toolId = (p: Package, tool: string): Tool => `plugin:${p.manifest.id}:${tool}`;
/** Plugins' tools, for the left side of the window */
export const toolsFrom = (s: State) => runs(s).flatMap((p) => p.manifest.tools.filter((x) => here(p, x.lasers)).map((x) => ({ ...x, tool: toolId(p, x.id), plugin: p.manifest.name })));
function toolOf(tool: Tool) {
  const [, id, name] = tool.split(":"), p = active().find((x) => x.manifest.id === id), spec = p?.manifest.tools.find((x) => x.id === name && here(p, x.lasers));
  return p && spec ? { p, spec } : null;
}
export const toolHint = (tool: Tool) => toolOf(tool)?.spec.hint || toolOf(tool)?.spec.title || "";

/** What the tool in use shows on the design now; drawn by the canvas, which `onToolView` tells */
let toolView: ToolView | null = null;
export const getToolView = () => toolView;
const lookers = new Set<() => void>();
export const onToolView = (f: () => void) => { lookers.add(f); return () => { lookers.delete(f); }; };
const showTool = (v: ToolView | null) => { toolView = v; lookers.forEach((f) => f()); };
/** what it had drawn stays until the plugin has put the real thing in the design */
function toolDone(tool: Tool) {
  showTool(null);
  if (getPrefs().selectAfterDraw && getState().tool === tool) setState({ tool: "select" });
}

/** Where a drag with the tool began and has got to, in the design's mm */
export interface ToolAt { from: { x: number; y: number }; to: { x: number; y: number }; shift: boolean }
const told = ({ from, to, shift }: ToolAt) => { const n = (v: number) => +v.toFixed(4); return JSON.stringify({ from: { x: n(from.x), y: n(from.y) }, to: { x: n(to.x), y: n(to.y) }, shift }); };
export function grabTool(tool: Tool): boolean {
  const x = toolOf(tool);
  if (!x || !run(x.p).grab(x.spec.id)) return false;
  showTool(null);
  return true;
}
// only while it runs: one PiLight had to end isn't started again by the mouse moving
export const dragTool = (tool: Tool, at: ToolAt) => running.get(tool.split(":")[1])?.drag(told(at));
export function dropTool(tool: Tool, at: ToolAt) {
  const x = toolOf(tool), r = x && running.get(x.p.manifest.id);
  if (r) r.drop(tool, x.spec.title, told(at)); else showTool(null);
}
export function cancelTool(tool: Tool) { running.get(tool.split(":")[1])?.letGo(); showTool(null); }

stepping.at = (when): Stepper[] => active().flatMap((p) => {
  const s = p.manifest.steps.find((x) => x.at === when), { machine } = getState();
  if (!s || !machine || !here(p, s.lasers)) return [];
  return [{
    plugin: p.manifest.id, name: p.manifest.name, title: s.title,
    run: (info, pixels, quiet) => {
      if (quiet && p.ended) return Promise.reject(new Error(p.ended));
      return run(p).step(when, s.title, p.manifest.permissions.includes("laser.read") ? { ...info, laser: laserNow(getState()) } : info, pixels, quiet);
    },
  }];
});

/** The plugins with settings for layers */
export const layerPlugins = () => active().filter((p) => p.manifest.layer);
/** Its layer settings are for the laser in front */
export const layerHere = (p: Plugin) => here(p, p.manifest.layer!.lasers);
/** `auto`: not something the user pressed, so a plugin PiLight had to end stays ended */
export function layerShapes(p: Plugin, json: string, auto: boolean): Promise<unknown> {
  if (auto && p.ended) return Promise.reject(new Error(p.ended));
  return run(p).shapes(json);
}

// ---------------------------------------------------------------- boxes

export interface BoxType { key: string; plugin: string; title: string; hint: string; fields: BoxSpec["fields"]; /** its plugin as it was read: another one gives other parts */ stamp: number }
/** The types of box plugins add to the Box Maker */
export const boxesFrom = (s: State): BoxType[] => runs(s).flatMap((p) => p.manifest.boxes.filter((b) => here(p, b.lasers)).map((b) => ({ key: `plugin:${p.manifest.id}:${b.id}`, plugin: p.manifest.name, title: b.title, hint: b.hint, fields: b.fields, stamp: p.stamp })));
/** Its parts for these values. `again`: the user starts a plugin PiLight had to end */
export async function boxParts(key: string, thickness: number, values: Values, again: boolean): Promise<PluginBox> {
  const [, id, box] = key.split(":"), p = active().find((x) => x.manifest.id === id);
  if (!p) throw new Error(t("It was stopped."));
  if (p.ended && !again) throw new Error(p.ended);
  const v = await run(p).box(box, JSON.stringify({ thickness, values }));
  try { return readBox(v); } catch (e) { note(id, "error", `${box}: ${e instanceof Error ? e.message : String(e)}`); throw e; }
}

// ---------------------------------------------------------------- installing

const LIST = "plugins.json";
const fileOf = (id: string) => `plugin-${id}.json`;
const save = () => invoke("appdata_save", { name: LIST, json: JSON.stringify({ developer: state.developer || undefined, plugins: [...state.plugins.map((p) => ({ id: p.manifest.id, included: p.included || undefined, on: p.on, permissions: p.manifest.permissions, values: p.values, devices: p.devices, secrets: Object.fromEntries(Object.entries(p.secrets).filter(([f]) => !passing.has(`${p.manifest.id}/${f}`))), only: p.only ?? undefined })), ...closed.filter((x) => !find(x.id))] }, null, 1) }).catch((e) => toast(String(e), "error"));
/** in the list, but this PiLight couldn't read them (a signed one in a build without the keys, say): kept for one that can */
let closed: { id: string }[] = [];
const bytesOf = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

/** Read a plugin's file, signed or not. `checked`: its compiled code too. */
async function openFile(b64: string, checked = false): Promise<Package> {
  // "PIHOME1", as base64 has it: from the registry, locked with this computer's key
  if (!b64.startsWith("UElIT01FM")) return readPackage(bytesOf(b64), checked);
  const o = await invoke<{ key: string; id: string; version: string; b64: string }>("plugin_open", { b64 }).catch((e) => { throw new Error(String(e)); });
  const p = await readPackage(bytesOf(o.b64), checked);
  if (p.manifest.id !== o.id || p.manifest.version !== o.version) throw new Error(t("It isn't a plugin file ({error}).", { error: "id" }));
  return { ...p, signed: o.key };
}

/** PiLight's own plugins that come with it (made in PiLight-plugins, plugins/pack.sh) */
const INCLUDED = [nodeOptimizer];
const readIncluded = async () => (await Promise.all(INCLUDED.map(async (url) => {
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(r.statusText);
    return [await readPackage(new Uint8Array(await r.arrayBuffer()))];
  } catch (e) { console.warn("plugin", url, e); return []; }
}))).flat();

const readOnly = (v: unknown) => { const l = Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 100) : []; return l.length ? l : null; };

/** At start, once the lasers are known (so they aren't told as new). */
export async function loadPlugins(version: string, app = "") {
  APP_VERSION = version;
  APP_ID = app;
  const raw = await invoke<string>("appdata_load", { name: LIST }).catch(() => "");
  let v: { plugins?: unknown; developer?: unknown } = {};
  try { v = JSON.parse(raw || "{}"); } catch { /* none, then */ }
  const plugins: Plugin[] = [], own = await readIncluded();
  closed = [];
  const kept = (Array.isArray(v.plugins) ? v.plugins : []) as { id?: unknown; included?: unknown; on?: unknown; permissions?: unknown; values?: unknown; devices?: unknown; secrets?: unknown; only?: unknown }[];
  for (const p of own) {
    const x = kept.find((k) => k?.id === p.manifest.id);
    plugins.push({ ...p, included: true, on: x?.on !== false, running: false, ended: null, log: [], views: {}, values: (x?.values && typeof x.values === "object" ? x.values : {}) as Plugin["values"], devices: readDevices(x?.devices), secrets: readSecrets(x?.secrets), only: readOnly(x?.only), stamp: ++stamps });
  }
  for (const x of kept) {
    if (typeof x?.id !== "string") continue;
    const mine = plugins.findIndex((p) => p.manifest.id === x.id);
    if (mine >= 0 && x.included === true) continue;
    try {
      const p = await openFile(JSON.parse(await invoke<string>("appdata_load", { name: fileOf(x.id) })).file);
      if (p.manifest.id !== x.id) continue;
      // PiLight's own is used unless there's a newer one from PiLight's list
      if (mine >= 0) { if (p.signed === null || newer(p.manifest.version, plugins[mine].manifest.version) <= 0) continue; plugins.splice(mine, 1); }
      // off if it asks for more than the user agreed to
      const agreed = Array.isArray(x.permissions) ? x.permissions : [];
      plugins.push({ ...p, included: false, on: x.on === true && p.manifest.permissions.every((q) => agreed.includes(q)), running: false, ended: null, log: [], views: {}, values: (x.values && typeof x.values === "object" ? x.values : {}) as Plugin["values"], devices: readDevices(x.devices), secrets: readSecrets(x.secrets), only: readOnly(x.only), stamp: ++stamps });
    } catch (e) {
      console.warn("plugin", x.id, e);
      if (mine < 0) closed.push({ ...x, id: x.id });
    }
  }
  try {
    const seen = JSON.parse(await invoke<string>("appdata_load", { name: SEEN }));
    seenNumber = Number(seen.number) || 0;
    set({ blocked: readBlocked(seen.blocked) });
  } catch { /* none seen yet */ }
  set({ paused: await whyWithout(), plugins, developer: v.developer === true, computer: await computerId(), hasList: await invoke<boolean>("plugin_has_list").then((x) => x === true, () => false) });
  if (state.paused) toast(state.paused === "asked" ? t("PiLight started without plugins.") : t("PiLight stopped right after its plugins started last time, so they're off. Turn them on in the Plugins window."), state.paused === "asked" ? undefined : "error");
  else if (active().some((p) => !p.included)) await tryPlugins();
  settle();
  // what PiLight has turned off since, and what's newer; quietly, as with PiLight's own updates
  if (state.hasList && getPrefs().checkUpdatesOnStart && plugins.some((p) => p.signed !== null)) void checkList().catch((e) => console.warn("plugin list", e));
}

// ---------------------------------------------------------------- PiLight's list

const SEEN = "plugin-list.json";
let seenNumber = 0;
/** Read PiLight's list of plugins, and turn off what it has turned off. */
export async function checkList() {
  const list = readList(await invoke("plugin_list").catch((e) => { throw new Error(String(e)); }));
  if (list.number < seenNumber) throw new Error(t("The plugin list is older than the last one PiLight read, so it wasn't used."));
  const before = active();
  set({ list, blocked: list.blocked });
  if (list.number > seenNumber) {
    seenNumber = list.number;
    await invoke("appdata_save", { name: SEEN, json: JSON.stringify({ number: list.number, blocked: list.blocked }) }).catch((e) => toast(String(e), "error"));
  }
  settle();
  for (const p of before) {
    const b = blockedIn(state, p);
    if (b) toast(t("PiLight turned off {name}: {why}", { name: p.manifest.name, why: b.why }), "error");
  }
}
/** Fetch a plugin in the list; it isn't installed yet. */
export async function fetchListed(e: Listed) {
  const b64 = await invoke<string>("plugin_fetch", { id: e.id }).catch((x) => { throw new Error(String(x)); });
  const p = await openFile(b64, true);
  if (p.signed === null || p.manifest.id !== e.id || p.manifest.version !== e.version) throw new Error(t("That isn't the plugin the list names."));
  return { b64, ...p };
}

/** Turn the plugins on again after a start without them. */
export async function resumePlugins() {
  set({ paused: null });
  if (active().some((p) => !p.included)) await tryPlugins();
  settle();
}

/** Put a plugin in (over an older one with the same id). The user has agreed to its permissions. */
export async function installPlugin(p: Package, b64: string, on = true) {
  const { id } = p.manifest, block = blockedIn(state, p);
  checkPlatform(p);
  if (block) throw new Error(t("PiLight turned off {name}: {why}", { name: p.manifest.name, why: block.why }));
  if (p.signed === null && find(id)?.included) throw new Error(t("{name} comes with PiLight, so another one can't take its place.", { name: find(id)!.manifest.name }));
  halt(id);
  await invoke("appdata_save", { name: fileOf(id), json: JSON.stringify({ file: b64 }) });
  const had = find(id), next: Plugin = { ...p, included: false, on, running: false, ended: null, log: [], views: {}, values: had?.values ?? {}, devices: p.manifest.permissions.includes("network.local") ? had?.devices ?? [] : [], secrets: p.manifest.permissions.includes("network.local") ? had?.secrets ?? {} : {}, only: p.manifest.permissions.includes("laser.read") ? had?.only ?? null : null, stamp: ++stamps };
  set({ plugins: find(id) ? state.plugins.map((x) => (x.manifest.id === id ? next : x)) : [...state.plugins, next] });
  settle();
  // a new panel shows itself, once
  for (const x of p.manifest.panels) if (!had?.manifest.panels.some((y) => y.id === x.id)) showPane(paneId(p, x.id));
  await save();
}
let stamps = 0;
const computerId = () => invoke<string>("plugin_computer").then((x) => (typeof x === "string" ? x : ""), () => "");
/** A plugin's file, for its author and whoever tests it: it has to name this computer, signed or not. Everyone else gets
 *  plugins from PiLight's list (the user, 2026-12-27). */
export async function readPluginFile(path: string) {
  if (!state.developer) throw new Error(t("Plugin files can only be loaded in Developer Mode, which is for writing and testing plugins."));
  const b64 = await invoke<string>("read_file_b64", { path }), p = await openFile(b64, true);
  checkPlatform(p);
  if (!state.computer || !p.manifest.computers.includes(state.computer)) throw new Error(t("{name} isn't made for this computer. Its author can add this computer's ID to it: {id}", { name: p.manifest.name, id: state.computer || "—" }));
  return { b64, ...p };
}
export function setDeveloper(developer: boolean) {
  set({ developer });
  void save();
}

export function setPluginOn(id: string, on: boolean) {
  halt(id);
  patch(id, { on, running: false, ended: null });
  settle();
  void save();
}
export async function removePlugin(id: string) {
  const was = find(id);
  if (was?.included) return;
  halt(id);
  for (const field of Object.keys(was?.secrets ?? {})) await invoke("plugin_password", { plugin: id, field, text: "" }).catch(() => {});
  dropPluginPanes(id);
  set({ plugins: state.plugins.filter((p) => p.manifest.id !== id) });
  settle();
  await save();
  await invoke("appdata_remove", { name: fileOf(id) }).catch(() => {});
}
