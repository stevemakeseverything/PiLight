// Compiled code in plugins (src/lib/plugins/wasm.ts): that it's counted, stopped and held to its memory, and that what
// PiLight doesn't know is refused. The modules are put together by hand here.
import { Ended, Engine, LIMITS } from "../src/lib/plugins/engine";
import { KINDS, metered, Native } from "../src/lib/plugins/wasm";

const u = (v: number): number[] => (v < 128 ? [v] : [(v & 127) | 128, ...u(v >>> 7)]);
const text = (s: string) => [...u(s.length), ...Buffer.from(s)];
const sec = (id: number, items: number[][]) => { const b = [...u(items.length), ...items.flat()]; return [id, ...u(b.length), ...b]; };
const HEAD = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0];
const I = 0x7f;
/** what `f` gives back unless it says otherwise: the number 7, at 1024 */
const SEVEN = [0x41, 0x80, 0x08, 0x0b];
interface Odd { memory?: number[]; exported?: boolean; imports?: number[][]; types?: number[][]; locals?: number[]; data?: number[]; name?: string; table?: number[] }
/** pilight_alloc gives 2048 each time; pilight_free does nothing; pilight_fn_f runs `body` */
function mod(body: number[], o: Odd = {}) {
  const k = o.imports?.length ?? 0, code = (b: number[]) => [...u(b.length), ...b];
  return new Uint8Array([...HEAD,
    ...sec(1, [[0x60, 1, I, 1, I], [0x60, 2, I, I, 0], [0x60, 2, I, I, 1, I], [0x60, 3, I, I, I, 0], [0x60, 0, 0], ...(o.types ?? [])]),
    ...(o.imports ? sec(2, o.imports) : []),
    ...sec(3, [[0], [1], [2]]),
    ...(o.table ? sec(4, [o.table]) : []),
    ...(o.memory?.length === 0 ? [] : sec(5, [o.memory ?? [0, 2]])),
    ...sec(7, [...(o.exported === false ? [] : [[...text("memory"), 2, 0]]), [...text("pilight_alloc"), 0, k], [...text("pilight_free"), 0, k + 1], [...text(o.name ?? "pilight_fn_f"), 0, k + 2]]),
    ...sec(10, [code([0, 0x41, 0x80, 0x10, 0x0b]), code([0, 0x0b]), code([...(o.locals ?? [0]), ...body])]),
    ...sec(11, [[0, 0x41, 0x80, 0x08, 0x0b, ...(o.data ?? [16, 5, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x1c, 0x40])]]),
  ]);
}
const LOG = [...text("pilight"), ...text("log"), 0, 3];
const FOREVER = [0x03, 0x40, 0x0c, 0, 0x0b];

