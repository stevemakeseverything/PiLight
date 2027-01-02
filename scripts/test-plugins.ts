// Checks feature plugins (src/lib/plugins): that a hostile one can't get out of its sandbox or hold it up, what a
// package may hold, and what the gate lets through. Run with `npm run test-plugins`.
import { readFileSync } from "node:fs";
import { Ended, Engine, LIMITS } from "../src/lib/plugins/engine";
import { readDevices, readPictureRequest, readRequest, readSecrets } from "../src/lib/plugins/network";
import { readFields, readPreview, redrawAfter, valuesOf } from "../src/lib/plugins/form";
import { isMisfit } from "../src/lib/plugins/check";
import { blockOf, categoriesOf, readList, updateFor } from "../src/lib/plugins/online";

let failed = 0, checks = 0;
const check = (ok: unknown, what: string) => { checks++; if (!ok) { failed++; console.error(`✗ ${what}`); } };
const wasm = () => { const b = readFileSync("node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm"); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer; };
const quick = { ...LIMITS, memory: 16 << 20, startMs: 300, commandMs: 300, eventMs: 300 };

async function box(source: string, limits = quick, more = {}) {
  const calls: { id: number; method: string; args: any; pixels?: Uint8Array | null }[] = [], logs: string[] = [], done: [number, string | null][] = [], steps: { run: number; json: string; error: string | null; pixels: Uint8Array | null }[] = [];
  const e = await Engine.create(wasm(), { id: "a.b", name: "Test", version: "1.0.0", pilight: "1.0.0", app: "com.example.app", ...more }, {
    call: (id, method, args, pixels) => calls.push({ id, method, args: JSON.parse(args), pixels }), log: (_k, x) => logs.push(x), done: (r, x) => done.push([r, x]), step: (run, json, error, pixels) => steps.push({ run, json, error, pixels }),
  }, limits);
  let error: unknown = null;
  try { e.start(source); } catch (x) { error = x; }
  return { e, calls, logs, done, steps, error: error as Error | null };
}
const fails = (f: () => void) => { try { f(); return null; } catch (e) { return e as Error; } };

