// The background thread one plugin's sandbox (engine.ts) runs in, so a busy plugin never holds PiLight up. PiLight
// (host.ts) ends the whole thread if the plugin stops answering.
import { Ended, Engine, type Info, type Limits } from "./engine";

export type ToWorker =
  | { do: "start"; wasm: ArrayBuffer; source: string; native: Uint8Array | null; info: Info; limits: Limits }
  /** the answer to what a signed plugin asked */
  | { do: "opened"; answer: string }
  | { do: "command"; run: number; name: string; made?: string }
  | { do: "event"; name: string; json: string }
  | { do: "preview"; id: number; json: string }
  | { do: "draw"; panel: string; json: string }
  | { do: "press"; run: number; panel: string; json: string }
  | { do: "drag"; tool: string; json: string }
  | { do: "drop"; run: number; tool: string; json: string }
  | { do: "step"; run: number; when: string; json: string; pixels: ArrayBuffer | null }
  | { do: "shape"; id: number; json: string }
  | { do: "answer"; id: number; ok: boolean; text: string; long: boolean; pixels?: ArrayBuffer };
export type FromWorker =
  | { is: "ready" }
  /** a signed plugin wants to know whether this is PiLight */
  | { is: "asks"; question: string }
  | { is: "call"; id: number; method: string; args: string; pixels: Uint8Array | null }
  | { is: "log"; kind: "info" | "error"; text: string }
  | { is: "done"; run: number; error: string | null }
  | { is: "step"; run: number; json: string; error: string | null; pixels: Uint8Array | null }
  /** one more of PiLight's messages has been dealt with */
  | { is: "idle" }
  /** it can't go on */
  | { is: "ended"; why: string };

// A second wall: this thread doesn't need the network or more threads, so it doesn't keep them, in case something ever
// got out of the engine.
const scope = self as unknown as Record<string, unknown>;
const post = self.postMessage.bind(self) as (m: FromWorker) => void;
for (const k of ["fetch", "XMLHttpRequest", "WebSocket", "WebSocketStream", "WebTransport", "EventSource", "importScripts", "Worker", "SharedWorker", "BroadcastChannel", "indexedDB", "caches", "Notification"]) {
  for (let o = scope; o; o = Object.getPrototypeOf(o)) if (Object.prototype.hasOwnProperty.call(o, k)) { try { delete o[k]; } catch { /* kept: shadowed below */ } }
  try { Object.defineProperty(scope, k, { value: undefined, writable: false, configurable: false }); } catch { /* not there */ }
}

let engine: Engine | null = null;
let queue = Promise.resolve();
let answered: ((answer: string) => void) | null = null;
self.onmessage = (e: MessageEvent<ToWorker>) => {
  // it's what the start is waiting for, so it doesn't queue behind it
  if (e.data.do === "opened") return void answered?.(e.data.answer);
  queue = queue.then(() => handle(e.data));
};

async function handle(m: ToWorker) {
  try {
    if (m.do === "start") {
      engine = await Engine.create(m.wasm, m.info, {
        call: (id, method, args, pixels) => post({ is: "call", id, method, args, pixels }),
        log: (kind, text) => post({ is: "log", kind, text }),
        done: (run, error) => post({ is: "done", run, error }),
        step: (run, json, error, pixels) => post({ is: "step", run, json, error, pixels }),
      }, m.limits, m.native);
      engine.start(m.source);
      if (engine.asks !== null) {
        const answer = new Promise<string>((r) => { answered = r; });
        post({ is: "asks", question: engine.asks });
        engine.opened(await answer);
      }
      post({ is: "ready" });
    } else if (m.do === "opened") return;
    else if (m.do === "command") engine?.command(m.run, m.name, m.made);
    else if (m.do === "event") engine?.event(m.name, m.json);
    else if (m.do === "preview") engine?.preview(m.id, m.json);
    else if (m.do === "draw") engine?.draw(m.panel, m.json);
    else if (m.do === "press") engine?.press(m.run, m.panel, m.json);
    else if (m.do === "drag") engine?.drag(m.tool, m.json);
    else if (m.do === "drop") engine?.drop(m.run, m.tool, m.json);
    else if (m.do === "step") engine?.step(m.run, m.when, m.json, m.pixels);
    else if (m.do === "shape") engine?.shape(m.id, m.json);
    else engine?.answer(m.id, m.ok, m.text, m.long, m.pixels);
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    // a mistake in the plugin's own file means it never started; anything the engine can't go on from ends it too
    if (err instanceof Ended || m.do === "start" || !(err instanceof Error)) return post({ is: "ended", why });
    post({ is: "log", kind: "error", text: why });
  }
  post({ is: "idle" });
}