export default async function (check: (ok: unknown, what: string) => void, wasm: () => ArrayBuffer) {
  const why = (b: Uint8Array, memory = 1 << 24) => { try { metered(b, memory); return null; } catch (e) { return (e as Error).message; } };
  // ---- what's taken and what isn't
  check(why(mod(SEVEN)) === null && WebAssembly.validate(metered(mod(SEVEN), 1 << 24).code), `an ordinary module is taken (${why(mod(SEVEN))})`);
  for (const [what, b, re] of [
    ["not WebAssembly", new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]), /isn't a WebAssembly/],
    ["cut short", mod(SEVEN).slice(0, -9), /isn't a WebAssembly/],
    ["one that reaches for what PiLight adds: the count", mod([0x41, 0, 0x24, 0, ...SEVEN]), /isn't a WebAssembly/],
    ["…its functions", mod([0x10, 3, ...SEVEN]), /isn't a WebAssembly/],
    ["…its table", mod([0x41, 0, 0x11, 4, 0, ...SEVEN]), /isn't a WebAssembly/],
    ["asking for something else", mod(SEVEN, { imports: [[...text("env"), ...text("open"), 0, 3]] }), /asks for env\.open/],
    ["asking for a memory", mod(SEVEN, { memory: [], imports: undefined, exported: false }), /isn't a WebAssembly|no memory/],
    ["shared memory", mod(SEVEN, { memory: [3, 1, 2] }), /shared|isn't a WebAssembly/],
    ["too much memory", mod(SEVEN, { memory: [0, ...u(300)] }), /wants more than 16 MB/],
    ["memory it keeps to itself", mod(SEVEN, { exported: false }), /doesn't export/],
    ["starting by itself", withStart(), /starts by itself/],
    ["SIMD", mod([0x41, 0, 0xfd, 0x0f, 0x1a, ...SEVEN]), /doesn't take|isn't a WebAssembly/],
    ["garbage-collected types", mod(SEVEN, { types: [[0x5f, 0]] }), /garbage|isn't a WebAssembly/],
    ["a huge table", mod(SEVEN, { table: [0x70, 0, ...u(5_000_000)] }), /too big a table/],
    ["growing a table", mod([0xd0, 0x70, 0x41, 1, 0xfc, 0x0f, 0, 0x1a, ...SEVEN], { table: [0x70, 0, 1] }), /doesn't take/],
    ["no functions for the plugin", mod(SEVEN, { name: "main" }), /no functions/],
    ["a name that can't be used", mod(SEVEN, { name: "pilight_fn___proto__" }), /names that can't/],
    ["a name of PiLight's", mod(SEVEN, { name: "pilight:tick" }), /PiLight's/],
  ] as [string, Uint8Array, RegExp][]) check(re.test(why(b) ?? ""), `refused: ${what} (${why(b)})`);

  // ---- running
  const box = async (b: Uint8Array, source: string, more = {}) => {
    const logs: string[] = [], done: (string | null)[] = [];
    const e = await Engine.create(wasm(), { id: "a.b", name: "T", version: "1.0.0", pilight: "1.0.0" }, { call: () => {}, log: (k, x) => logs.push(`${k} ${x}`), done: (_, x) => done.push(x), step: () => {} }, { ...LIMITS, nativeMemory: 1 << 24, startMs: 400, ...more }, b);
    const t = performance.now();
    let error: Error | null = null;
    try { e.start(source); } catch (x) { error = x as Error; }
    return { e, logs, error, ms: performance.now() - t };
  };
  {
    const b = await box(mod(SEVEN), `console.log(pilight.wasm.f(1, "a", new Float64Array(3), new Uint8Array(5), { a: 1 }, null, true)); console.log(Object.keys(pilight.wasm)); try { pilight.wasm.g = 1 } catch { console.log("fixed") }`);
    check(b.logs.join("|") === 'info 7|info ["f"]|info fixed', `a call gives its answer, and the functions can't be swapped (${b.logs.join("|")}, ${b.error?.message})`);
    const none = await Engine.create(wasm(), { id: "a.b", name: "T", version: "1.0.0", pilight: "1.0.0" }, { call: () => {}, log: (_, x) => b.logs.push(x), done: () => {}, step: () => {} });
    none.start("console.log(String(pilight.wasm))");
    check(b.logs.at(-1) === "null", "a plugin without any has none");
  }
  const spins: [string, Uint8Array][] = [
    ["a loop", mod([...FOREVER, ...SEVEN])],
    ["a loop in a loop", mod([0x03, 0x40, 0x02, 0x40, 0x0b, 0x03, 0x40, 0x41, 0, 0x0d, 0, 0x0b, 0x0c, 0, 0x0b, ...SEVEN])],
    ["filling 16 MB again and again", mod([0x41, ...[0x80, 0x02], 0x40, 0, 0x1a, 0x03, 0x40, 0x41, 0, 0x41, 1, 0x41, ...[0x80, 0x80, 0xc0, 0x03], 0xfc, 0x0b, 0, 0x0c, 0, 0x0b, ...SEVEN], { memory: [0, ...u(200)] })],
    ["taking memory for ever", mod([0x03, 0x40, 0x41, 1, 0x40, 0, 0x1a, 0x0c, 0, 0x0b, ...SEVEN])],
    ["logging for ever", mod([0x03, 0x40, 0x41, 0, 0x41, 0, 0x41, 4, 0x10, 0, 0x0c, 0, 0x0b, ...SEVEN], { imports: [LOG] })],
  ];
  for (const [what, m] of spins) {
    const b = await box(m, "try { pilight.wasm.f(); } catch {} console.log('went on'); while (true) {}");
    check(b.error instanceof Ended && b.ms < 1500 && b.logs.length <= 101, `stopped: ${what} (${b.error?.message}, ${Math.round(b.ms)} ms, ${b.logs.length} lines)`);
  }
  {
    // calls itself for ever
    const deep = await box(mod([0x41, 0, 0x41, 0, 0x10, 2, 0x0b]), "for (let i = 0; i < 2; i++) try { pilight.wasm.f(); } catch (e) { console.log(e.message); }", { startMs: 3000 });
    check(!deep.error && deep.logs.length === 2 && deep.logs[0].startsWith("info f: "), `running too deep is an error it can go on from (${deep.logs[0]})`);
    const trap = await box(mod([0x00, 0x0b]), "try { pilight.wasm.f(); } catch (e) { console.log(e.message); }");
    check(/stopped part-way/.test(trap.logs[0] ?? ""), `so is stopping itself (${trap.logs[0]})`);
  }
  for (const [what, data] of [["an unknown kind", [16, 9, 0, 0, 0, 8]], ["a length that's far out", [16, 0, 0, 0, 0, 255, 255, 255, 1]], ["a huge length", [16, 0, 0, 0, 0, 255, 255, 255, 255]], ["a number cut short", [16, 5, 0, 0, 0, 3]]] as [string, number[]][]) {
    const b = await box(mod(SEVEN, { data: [...data, ...Array(17 - data.length).fill(0)] }), "try { console.log('got', pilight.wasm.f()); } catch (e) { console.log(e.message); }");
    check(b.logs[0]?.startsWith("info f: ") || /too much data/.test(b.logs[0] ?? ""), `what it gives back is checked: ${what} (${b.logs[0]})`);
  }
  {
    const m = await Native.create(mod(SEVEN), 1 << 24, () => {}, () => {});
    let e = "";
    try { m.call("f", [{ kind: KINDS.bytes, data: new Uint8Array(1 << 20) }]); } catch (x) { e = (x as Error).message; }
    check(e.startsWith("f: "), `data that doesn't fit where it says is refused (${e})`);
    try { e = ""; m.call("pilight_alloc", []); } catch (x) { e = (x as Error).message; }
    check(/no function/.test(e), "only its functions for the plugin can be called");
    try { e = ""; m.call("f", [{ kind: KINDS.bytes, data: new Uint8Array(33 << 20) }]); } catch (x) { e = (x as Error).message; }
    check(/too much data/.test(e), "and not with too much");
  }
  {
    // what it gives back counts as the plugin's memory, so it can't be piled up
    const big = [16, 0, 0, 0, 0, 0, 0, 0x80, 0]; // 8 MB of bytes
    const b = await box(mod(SEVEN, { memory: [0, ...u(200)], data: [...big, ...Array(8).fill(0)] }), "const all = []; for (let i = 0; i < 100; i++) all.push(pilight.wasm.f());", { startMs: 5000 });
    check(b.error, `results can't be piled up past its memory (${b.error?.message})`);
  }
}

/** One with a start function (type 4: nothing in or out) */
function withStart() {
  return new Uint8Array([...HEAD, ...sec(1, [[0x60, 0, 0]]), ...sec(3, [[0]]), ...sec(5, [[0, 1]]), ...sec(7, [[...text("memory"), 2, 0], [...text("pilight_fn_f"), 0, 0]]), 8, 1, 0, ...sec(10, [[2, 0, 0x0b]])]);
}