(async () => {
  // ---- what a picture shows
  {
    const b = await box(`pilight.commands.on("who", async () => { const a = await pilight.design.subject("i", { size: 2 }), b = await pilight.design.subject("i"); console.log(a.width, a.opacity instanceof Uint8ClampedArray, [...a.opacity].join(), "pixels" in a, b); });`, quick), last = () => b.calls[b.calls.length - 1];
    b.e.command(1, "who");
    b.e.answer(last().id, true, '{"width":2}', true, new Uint8Array([0, 255]).buffer);
    b.e.answer(last().id, true, "null", true);
    check(last().method === "design.subject" && b.logs.join() === "2 true 0,255 false null", `the subject arrives as an opacity, or null (${b.logs.join(" | ")})`);
    const d = await box(`pilight.commands.on("who", async () => { const a = await pilight.ui.depth({ key: "k" }), b = await pilight.ui.depth({ key: "k" }); console.log(a.width, a.near instanceof Uint16Array, [...a.near].join(), "pixels" in a, b); });`, quick);
    const asked = () => d.calls[d.calls.length - 1];
    d.e.command(1, "who");
    d.e.answer(asked().id, true, '{"width":2,"height":1}', true, new Uint8Array([0, 0, 255, 255]).buffer);
    d.e.answer(asked().id, true, "null", true);
    check(asked().method === "ui.depth" && d.logs.join() === "2 true 0,65535 false null", `a photo's depth arrives as numbers of two bytes, or null (${d.logs.join(" | ")})`);
  }
  // ---- pictures
  {
    const b = await box(`pilight.commands.on("go", async () => { const p = await pilight.design.picture("i", { size: 2 }); console.log(p.width, p.pixels instanceof Uint8ClampedArray, [...p.pixels].join());
      await pilight.design.setPicture("i", { width: 2, height: 1, opacity: p.pixels.subarray(1, 3) }); await pilight.design.setPicture("i", { width: 1, height: 1, pixels: p.pixels }); });
      pilight.commands.on("dots", () => pilight.design.setCrystal({ shape: "block", dots: new Uint16Array([1, 256, 65535, 9]).subarray(0, 3) }));
      pilight.commands.on("bad", () => pilight.design.setPicture("i", { width: 1, height: 1, opacity: [1] }));
      pilight.commands.on("many", () => { for (let i = 0; i < 9; i++) pilight.design.setPicture("i", { width: 1, height: 1, opacity: new Uint8Array(1) }).catch((e) => console.log(e.message)); });
      pilight.commands.on("big", () => pilight.design.setPicture("i", { width: 1, height: 1, opacity: new Uint8Array(17 << 20) }));
      pilight.commands.on("win", () => pilight.ui.form({ title: "x", fields: [] }, () => ({ note: "n", image: { width: 1, height: 1, pixels: new Uint8Array([1, 2, 3, 4]) } })));`, { ...quick, memory: 48 << 20 });
    b.e.command(1, "go");
    b.e.answer(b.calls[0].id, true, '{"width":2}', true, new Uint8Array([9, 8, 7, 6]).buffer);
    check(b.logs[0] === "2 true 9,8,7,6", `a picture's pixels arrive (${b.logs[0]})`);
    check(b.calls[1]?.method === "design.setPicture" && b.calls[1].args[1].cut === true && !("opacity" in b.calls[1].args[1]) && [...(b.calls[1].pixels ?? [])].join() === "8,7", "an opacity goes out as bytes, only its own part");
    b.e.answer(b.calls[1].id, true, "{}", true);
    check(b.calls[2]?.args[1].cut === false && b.calls[2].pixels?.length === 4, "so do new pixels");
    b.e.answer(b.calls[2].id, true, "{}", true);
    b.e.command(2, "bad"); b.e.command(3, "big");
    check(/Uint8Array/.test(b.done[1]?.[1] ?? "") && /too big/.test(b.done[2]?.[1] ?? "") && b.calls.length === 3, `anything else, or too much, is refused (${b.done.slice(1)})`);
    b.e.command(6, "dots");
    check(b.calls[3]?.method === "design.setCrystal" && !("dots" in b.calls[3].args[0]) && [...(b.calls[3].pixels ?? [])].join() === "1,0,0,1,255,255", "a crystal's dots go out as bytes, only its own part");
    b.calls.pop();
    b.e.command(5, "win");
    b.e.preview(b.calls[3].id, "{}");
    check(b.calls[4]?.args[1].image.width === 1 && !b.calls[4].args[1].image.pixels && b.calls[4].pixels?.[3] === 4, "a window's picture goes out as bytes");
    b.e.command(4, "many");
    check(b.calls.filter((c) => c.method === "design.setPicture").length < 9 && b.logs.some((l) => /Too many pictures/.test(l)), "only a few at a time");
  }
  // ---- its own texts
  {
    const texts = { "{count} holes": "{count} Löcher, {other}", Hi: "Hallo" }, js = 'const { t } = pilight; console.log(pilight.language, t("Hi"), t("{count} holes", { count: 3 }), t("toString"), t("{a}", { a: "$&" }))';
    check((await box(js, quick, { language: "de", texts })).logs[0] === "de Hallo 3 Löcher, {other} toString $&", "its texts are in the user's language");
    check((await box(js)).logs[0] === "en Hi 3 holes toString $&", "and in English without one");
  }
  // ---- ordinary use
  {
    const b = await box(`pilight.commands.on("go", async () => { const l = await pilight.design.list({ selected: true }); console.log("n", l.length); });`);
    check(!b.error, "a plain plugin starts");
    const who = await box(`console.log(pilight.app.id, pilight.version); try { pilight.app.id = "x"; } catch {} console.log(pilight.app.id);`);
    check(who.logs[0] === "com.example.app 1.0.0" && who.logs[1] === "com.example.app", `it's told which app runs it, and can't change that (${who.logs})`);
    b.e.command(7, "go");
    check(b.calls.length === 1 && b.calls[0].method === "design.list" && b.calls[0].args[0].selected === true, "a call arrives with its arguments");
    b.e.answer(b.calls[0].id, true, "[1,2,3]", true);
    check(b.logs[0] === "n 3" && b.done[0]?.[0] === 7 && b.done[0][1] === null, "its answer goes back, and the command ends");
    b.e.command(8, "nothing");
    check(/nothing set up/.test(b.done[1]?.[1] ?? ""), "a command it doesn't have says so");
  }
  {
    const b = await box(`pilight.events.on("job.finished", (e) => console.log(e.seconds)); pilight.commands.on("x", async () => { await pilight.design.remove(["i1"]); });`);
    check(b.calls[0]?.method === "events.on" && b.calls[0].args[0] === "job.finished", "listening tells PiLight");
    b.e.event("job.finished", '{"seconds":12}');
    check(b.logs[0] === "12", "an event arrives");
    b.e.command(1, "x");
    b.e.answer(b.calls[1].id, false, "No.", true);
    check(b.done[0]?.[1] === "No.", "a refusal reaches the plugin as an error");
  }
  // ---- a signed one asks whether this is PiLight first
  {
    const b = await box(`pilight.sealed("a question", (a) => { if (a !== "right") throw new Error("Only in PiLight."); pilight.commands.on("go", () => console.log("went")); try { pilight.sealed("again", () => {}); } catch (e) { console.log(e.message); } });`);
    check(!b.error && b.e.asks === "a question", "a question is asked at the start");
    b.e.command(1, "go");
    check(/nothing set up/.test(b.done[0]?.[1] ?? ""), "nothing runs before the answer");
    b.e.opened("right"); b.e.command(2, "go");
    check(b.logs[0] === "Asked already." && b.logs[1] === "went" && b.done[1]?.[1] === null, "with the answer it runs, and can't ask again");
    const w = await box(`pilight.sealed("q", (a) => { if (a !== "right") throw new Error("Only in PiLight."); });`);
    check(fails(() => w.e.opened(""))?.message.includes("Only in PiLight."), "a wrong answer ends it");
    const n = await box(`console.log("plain")`);
    check(n.e.asks === null, "a plain one asks nothing");
  }
  // ---- PiLight's list
  {
    const l = readList({ number: 7, plugins: [{ id: "a.b", version: "1.2.0", name: "N".repeat(99), permissions: ["design.read", "all", "toString"], icon: "<svg viewBox='0 0 1 1'><script/></svg>" }, { id: 5 }, null], blocked: [{ id: "a.b", upTo: "1.1.0", why: "Bad." }, { id: "c.d", why: "Worse." }, 3] });
    check(l.plugins.length === 1 && l.plugins[0].name.length === 40 && l.plugins[0].icon === null && l.plugins[0].permissions.join() === "design.read", "the list keeps only what it knows");
    const off = (id: string, v: string) => blockOf(l.blocked, id, v)?.why ?? null;
    check(off("a.b", "1.0.9") === "Bad." && off("a.b", "1.1.0") === "Bad." && off("a.b", "1.10.0") === null && off("c.d", "9.0.0") === "Worse." && off("x.y", "1.0.0") === null, "turned off up to a version, or for good");
    check(updateFor(l, "a.b", "1.1.9")?.version === "1.2.0" && !updateFor(l, "a.b", "1.2.0") && !updateFor(l, "a.b", "1.10.0") && !updateFor(null, "a.b", "1.0.0"), "an update is a newer one");
    const kinds = (...c: unknown[]) => readList({ plugins: c.map((category, i) => ({ id: `a.b${i}`, version: "1.0.0", category })) }).plugins;
    check(kinds("projects", "games", undefined, "toString").map((p) => p.category).join() === "projects,,,", "only categories it knows");
    check(categoriesOf(kinds("drawing", "images", "drawing")).map((c) => `${c.id} ${c.count}`).join() === "images 1,drawing 2", "categories in their own order, without empty ones");
    check(categoriesOf(kinds("drawing", undefined)).length === 0 && categoriesOf(kinds()).length === 0, "nothing to choose between: none shown");
    check(readList(null).plugins.length === 0 && readList("x").blocked.length === 0, "a broken list is an empty one");
  }
  // ---- its window
  {
    const b = await box(`pilight.commands.on("w", async () => { const v = await pilight.ui.form({ title: "T", fields: [] }, (v) => ({ note: "n" + v.a })); console.log("got", v); });
      pilight.commands.on("bad", () => pilight.ui.form({}, () => { throw new Error("No good"); })); pilight.commands.on("spin", () => pilight.ui.form({}, () => { while (true) {} })); pilight.commands.on("not", () => pilight.ui.form({}, 5));`);
    b.e.command(1, "w");
    const f = b.calls[0];
    check(f?.method === "ui.form" && f.args[0].title === "T" && f.args[1] === true, "a window is asked for, with a picture");
    b.e.preview(f.id, '{"a":3}');
    check(b.calls[1]?.method === "ui.preview" && b.calls[1].args[0] === f.id && b.calls[1].args[1].note === "n3", "its values bring a picture");
    b.e.answer(f.id, true, '{"a":4}', true);
    check(b.logs[0] === 'got {"a":4}' && b.done[0]?.[1] === null, "and the values come back");
    b.e.preview(f.id, '{"a":5}');
    check(b.calls.length === 2, "a closed window isn't asked again");
    b.e.command(2, "bad");
    b.e.preview(b.calls[2].id, "{}");
    check(b.calls[3]?.args[1].problem === "No good", "a picture that fails says why");
    b.e.command(3, "not");
    check(/Give a function/.test(b.done[1]?.[1] ?? ""), "a picture that isn't a function is refused");
    b.e.command(4, "spin");
    check(fails(() => b.e.preview(b.calls[4].id, "{}")) instanceof Ended, "a picture that never ends is stopped");
  }
  // ---- its panels and layers
  {
    const b = await box(`pilight.panels.on("p", { draw: (v) => ({ note: "n" + v.a }), press: (b, v) => { console.log(b, v.a); if (v.a > 5) throw new Error("Too many"); } });
      pilight.panels.on("s", { draw() { while (true) {} } }); pilight.layers.on(async ({ values, type, shapes }) => { if (values.x) throw new Error("No"); return shapes.map((s) => ({ ...s, name: type })); });`);
    b.e.draw("p", '{"a":3}');
    check(b.calls[0]?.method === "panel.view" && b.calls[0].args[0] === "p" && b.calls[0].args[1].note === "n3", "a panel says what's in it");
    b.e.draw("other", "{}");
    check(b.calls[1]?.args[1] === null, "one it doesn't have is empty");
    b.e.press(4, "p", '["go",{"a":3}]'); b.e.press(5, "p", '["go",{"a":9}]'); b.e.press(6, "s", '["go",{}]');
    check(b.logs[0] === "go 3" && b.done[0]?.[1] === null && b.done[1]?.[1] === "Too many" && /nothing set up/.test(b.done[2]?.[1] ?? ""), "its buttons run, and say what went wrong");
    b.e.shape(8, '{"values":{},"type":"cut","shapes":[{"id":"a","d":"M0 0L1 1"}]}'); b.e.shape(9, '{"values":{"x":1},"shapes":[]}');
    check(b.calls[2]?.method === "layer.shapes" && b.calls[2].args[0] === 8 && b.calls[2].args[1][0].name === "cut" && b.calls[3].args[2] === "No", "a layer's shapes come back, or why not");
    check(fails(() => b.e.draw("s", "{}")) instanceof Ended, "a panel that never ends is stopped");
    const c = await box("");
    c.e.shape(1, "{}");
    check(/nothing set up/.test(c.calls[0]?.args[2] ?? ""), "a plugin without layers says so");
  }
  // ---- its boxes
  {
    const b = await box(`pilight.boxes.on("a", ({ values, thickness }) => ({ parts: [{ name: "P", d: "M0 0H" + values.w + "V" + thickness + "H0Z" }] })); pilight.boxes.on("bad", async () => { throw new Error("Oh"); }); pilight.boxes.on("s", () => { while (true) {} });`);
    b.e.box(1, "a", '{"values":{"w":50},"thickness":3}'); b.e.box(2, "bad", "{}"); b.e.box(3, "other", "{}");
    const got = (id: number) => b.calls.find((c) => c.method === "box.parts" && c.args[0] === id)?.args;
    check(got(1)?.[1].parts[0].d === "M0 0H50V3H0Z", "a box's parts come back");
    check(got(2)?.[2] === "Oh" && /nothing set up/.test(got(3)?.[2] ?? ""), "or why there are none");
    check(fails(() => b.e.box(4, "s", "{}")) instanceof Ended, "a box that never ends is stopped");
  }
  // ---- its tools and steps
  {
    const b = await box(`pilight.tools.on("t", { draw: (a) => ({ note: "to " + a.to.x }), done: (a) => pilight.design.add({ x: a.to.x }) }); pilight.tools.on("only", { done() {} }); pilight.tools.on("x", { draw() { throw new Error("Oh"); }, done() { throw new Error("No"); } });
      pilight.steps.on("photo.before", () => false); pilight.steps.on("focus.measure", async (i) => i.height + 1); pilight.steps.on("focus.before", () => { throw new Error("Not now"); }); pilight.steps.on("focus.after", () => { while (true) {} });
      pilight.steps.on("photo.after", ({ pixels, width }) => { for (let i = 0; i < pixels.length; i++) pixels[i] = pixels[i] + 1; return pixels.subarray(0, width * 4); });`);
    check(!b.error, "a plugin with tools and steps starts");
    b.e.drag("t", '{"to":{"x":5}}'); b.e.drag("only", "{}"); b.e.drag("x", "{}"); b.e.drag("none", "{}");
    const views = b.calls.map((c) => c.args);
    check(b.calls.every((c) => c.method === "tool.view") && views[0][1].note === "to 5" && views[1][1] === null && views[2][1].problem === "Oh" && views[3][1] === null, "a drag brings a picture, or none");
    b.e.drop(1, "t", '{"to":{"x":6}}');
    const add = b.calls.at(-1)!;
    check(add.method === "design.add" && !b.done.length, "letting go lets it add things");
    b.e.answer(add.id, true, "[]", true); b.e.drop(2, "x", "{}"); b.e.drop(3, "none", "{}");
    check(b.done[0]?.[1] === null && b.done[1]?.[1] === "No" && /nothing set up/.test(b.done[2]?.[1] ?? ""), "and says how it went");
    b.e.step(4, "photo.before", "{}", null); b.e.step(5, "focus.measure", '{"height":2}', null); b.e.step(6, "focus.before", "{}", null); b.e.step(7, "nope", "{}", null);
    check(b.steps[0].json === "false" && b.steps[1].json === "3" && b.steps[2].error === "Not now" && /nothing set up/.test(b.steps[3].error ?? ""), "steps give back what they say, or what went wrong");
    b.e.step(8, "photo.after", '{"width":2}', new Uint8Array([1, 2, 3, 255, 5, 6, 7, 8, 9, 9, 9, 9]).buffer);
    check([...(b.steps[4]?.pixels ?? [])].join() === "2,3,4,255,6,7,8,9", `a picture goes in and comes back (${b.steps[4]?.error} ${b.steps[4]?.pixels})`);
    check(fails(() => b.e.step(9, "focus.after", "{}", null)) instanceof Ended, "a step that never ends is stopped");
    const big = await box(`pilight.steps.on("photo.after", () => new Uint8Array(17 << 20)); pilight.steps.on("photo.before", () => "x".repeat(5000)); pilight.steps.on("focus.after", () => { ArrayBuffer.prototype.slice = () => 5; return new Uint8Array(4); });`, { ...quick, memory: 64 << 20 });
    big.e.step(1, "photo.after", "{}", null); big.e.step(2, "photo.before", "{}", null); big.e.step(3, "focus.after", "{}", null);
    check(big.steps.every((x) => x.error || !x.pixels) && /too big/.test(big.steps[0]?.error ?? "") && /too much/.test(big.steps[1]?.error ?? ""), `too much back is refused (${big.steps.map((x) => x.error)})`);
  }
  // ---- nothing to reach
  {
    const names = ["window", "document", "self", "fetch", "XMLHttpRequest", "WebSocket", "Worker", "importScripts", "process", "require", "module", "localStorage", "indexedDB", "navigator", "location",
      "setTimeout", "WebAssembly", "Deno", "Bun", "os", "std", "__TAURI_INTERNALS__", "__TAURI__", "postMessage", "performance"];
    const b = await box(`console.log(${JSON.stringify(names)}.filter((n) => typeof globalThis[n] !== "undefined").join());
      console.log(Object.getOwnPropertyNames(globalThis).filter((n) => /^[a-z]/.test(n)).sort().join());`);
    check(b.logs[0] === "", `none of the page's things are there (${b.logs[0]})`);
    check(b.logs[1] === "console,decodeURI,decodeURIComponent,encodeURI,encodeURIComponent,escape,eval,globalThis,isFinite,isNaN,parseFloat,parseInt,pilight,undefined,unescape" || !/host|call|boot/i.test(b.logs[1]), `nothing of PiLight's is left lying about (${b.logs[1]})`);
    const f = await box(`const F = (function(){}).constructor; console.log(typeof F("return this")().fetch, typeof pilight.design.list.constructor("return globalThis")().document);`);
    check(f.logs[0] === "undefined undefined", "functions made from text stay inside");
    const im = await box(`import("fs").then(() => console.log("in"), (e) => console.log("no"));`);
    check(!im.logs.includes("in"), "nothing can be imported");
    const w = await box(`"use strict"; let a = 0; try { pilight.design.list = 1; } catch { a++; } try { globalThis.pilight = {}; } catch { a++; } try { delete globalThis.pilight; } catch { a++; } console.log(a);`);
    check(w.logs[0] === "3", "pilight can't be replaced");
  }
  // ---- holding things up
  for (const [what, src] of [
    ["a loop", "while (true) {}"],
    ["promises for ever", "(async () => { while (true) await null; })()"],
    ["a loop that catches errors", "for (;;) { try { while (true) {} } catch {} }"],
    ["a loop in a pattern", `/^(a+)+$/.test("a".repeat(40) + "b")`],
  ] as const) {
    const t0 = Date.now(), b = await box(src);
    check(b.error instanceof Ended && Date.now() - t0 < 2500, `${what} is stopped (${b.error}, ${Date.now() - t0} ms)`);
  }
  {
    const b = await box(`pilight.commands.on("spin", () => { while (true) {} }); pilight.events.on("e", () => { while (true) {} });`);
    check(fails(() => b.e.command(1, "spin")) instanceof Ended, "a command that never ends is stopped");
    const c = await box(`pilight.events.on("e", () => { while (true) {} });`);
    check(fails(() => c.e.event("e", "null")) instanceof Ended, "an event that never ends is stopped");
  }
  for (const [what, src] of [["an array for ever", "const a = []; while (true) a.push(new Array(1000).fill(1));"], ["a few huge blocks", "const a = []; for (let i = 0; i < 100; i++) a.push(new Uint8Array(8 << 20));"], ["one huge text", `"x".repeat(1 << 29)`], ["doubling text", `let s = "x"; while (true) s += s;`]] as const) {
    const b = await box(src, { ...quick, startMs: 5000 });
    check(b.error, `${what} is refused (${b.error?.message})`);
  }
  {
    const b = await box("const f = () => f(); f();", { ...quick, startMs: 5000 });
    check(b.error && !(b.error instanceof RangeError && /call stack size exceeded/i.test(b.error.message)), `running too deep stops inside the sandbox (${b.error?.message})`);
    const big = await box(`pilight.ui.message("x".repeat(9 << 20)).catch((e) => console.log(e.message));`, { ...quick, startMs: 5000, memory: 64 << 20 });
    check(!big.calls.length && /too much data/.test(big.logs[0] ?? ""), "a huge request is refused");
    const many = await box(`for (let i = 0; i < 1000; i++) pilight.design.list().catch(() => {});`);
    check(many.calls.length === 64, `no more than 64 requests at once (${many.calls.length})`);
  }
  {
    // spoiling the sandbox's own basics only spoils it for the plugin
    const b = await box(`JSON.stringify = () => "{bad"; JSON.parse = () => { throw 1; }; Map.prototype.get = () => { throw new Error("mine"); }; Promise.prototype.then = () => {}; pilight.ui.message("hi");`);
    check(!b.calls.length || Array.isArray(b.calls[0].args), "what arrives is still proper data");
    fails(() => b.e.event("x", "1")); fails(() => b.e.command(1, "x"));
    check(true, "and PiLight carries on");
  }
  {
    const b = await box(`nonsense here`);
    check(b.error && /line 1/.test(b.error.message), `a mistake in the file says where (${b.error?.message})`);
  }
  // ---- requests to devices on the network
  {
    const no = (url: unknown, o?: unknown) => { try { readRequest(url, o); return false; } catch { return true; } };
    const U = "http://192.168.1.50/on", r = readRequest(U, { method: "POST", headers: { Authorization: "Bearer x" }, body: "{}", timeout: 2.5 });
    check(r.url === U && r.method === "POST" && r.headers[0].join() === "Authorization,Bearer x" && r.body === "{}" && r.timeout === 2500, "a request is read");
    check(readRequest(U, undefined).method === "GET" && readRequest(U, null).timeout === 10_000 && readRequest(U, {}).body === null, "a plain one is a GET, for ten seconds");
    for (const u of [undefined, 5, "", "http://192.168.1.50/a b", "http://192.168.1.50/\r\nX: y", "http://192.168.1.50/\u202e", "h".repeat(5000)]) check(no(u), `no address: ${String(u).slice(0, 30)}`);
    for (const o of [5, [], { method: "CONNECT" }, { method: "get" }, { method: ["GET"] }, { redirect: true }, { timeout: 0 }, { timeout: 31 }, { timeout: NaN }, { body: {} }, { body: "x" }, { method: "POST", body: "x".repeat(200_001) }, { headers: [] }, { headers: "x" }])
      check(no(U, o), `not in a request: ${JSON.stringify(o).slice(0, 40)}`);
    for (const h of [{ Host: "evil.com" }, { host: "x" }, { "Content-Length": "0" }, { "Transfer-Encoding": "chunked" }, { Connection: "upgrade" }, { "Proxy-Authorization": "x" }, { "X\r\nHost": "x" }, { "X-A": "a\r\nHost: b" }, { "X-A": 5 }, { "": "x" }, Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`X-${i}`, "1"]))])
      check(no(U, { headers: h }), `not a header: ${JSON.stringify(h).slice(0, 40)}`);
    check(readDevices(["192.168.1.50:80", "192.168.1.50:80", "[fd00::5]:80", 5, "a b", ""]).join() === "192.168.1.50:80,[fd00::5]:80" && readDevices("x").length === 0, "the devices allowed are read");
    const b = await box(`pilight.commands.on("n", async () => { const r = await pilight.network.request("http://plug.local/", { method: "PUT" }); console.log(r.status, r.text); }); console.log(typeof fetch, typeof XMLHttpRequest, typeof WebSocket);`);
    b.e.command(1, "n");
    const c = b.calls[0];
    check(c?.method === "network.request" && c.args[0] === "http://plug.local/" && c.args[1].method === "PUT", "a plugin asks PiLight for one");
    b.e.answer(c.id, true, '{"status":200,"type":"","text":"ok"}', true);
    check(b.logs.join() === "undefined undefined undefined,200 ok" && b.done[0]?.[1] === null, `and gets the answer, with nothing of its own to send with (${b.logs})`);
    check(redrawAfter(null) === 200 && redrawAfter({ after: 1 }) === 1000 && redrawAfter({ after: 0.01 }) === 200 && [{ after: -1 }, { after: "1" }, { every: 1 }].every((o) => { try { redrawAfter(o); return false; } catch { return true; } }), "how soon a panel is asked again");
    // a password the user typed: the plugin names its field, and never has it
    const w = readRequest(U, { auth: { password: "key", user: "admin" } }).auth;
    check(w?.type === "basic" && w.password === "key" && w.user === "admin" && readRequest(U, {}).auth === null && readPictureRequest(U, { auth: { password: "key", type: "bearer" } }).request.auth?.type === "bearer", "how a password goes with a request");
    for (const auth of ["x", {}, { password: "" }, { password: "a", type: "digest" }, { password: "a", type: "header" }, { password: "a", type: "header", header: "Host" }, { password: "a", type: "header", header: "X\r\nY" }, { password: "a", header: "X-Key" }, { password: "a", user: "a:b" }, { password: "a", user: "a\n" }, { password: "a", value: "x" }])
      check(no(U, { auth }), `not a password for a request: ${JSON.stringify(auth)}`);
    const pw = readFields([{ type: "password", id: "key", label: "Key" }], true);
    check(!("key" in valuesOf(pw, { key: "secret" })) && (() => { try { readFields([{ type: "password", id: "key", label: "Key", value: "x" }, { type: "check", id: "key" }], true); return false; } catch { return true; } })(), "a password is never among a panel's saved values");
    // a plugin made for another version: its user is told that, not "a field has no setting" (the user, 2027-01-01)
    const other = [[{ type: "text", id: "a", label: "A", buttons: [] }], [{ type: "dial", id: "a", label: "A" }]].map((f) => fails(() => readFields(f))?.message ?? "");
    check(other.every((m) => m && isMisfit(m)) && /buttons/.test(other[0]) && !isMisfit(fails(() => readFields("x"))?.message ?? "x"), `a field of another version is told apart from other mistakes (${other.join(" | ")})`);
    check((() => { try { readFields([{ type: "password", id: "key", label: "Key" }]); return false; } catch { return true; } })(), "no password fields in windows or layers");
    check(JSON.stringify(readSecrets({ key: "192.168.1.50:80", b: "", "x y": "", c: "a b", d: 5 })) === '{"key":"192.168.1.50:80","b":""}' && JSON.stringify(readSecrets("x")) === "{}", "which passwords there are is read");
    // a picture from one, such as a camera
    const p = readPictureRequest(U, { size: 640, timeout: 3 });
    check(p.size === 640 && p.request.method === "GET" && p.request.timeout === 3000 && p.request.body === null && readPictureRequest(U, undefined).size === 1024, "a request for a picture is read");
    for (const o of [{ size: 5000 }, { size: 0 }, { size: "1" }, { method: "POST" }, { body: "x" }]) check((() => { try { readPictureRequest(U, o); return false; } catch { return true; } })(), `not for a picture: ${JSON.stringify(o)}`);
    const d = await box(`pilight.panels.on("cam", { async draw() { const p = await pilight.network.picture("http://cam.local/jpg", { size: 64 }); return { image: p, note: p.width + " " + p.pixels.length }; } });`);
    d.e.draw("cam", "{}");
    const a = d.calls[0];
    check(a?.method === "network.picture" && a.args[1].size === 64, "a plugin asks for a picture");
    d.e.answer(a.id, true, '{"width":1,"height":2,"fullWidth":10,"fullHeight":20}', false, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer);
    const v = d.calls[1];
    check(v?.method === "panel.view" && v.pixels?.join() === "1,2,3,4,5,6,7,8" && v.args[1].note === "1 8" && !v.args[1].image.pixels, "and its panel shows it, its pixels as bytes");
    check(readPreview(v.args[1], v.pixels).image?.pixels[7] === 8, "PiLight can draw it");
    check(readFields([{ type: "button", id: "up", label: "Up" }, { type: "button", id: "stop", label: "Stop", whileRunning: true }], true).map((f) => f.type === "button" && f.whileRunning).join() === "false,true", "a panel's button is off during a job unless it says so");
    check(readPreview({ off: ["up"] }).off.join() === "up" && readPreview(null).off.length === 0 && (() => { try { readPreview({ off: "up" }); return false; } catch { return true; } })(), "a panel says which of its buttons are off");
    {
      const plates = (x: unknown) => { try { return readPreview({ scene: { plates: [x] } }).scene?.plates; } catch { return null; } };
      check(plates({ d: "M0 0L10 0L10 10Z", thick: 3 })?.[0].z === 0 && plates({ d: "M0 0L10 0L10 10Z", z: 6, thick: 3, lines: "M1 1L2 2" })?.[0].lines === "M1 1L2 2", "a 3D view can show sheets of material");
      check(plates({ d: "M0 0L10 0L10 -10Z", x: 5, thick: 3 })?.[0].x === 5 && !plates({ d: "M0 0L10 0L10 -10Z", x: 5, z: 0, thick: 3 }), "and sheets that stand upright");
      check(plates({ d: "M0 0L10 0L10 -10Z", y: 5, thick: 3, warn: true })?.[0].y === 5 && plates({ d: "M0 0L10 0L10 -10Z", z: 1, thick: 3 })?.[0].warn === false && !plates({ d: "M0 0L10 0L10 -10Z", y: 5, x: 5, thick: 3 }) && !plates({ d: "M0 0L10 0L10 -10Z", y: 5, z: 5, thick: 3 }) && !plates({ d: "M0 0L1 1", thick: 3, warn: "red" }), "facing the front too, and in red");
      const bent = (bends: unknown) => plates({ d: "M0 0L90 0L90 20L0 20Z", thick: 3, bends });
      check(bent([{ from: 20, to: 60, angle: 90 }])?.[0].bends[0].angle === 90 && !bent([{ from: 20, to: 20, angle: 90 }]) && !bent([{ from: 20, to: 60, angle: 90 }, { from: 50, to: 70, angle: 9 }]) && !bent([{ from: -5, to: 60, angle: 90 }]) && !plates({ d: "M0 0L10 0L10 -10Z", x: 5, thick: 3, bends: [] }), "and sheets that are bent");
      check(!plates({ d: "<script>", thick: 3 }) && !plates({ d: "M0 0L1 1", thick: 0 }) && !plates({ d: "M0 0L1 1", thick: 3, color: "red" }) && !plates({ d: "M0 0" + "L1 1".repeat(600_000), thick: 3 }), "sheets that can't be drawn are refused");
    }
  }
  await (await import("./test-inflate")).default(check);
  await (await import("./test-plugins-gate")).default(check);
  (await import("./test-plugins-files")).default(check);
  await (await import("./test-plugins-wasm")).default(check, wasm);
  if (failed) { console.error(`${failed} of ${checks} checks failed`); process.exit(1); }
  console.log(`all ${checks} checks passed`);
})();
