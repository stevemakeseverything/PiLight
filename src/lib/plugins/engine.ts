// The sandbox a feature plugin runs in: a JavaScript engine of its own (QuickJS, compiled to WebAssembly), so its code
// has no page, files, network or timers, and nothing of PiLight's to reach. The only way out is `call`: a function's
// name and its arguments as text (JSON), which PiLight checks (gate.ts) before doing anything. Each plugin has its own
// engine in its own background thread (worker.ts).
import { newQuickJSWASMModuleFromVariant, newVariant, type QuickJSContext, type QuickJSHandle, type QuickJSRuntime } from "quickjs-emscripten-core";
import quickjs from "@jitl/quickjs-wasmfile-release-sync";
import { API, BOOT } from "./boot";
import { KINDS, Native, type Value } from "./wasm";

export interface Limits {
  /** memory the plugin may use, bytes */
  memory: number;
  /** and its compiled code besides, if it has any */
  nativeMemory: number;
  stack: number;
  /** longest it may work without a pause, ms: at its start, for a command, for an event or an answer */
  startMs: number;
  commandMs: number;
  eventMs: number;
  /** longest request or log line, characters */
  callChars: number;
  logChars: number;
}
export const LIMITS: Limits = {
  memory: 64 << 20, nativeMemory: 128 << 20, stack: 256 << 10, startMs: 3000, commandMs: 10000, eventMs: 2000, callChars: 8 << 20, logChars: 2000,
};

/** What the plugin does reaches PiLight through these, and nothing else. */
export interface Hooks {
  /** it asks for something, with a picture's pixels if it's about one; `answer(id, …)` replies */
  call(id: number, method: string, args: string, pixels: Uint8Array | null): void;
  log(kind: "info" | "error", text: string): void;
  /** a command it was given is finished (or failed: `error`) */
  done(run: number, error: string | null): void;
  /** its part at a set moment is finished: what it gave back as JSON, or a picture's pixels */
  step(run: number, json: string, error: string | null, pixels: Uint8Array | null): void;
}

/** What it's told about itself and PiLight */
export interface Info { id: string; name: string; version: string; pilight: string }

/** the biggest picture it can give back, bytes, and how many it can have on their way at a time */
const MOST_ON_WAY = 4;
const MOST_PIXELS = 16 << 20;

/** the memory the engine is made to start with, in 64 KB pages */
const START_PAGES = 256;

const LATE = "It took too long and was stopped.";

/** The plugin did something it can't go on from (took too long, used up its memory): it has to be ended. */
export class Ended extends Error {}

const WAYS = ["opened", "command", "event", "preview", "draw", "press", "drag", "drop", "step", "shape", "answer"] as const;
type Way = (typeof WAYS)[number];

export class Engine {
  private deadline = 0;
  /** it was stopped part-way: inside a promise that shows as nothing worse than a rejection */
  private late = false;
  private constructor(private rt: QuickJSRuntime, private ctx: QuickJSContext, private limits: Limits) {}
  private native: Native | null = null;
  /** what a signed plugin asks before it goes on (`opened` answers) */
  asks: string | null = null;
  private entry!: Record<Way, QuickJSHandle>;

  static async create(wasm: ArrayBuffer, info: Info, hooks: Hooks, limits: Limits = LIMITS, native: Uint8Array | null = null): Promise<Engine> {
    // the engine doesn't count a large block by its size, so its whole memory is held too: twice the plugin's, for what
    // PiLight hands over and the engine itself
    const wasmMemory = new WebAssembly.Memory({ initial: START_PAGES, maximum: Math.max(START_PAGES, (2 * limits.memory) >> 16) });
    const mod = await newQuickJSWASMModuleFromVariant(newVariant(quickjs, { wasmBinary: wasm, wasmMemory }));
    const rt = mod.newRuntime();
    rt.setMemoryLimit(limits.memory);
    rt.setMaxStackSize(limits.stack);
    const ctx = rt.newContext();
    const e = new Engine(rt, ctx, limits);
    rt.setInterruptHandler(() => performance.now() > e.deadline && (e.late = true));
    if (native) {
      e.native = await Native.create(native, limits.nativeMemory, () => { if (performance.now() > e.deadline) { e.late = true; throw new Error(LATE); } },
        (kind, text) => hooks.log(kind, text.slice(0, limits.logChars)));
    }
    e.boot(info, hooks);
    return e;
  }

  /** Put `pilight` and `console` in place, and keep the ways in. */
  private boot(info: Info, hooks: Hooks) {
    const { ctx, limits } = this;
    this.deadline = performance.now() + limits.startMs;
    // stopped part-way, a promise says only "interrupted"
    const wrong = (error: QuickJSHandle) => (this.late ? LATE : ctx.typeof(error) === "string" ? ctx.getString(error).slice(0, limits.logChars) : null);
    const host = [
      ctx.newFunction("call", (id, method, args, bytes) => {
        const text = ctx.getString(args);
        if (text.length > limits.callChars) throw new Error("That's too much data in one request.");
        const pixels = this.pixels(bytes), n = ctx.getNumber(id);
        if (pixels) {
          if (this.onWay.size >= MOST_ON_WAY) throw new Error("Too many pictures at once: wait for some to finish (await).");
          this.onWay.add(n);
        }
        hooks.call(n, ctx.getString(method), text, pixels);
      }),
      ctx.newFunction("log", (kind, text) => { hooks.log(ctx.getString(kind) === "error" ? "error" : "info", ctx.getString(text).slice(0, limits.logChars)); }),
      ctx.newFunction("done", (run, error) => { hooks.done(ctx.getNumber(run), wrong(error)); }),
      ctx.newFunction("step", (run, json, error, pixels) => {
        const text = ctx.getString(json);
        if (text.length > limits.logChars) throw new Error("That's too much data.");
        hooks.step(ctx.getNumber(run), text, wrong(error), this.pixels(pixels));
      }),
      // its compiled code: (name, kind, value, kind, value, …)
      ctx.newFunction("native", (name, ...given) => {
        const args: Value[] = [];
        for (let i = 0; i + 1 < given.length; i += 2) {
          const kind = ctx.getNumber(given[i]), v = given[i + 1];
          if (kind === KINDS.number) args.push({ kind, data: ctx.getNumber(v) });
          else if (kind === KINDS.text || kind === KINDS.json) args.push({ kind, data: ctx.getString(v) });
          else { const l = ctx.getArrayBuffer(v); try { args.push({ kind, data: l.value.slice() }); } finally { l.dispose(); } }
        }
        const { kind, data } = this.native!.call(ctx.getString(name), args), o = ctx.newObject();
        const [k, d] = [ctx.newNumber(kind), typeof data === "number" ? ctx.newNumber(data) : typeof data === "string" ? ctx.newString(data) : ctx.newArrayBuffer(data.buffer as ArrayBuffer)];
        ctx.setProp(o, "kind", k); ctx.setProp(o, "data", d);
        k.dispose(); d.dispose();
        return o;
      }),
      ctx.newFunction("ask", (q) => { this.asks = ctx.getString(q).slice(0, 100); }),
      ctx.newString(JSON.stringify({ ...info, api: API, native: this.native?.names ?? null })),
    ];
    const boot = ctx.unwrapResult(ctx.evalCode(BOOT, "pilight.js", { type: "global", strict: true }));
    const ways = ctx.unwrapResult(ctx.callFunction(boot, ctx.undefined, ...host));
    this.entry = Object.fromEntries(WAYS.map((w) => [w, ctx.getProp(ways, w)])) as Record<Way, QuickJSHandle>;
    [boot, ways, ...host].forEach((h) => h.dispose());
  }

  /** requests with a picture that aren't answered yet */
  private onWay = new Set<number>();
  /** The pixels it gave with something, copied out of its memory */
  private pixels(v: QuickJSHandle | undefined): Uint8Array | null {
    if (!v || this.ctx.typeof(v) !== "object") return null;
    const l = this.ctx.getArrayBuffer(v);
    try { if (l.value.length > MOST_PIXELS) throw new Error("The picture is too big."); return l.value.slice(); } finally { l.dispose(); }
  }

  /** Run the plugin's file, once. */
  start(source: string) {
    this.work(this.limits.startMs, () => this.ctx.evalCode(source, "plugin.js", { type: "global", strict: true }));
  }
  /** The answer to what it asked: it starts for real, or refuses to. */
  opened(answer: string) {
    this.enter("opened", this.limits.startMs, [this.ctx.newString(answer)]);
  }
  /** Run one of its commands; `Hooks.done` says when it's finished. `made`: what it's to edit (JSON), if anything. */
  command(run: number, name: string, made?: string) {
    this.enter("command", this.limits.commandMs, [this.ctx.newNumber(run), this.ctx.newString(name), made === undefined ? this.ctx.undefined : this.ctx.newString(made)]);
  }
  event(name: string, json: string) {
    this.enter("event", this.limits.eventMs, [this.ctx.newString(name), this.ctx.newString(json)]);
  }
  /** The values in the window it opened with request `id`: it answers with a picture (`ui.preview`). */
  preview(id: number, json: string) {
    this.enter("preview", this.limits.eventMs, [this.ctx.newNumber(id), this.ctx.newString(json)]);
  }
  /** What's under a panel's fields, for these values: it answers with `panel.view`. */
  draw(panel: string, json: string) {
    this.enter("draw", this.limits.eventMs, [this.ctx.newString(panel), this.ctx.newString(json)]);
  }
  /** A panel's button (`json`: the button and the panel's values); `Hooks.done` says when it's finished. */
  press(run: number, panel: string, json: string) {
    this.enter("press", this.limits.commandMs, [this.ctx.newNumber(run), this.ctx.newString(panel), this.ctx.newString(json)]);
  }
  /** One of its tools is being dragged with (`json`: from where to where): it answers with `tool.view`. */
  drag(tool: string, json: string) {
    this.enter("drag", this.limits.eventMs, [this.ctx.newString(tool), this.ctx.newString(json)]);
  }
  /** The mouse was let go; `Hooks.done` says when it's finished. */
  drop(run: number, tool: string, json: string) {
    this.enter("drop", this.limits.commandMs, [this.ctx.newNumber(run), this.ctx.newString(tool), this.ctx.newString(json)]);
  }
  /** Its part at a set moment, with a picture's pixels if it's about one; `Hooks.step` has what it gave back. */
  step(run: number, when: string, json: string, pixels: ArrayBuffer | null) {
    this.enter("step", this.limits.commandMs, [this.ctx.newNumber(run), this.ctx.newString(when), this.ctx.newString(json), pixels ? this.ctx.newArrayBuffer(pixels) : this.ctx.undefined]);
  }
  /** A layer's shapes for the job: it answers with `layer.shapes`. */
  shape(id: number, json: string) {
    this.enter("shape", this.limits.commandMs, [this.ctx.newNumber(id), this.ctx.newString(json)]);
  }
  /** PiLight's reply to a request: the result as JSON, or what went wrong. `long`: a command is still running. */
  answer(id: number, ok: boolean, text: string, long: boolean, pixels: ArrayBuffer | null = null) {
    this.onWay.delete(id);
    this.enter("answer", long ? this.limits.commandMs : this.limits.eventMs, [this.ctx.newNumber(id), ok ? this.ctx.true : this.ctx.false, this.ctx.newString(text), pixels ? this.ctx.newArrayBuffer(pixels) : this.ctx.undefined]);
  }

  private enter(way: Way, ms: number, args: QuickJSHandle[]) {
    try {
      this.work(ms, () => this.ctx.callFunction(this.entry[way], this.ctx.undefined, ...args));
    } finally {
      args.forEach((a) => a.dispose());
    }
  }

  /** Run `f` and everything it leaves waiting (promises), within `ms` in all. */
  private work(ms: number, f: () => ReturnType<QuickJSContext["evalCode"]>) {
    this.deadline = performance.now() + ms;
    const r = f();
    if (this.late) throw new Ended(LATE);
    if (r.error) this.fail(r.error);
    r.value.dispose();
    // promises that keep making more would go on for ever: checked between batches, and inside each by the interrupt
    while (this.rt.hasPendingJob()) {
      const jobs = this.rt.executePendingJobs(200);
      if (this.late || performance.now() > this.deadline) throw new Ended(LATE);
      if (jobs.error) this.fail(jobs.error);
      jobs.dispose();
    }
  }

  private fail(error: QuickJSHandle): never {
    const e = this.ctx.dump(error) as unknown;
    error.dispose();
    const { name, message, stack } = (e && typeof e === "object" ? e : { message: String(e) }) as { name?: string; message?: string; stack?: string };
    if (name === "InternalError" && /out of memory/.test(message ?? "")) throw new Ended("It used too much memory and was stopped.");
    const line = /plugin\.js:(\d+)/.exec(stack ?? "")?.[1];
    throw new Error(`${name && name !== "Error" ? `${name}: ` : ""}${message ?? "Something went wrong."}${line ? ` (line ${line})` : ""}`);
  }
}
