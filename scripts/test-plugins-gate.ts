// PiLight's side of feature plugins: packages, icons, the gate and the events. Run by test-plugins.ts.
import { deflateRawSync } from "node:zlib";
import type { Machine } from "../src/lib/types";

type Check = (ok: unknown, what: string) => void;
const enc = (s: string) => new TextEncoder().encode(s);

/** A zip file; every entry deflated */
function zip(entries: Record<string, string | Uint8Array>): Uint8Array {
  const parts: Buffer[] = [], dir: Buffer[] = [];
  let at = 0;
  for (const [name, v] of Object.entries(entries)) {
    const raw = typeof v === "string" ? enc(v) : v, data = deflateRawSync(raw), n = Buffer.from(name);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    parts.push(h, n, data); dir.push(c, n); at += 30 + n.length + data.length;
  }
  const d = Buffer.concat(dir), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(dir.length / 2, 8); e.writeUInt16LE(dir.length / 2, 10); e.writeUInt32LE(d.length, 12); e.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...parts, d, e]));
}

export default async function (check: Check) {
  Object.assign(globalThis, { window: Object.assign(globalThis, { addEventListener: () => {}, __TAURI_INTERNALS__: { invoke: async () => null, transformCallback: () => 1, metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } } } }) });
  const { cleanIcon } = await import("../src/lib/plugins/icon");
  const { readManifest, sizeText, readPackage } = await import("../src/lib/plugins/manifest");
  const G = await import("../src/lib/plugins/gate");
  const { picturesOf } = await import("../src/lib/plugins/made");
  const { watch } = await import("../src/lib/plugins/events");
  const S = await import("../src/lib/store");
  const why = async (f: () => unknown) => { try { await f(); return null; } catch (e) { return e instanceof Error ? e.message : String(e); } };

  // ---- the manifest
  const good = { id: "com.example.jigsaw", name: "Jigsaw", version: "1.0.0", api: 1, publisher: "Me", main: "main.js", permissions: ["design.read"], activate: ["event:design.changed"], contributes: { commands: [{ id: "go", title: "Go" }], menus: [{ menu: "tools", command: "go" }], toolbar: [{ bar: "plugins", command: "go" }] } };
  const read = (over: object) => readManifest(JSON.stringify({ ...good, ...over }), () => null);
  check(read({}).commands[0].title === "Go" && read({}).events[0] === "design.changed", "a proper manifest is read");
  {
    const bar = (b: object) => readManifest(JSON.stringify({ ...good, contributes: { ...good.contributes, toolbar: [{ bar: "nodes", command: "go", ...b }] } }), () => null).toolbar[0].position;
    check(bar({}) === "end" && bar({ position: "start" }) === "start" && bar({ position: "end" }) === "end", "a button at the start or the end of a toolbar");
    check(/start or end/.test((await why(() => bar({ position: 3 }))) ?? ""), "no other position");
  }
  check(read({}).computers.length === 0 && read({ computers: ["7K3F-9QXA-2MWD"] }).computers[0] === "7K3F-9QXA-2MWD", "the computers its file is for");
  check(read({}).platforms.join() === "mac,windows,linux" && read({ platforms: ["linux", "mac"] }).platforms.join() === "mac,linux", "what it runs on: everything, unless it says");
  for (const platforms of ["mac", [], ["ios"], [1], ["mac", "macos"]]) check(/platforms/.test((await why(() => read({ platforms }))) ?? ""), `platforms ${JSON.stringify(platforms)}`);
  {
    const { readList, updateFor } = await import("../src/lib/plugins/online"), { platform } = await import("../src/lib/plugins/manifest");
    const here = platform(), other = here === "mac" ? "linux" : "mac", l = (platforms?: unknown) => readList({ plugins: [{ id: "com.x.a", version: "2.0.0", platforms }] });
    check(l().plugins[0].platforms.length === 3 && l([here]).plugins[0].platforms.join() === here && l(["watch"]).plugins[0].platforms.length === 0, "the list says it too, and one only for something newer is for none of these");
    check(!!updateFor(l([here]), "com.x.a", "1.0.0") && !!updateFor(l(), "com.x.a", "1.0.0") && !updateFor(l([other]), "com.x.a", "1.0.0"), "an update for another platform isn't offered");
  }
  for (const computers of ["7K3F-9QXA-2MWD", ["7k3f-9qxa-2mwd"], [""], [1], ["*"]]) check(/computers/.test((await why(() => read({ computers }))) ?? ""), `computers ${JSON.stringify(computers)}`);
  {
    const m = readManifest(JSON.stringify({ ...good, permissions: ["design.read", "focus"], contributes: { tools: [{ id: "a", title: "A", hint: "drag", icon: "i.svg" }], steps: [{ at: "focus.measure", title: "Gauge", lasers: [{ maker: "xTool" }] }] } }), () => '<svg viewBox="0 0 24 24"><path d="M0 0L9 9"/></svg>');
    check(m.tools[0].hint === "drag" && m.tools[0].icon && m.steps[0].title === "Gauge" && m.steps[0].lasers[0].maker === "xTool", "tools and steps are read");
    const pb = (panelButtons: unknown) => readManifest(JSON.stringify({ ...good, contributes: { ...good.contributes, panelButtons } }), () => null).panelButtons;
    check(JSON.stringify(pb([{ panel: "job", command: "go", whileRunning: true }, { panel: "move", command: "go" }])) === '[{"panel":"job","command":"go","whileRunning":true},{"panel":"move","command":"go","whileRunning":false}]', "buttons for PiLight's own panels are read");
    for (const [v, w] of [[[{ panel: "run", command: "go" }], "a panel there isn't"], [[{ panel: "job", command: "nope" }], "no such command"], [[{ panel: "job", command: "go", whileRunning: 1 }], "whileRunning 1"], [Array(3).fill({ panel: "job", command: "go" }), "three in one panel"]] as const) check(await why(() => pb(v)), `refused: ${w}`);
    const { PANES } = await import("../src/lib/dock");
    check(Object.keys(PANES).sort().join() === [...(await import("../src/lib/plugins/manifest")).HOST_PANELS].sort().join(), "all of PiLight's panels can have them");
    const M = await import("../src/lib/plugins/manifest"), cr = { maker: "Creality", model: "Falcon A1", kind: "diode" };
    const l = readManifest(JSON.stringify({ ...good, lasers: [{ type: "diode" }], contributes: { panels: [{ id: "p", title: "P", lasers: [{ maker: "Creality", model: "falcon a1" }, { type: "uv", maker: "xTool" }] }], commands: [{ id: "go", title: "Go", lasers: [{ type: "fiber" }] }] } }), () => null);
    check(M.madeFor(l.lasers, cr) && M.madeFor(l.panels[0].lasers, cr) && !M.madeFor(l.commands[0].lasers, cr), "what's for which lasers is read");
    check(!M.madeFor(l.panels[0].lasers, { ...cr, model: "Falcon 2" }) && !M.madeFor(l.panels[0].lasers, { ...cr, maker: "xTool" }) && M.madeFor(l.panels[0].lasers, { maker: "XTOOL", model: "F2", kind: "uv" }), "maker, model and type have to fit together");
    check(M.madeFor([], null) && !M.madeFor(l.lasers, null), "without a laser there's only what's for all of them");
    const F = await import("../src/lib/plugins/form");
    check(F.readToolView({ shapes: [{ d: "M0 0L5 5" }], note: "5 mm" }).shapes[0].look === "line" && F.readToolView(null).note === "", "a tool's picture is read");
    for (const v of [{ shapes: [{ d: "<b>" }] }, { html: "x" }, { shapes: 5 }, "x"]) check(await why(() => F.readToolView(v)), `a tool's picture is refused: ${JSON.stringify(v)}`);
    const T = await import("../src/lib/plugins/steps"), img = (n: number) => ({ width: 2, height: 1, data: new Uint8ClampedArray([n, n, n, 0, n, n, n, 255]) }) as unknown as ImageData;
    const as = (run: (i: any, p: ArrayBuffer | null) => any) => { T.stepping.at = () => [{ plugin: "a", name: "A", title: "", run: async (i, p) => run(i, p) }]; };
    as(() => ({ value: null, pixels: new Uint8Array(8).fill(9) }));
    check([...(await T.retouched(img(1), 1, false))!].join() === "9,9,9,0,9,9,9,255", "a changed photo keeps its edges");
    as(() => ({ value: null, pixels: null })); check((await T.retouched(img(1), 1, false)) === null, "an unchanged one stays");
    as(() => ({ value: null, pixels: new Uint8Array(4) })); check(/another size/.test((await why(() => T.retouched(img(1), 1, false))) ?? ""), "one of another size is refused");
    as(() => ({ value: false, pixels: null })); check(/Canceled in A/.test((await why(() => T.before("photo.before"))) ?? ""), "a step can call the photo off");
    as(() => { throw new Error("Lid open"); }); check((await why(() => T.before("focus.before"))) === "A: Lid open", "a step that fails stops it, with the plugin's name");
    as(() => ({ value: 0, pixels: null })); check((await why(() => T.before("photo.before"))) === null, "anything else goes on");
    T.stepping.at = () => [];
  }
  const refused: [object, string][] = [
    [{ lasers: [{ type: "laser" }] }, "a type of laser there isn't"], [{ lasers: [{ model: "P3" }] }, "a model without its maker"], [{ lasers: [{}] }, "a laser that says nothing"], [{ lasers: [{ type: "uv", id: "x" }] }, "something else about a laser"],
    [{ contributes: { steps: [{ at: "focus.instead" }] } }, "focusing without the permission"],
    [{ id: "Jigsaw" }, "an id that isn't a domain name"], [{ id: "com.example:x" }, "an id with a colon"], [{ id: "../com.x" }, "an id with a path in it"],
    [{ name: "" }, "no name"], [{ name: "PiLight Update" }, "a name like PiLight's own"], [{ name: "P i-Light\u200b" }, "the same, spaced out"],
    [{ version: "1.0" }, "a short version"], [{ api: 2 }, "a newer interface"], [{ main: "../x.html" }, "another kind of main file"],
    [{ permissions: ["laser.start"] }, "a permission there isn't"], [{ permissions: ["constructor"] }, "a permission from the object's own names"],
    [{ activate: ["event:job.started"] }, "an event without its permission"], [{ activate: ["event:toString"] }, "an event there isn't"],
    [{ contributes: { exporters: [] } }, "a contribution of a later version"],
    [{ contributes: { tools: [{ id: "a", title: "A" }] } }, "a tool without an icon"], [{ contributes: { tools: [{ id: "a:b", title: "A" }] } }, "an odd tool id"],
    [{ contributes: { steps: [{ at: "photo.before" }] } }, "a photo step without the permission"], [{ permissions: ["design.read", "camera"], contributes: { steps: [{ at: "focus.before" }] } }, "a focus step with only the camera's"],
    [{ permissions: ["design.read", "camera"], contributes: { steps: [{ at: "job.before" }] } }, "a step there isn't"], [{ permissions: ["design.read", "focus"], contributes: { steps: [{ at: "focus.measure" }] } }, "a measure button without a title"],
    [{ permissions: ["design.read", "camera"], contributes: { steps: [{ at: "photo.after" }, { at: "photo.after" }] } }, "two steps at once"], [{ permissions: ["design.read", "camera"], contributes: { steps: [{ at: "photo.after", lasers: [{ model: "X" }] }] } }, "a laser without its maker"],
    [{ contributes: { panels: [{ id: "a:b", title: "X" }] } }, "an odd panel id"], [{ contributes: { panels: [{ id: "a", title: "" }] } }, "a panel without a title"], [{ contributes: { panels: [{ id: "a", title: "A" }, { id: "a", title: "B" }] } }, "two panels alike"],
    [{ contributes: { panels: [{ id: "a", title: "A", fields: [{ type: "html", id: "x" }] }] } }, "a panel's field there isn't"], [{ contributes: { panels: Array.from({ length: 5 }, (_, i) => ({ id: `p${i}`, title: "P" })) } }, "five panels"],
    [{ contributes: { layer: { fields: [] } } }, "layer settings without the permission"], [{ permissions: ["design.read", "job.shapes"], contributes: { layer: { types: ["image"] } } }, "settings on pictures"],
    [{ permissions: ["design.read", "job.shapes"], contributes: { layer: { fields: [{ type: "button", id: "b" }] } } }, "a button in a layer"], [{ contributes: { menus: [{ menu: "laser", command: "go" }] } }, "a menu it can't have"], [{ contributes: { commands: [{ id: "go", title: "Go" }], menus: [{ menu: "workspace", command: "go", when: ["text"] }] } }, "a kind of selection there isn't"], [{ contributes: { commands: [{ id: "go", title: "Go" }], menus: [{ menu: "tools", command: "go", when: ["shapes"] }] } }, "a kind of selection for the Tools menu"], [{ contributes: { commands: [{ id: "go", title: "Go" }], menus: [{ menu: "workspace", command: "go", when: [] }] } }, "no kind at all"],
    [{ contributes: { menus: [{ menu: "tools", command: "go" }] } }, "a command there isn't"], [{ network: ["x"] }, "a setting there isn't"],
    [{ contributes: { commands: [{ id: "go", title: "Go", icon: "x.svg" }] } }, "an icon that isn't there"],
  ];
  for (const [over, what] of refused) check(await why(() => read(over)), `refused: ${what}`);
  check(read({ name: "Jig\u202Esaw\n x" }).name === "Jig saw x", "text to show has no hidden characters");

  // ---- its types of box
  {
    const boxes = (b: unknown) => readManifest(JSON.stringify({ ...good, contributes: { boxes: b } }), () => null, { Tray: "Schale" }).boxes;
    const [one] = boxes([{ id: "tray", title: "Tray", fields: [{ type: "number", id: "w", label: "W", value: 5 }] }]);
    check(one.id === "tray" && one.title === "Schale" && one.fields.length === 1, "a type of box is read");
    for (const [b, what] of [[[{ id: "a" }], "no title"], [[{ id: "a", title: "A", fields: [{ type: "button", id: "b", label: "B" }] }], "a button"], [[{ id: "a", title: "A", kerf: 1 }], "a setting there isn't"], [[1, 2].map(() => ({ id: "a", title: "A" })), "one id twice"], [Array.from({ length: 21 }, (_, i) => ({ id: "a" + i, title: "A" })), "too many"]] as const) check(await why(() => boxes(b)), `a box is refused: ${what}`);
    const { readBox, toBox, toPart } = await import("../src/lib/plugins/boxes");
    const part = { name: "Side", d: "M10 5H50V25H10ZM15 10H20V15H15ZM12 6L14 6" }, r = readBox({ parts: [{ ...part, place: { at: [0, 0, 100], right: [0, 2, 0], down: [0, 0, -1], lid: true } }], outside: [1, 2, 3], notes: ["Glue"] }), p = r.panels[0];
    check(p.w === 40 && p.h === 20 && p.paths.length === 3 && p.paths[0].pts[0].x === 0 && !p.paths[2].closed, "a part starts at its corner, with its outline first");
    check(JSON.stringify(p.place) === '{"at":[0,10,95],"right":[0,1,0],"down":[0,0,-1],"lid":true}' && r.notes[0] === "Glue" && r.outside?.[2] === 3, "and its place goes along");
    check(readBox({ parts: [{ name: "Hole first", d: "M5 5H8V8H5ZM0 0H20V20H0Z" }] }).panels[0].paths[0].pts.some((q) => q.x === 20), "the biggest outline is the part's");
    const round = readBox({ parts: [{ name: "Disc", d: "M10 20A10 10 0 1 1 30 20A10 10 0 1 1 10 20Z" }] }).panels[0];
    check(Math.abs(round.w - 20) < 0.01 && round.paths[0].nodes?.every((q) => q.x < 20.01), "curves stay curves where it goes");
    check(readBox({ problem: "Too small" }).problem === "Too small", "or it says what's wrong");
    {
      // bent parts: a wall that turns a quarter, one that turns away, and both
      const bent = (bends: unknown, x = 0) => readBox({ parts: [{ name: "Wall", d: `M${x} 0H${x + 100}V20H${x}Z`, place: { at: [-x, 0, 20], right: [1, 0, 0], down: [0, 0, -1], bends } }] }).panels[0].place!;
      const near = (a: readonly number[] | null, b: number[]) => !!a && a.every((v, i) => Math.abs(v - b[i]) < 1e-6), l = 20 * Math.PI / 2;
      const quarter = bent([{ from: 40, to: 40 + l, angle: 90 }]), end = toBox(quarter, 3)(100, 0, 0);
      check(near(toBox(quarter, 3)(40, 5, 0), [40, 0, 15]) && near(end, [40 + 21.5, 1.5 + 20 + (60 - l), 20]), "a bent part: straight, round and straight on");
      check(near(toBox(bent([{ from: 40, to: 40 + l, angle: -90 }]), 3)(100, 0, 3), [40 + 21.5, 1.5 - 20 - (60 - l), 20]), "or bent away from its thickness");
      check(near(toBox(bent([{ from: 47, to: 47 + l, angle: 90 }], 7), 3)(100, 0, 0), end), "bends go along with a part that doesn't start at 0");
      const wave = bent([{ from: 10, to: 10 + l, angle: 90 }, { from: 50, to: 50 + l, angle: -90 }]);
      let wrong = 0;
      for (const p of [quarter, wave]) for (let x = 0.5; x < 100; x += 0.7) for (const z of [0.1, 1.5, 2.9]) if (!near(toPart(p, 3)(toBox(p, 3)(x, 4, z)), [x, 4, z])) wrong++;
      check(!wrong && !toPart(quarter, 3)([90, 1, 10]), `and back again: ${wrong}`);
      for (const [b, what] of [[[{ from: 5, to: 5, angle: 90 }], "no length"], [[{ from: 20, to: 30, angle: 9 }, { from: 25, to: 40, angle: 9 }], "over each other"], [[{ from: -5, to: 5, angle: 90 }], "outside the part"], [[{ from: 5, to: 9 }], "no angle"], [[{ from: 5, to: 9, angle: 400 }], "more than once round"], [Array.from({ length: 51 }, (_, i) => ({ from: i, to: i + 1, angle: 1 })), "too many"]] as const) check(await why(async () => bent(b)), `a bend is refused: ${what}`);
    }
    for (const [b, what] of [[{}, "no parts"], [{ parts: [{ name: "A", d: "M0 0L5 5" }] }, "no outline"], [{ parts: [{ ...part, place: { at: [0, 0] } }] }, "half a place"], [{ parts: [{ ...part, place: { at: [0, 0, 0], right: [1, 0, 0], down: [1, 1, 0] } }] }, "a crooked place"], [{ parts: [{ ...part, place: { at: [0, 0, 0], right: [0, 0, 0] } }] }, "no direction"], [{ parts: [part], kerf: 1 }, "something there isn't"], [{ parts: Array(201).fill(part) }, "too many parts"], [{ parts: [part], outside: [1, 2, "x"] }, "a size that's no number"]] as const) check(await why(() => readBox(b)), `parts are refused: ${what}`);
  }

  // ---- the package
  const js = "console.log(1)";
  const p = await readPackage(zip({ "plugin.json": JSON.stringify(good), "main.js": js }));
  check(p.source === js && p.manifest.id === good.id, "a package is read");
  // its own texts: English is in use here, so they're only looked at
  const said = await readPackage(zip({ "plugin.json": JSON.stringify({ ...good, description: "Holes" }), "main.js": js, "locales/de.json": '{"Holes":"Löcher","Go":""}', "locales/notes.txt": "x" }));
  check(JSON.stringify([said.described, said.texts]) === '[{"de":"Löcher"},{}]', "a plugin's languages are read");
  check(said.size > 100 && [1, 97_304, 999_499, 999_500, 2_296_154, 5 << 20].map(sizeText).join() === "1 KB,97 KB,999 KB,1 MB,2.3 MB,5.2 MB", "and its size, as people read it");
  const inGerman = readManifest(JSON.stringify(good), () => ICON, { Go: "Los", [good.id]: "x" });
  check(inGerman.commands[0].title === "Los" && inGerman.id === good.id, "what the user sees is in their language, and only that");
  for (const l of ["{", "[]", '{"a":1}']) check(/de\.json/.test((await why(() => readPackage(zip({ "plugin.json": JSON.stringify(good), "main.js": js, "locales/de.json": l })))) ?? ""), `texts are refused: ${l}`);
  check(await why(() => readPackage(enc("hello"))), "a file that isn't a package is refused");
  check(await why(() => readPackage(zip({ "plugin.json": JSON.stringify(good) }))), "one without its code is refused");
  check(/unpacks to too much/.test((await why(() => readPackage(zip({ "plugin.json": JSON.stringify(good), "main.js": new Uint8Array(40 << 20) })))) ?? ""), "a small file that unpacks to 40 MB is refused");
  check(await why(() => readPackage(new Uint8Array(6 << 20))), "one over 5 MB is refused");

  // ---- icons
  const svg = (inner: string, attrs = 'viewBox="0 0 24 24"') => cleanIcon(`<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${inner}</svg>`);
  const ok = svg('<path d="M1 1L5 5" stroke="currentColor" onclick="alert(1)" style="x" href="http://x"/>');
  check(typeof ok === "object" && ok.body === '<g><path d="M1 1L5 5" stroke="currentColor"/></g>', `an icon keeps only plain settings (${JSON.stringify(ok)})`);
  for (const [bad, what] of [["<script>alert(1)</script>", "script"], ["<image href='x'/>", "a picture"], ["<foreignObject/>", "foreign content"], ["<style>*{}</style>", "a style"], ["<g><path/></svg><g>", "crossed tags"], ["<use href='#a'/>", "use"], ["hello", "text"], ["<path d='M1'", "an open tag"], ["<g><![CDATA[<script>]]></g>", "CDATA"]])
    check(typeof svg(bad) === "string", `an icon with ${what} is refused`);
  check(typeof svg("<path/>", "") === "string", "one without a viewBox is refused");
  check(typeof cleanIcon("<svg viewBox='0 0 1 1'></svg><script>x</script>") === "string", "nothing may follow the icon");
  const fill = svg('<rect fill="url(http://x)" width="1e9;" x="3"/>');
  check(typeof fill === "object" && fill.body === '<g><rect x="3"/></g>', "odd values are left out");
  const slow = Date.now(); svg("<g ".repeat(5000)); svg(" a='1'".repeat(3000)); svg('<path transform="' + "scale(1) ".repeat(2000) + 'x"/>');
  check(Date.now() - slow < 500, `odd icons don't take long (${Date.now() - slow} ms)`);

  // ---- the gate
  const all = { id: "com.x.all", name: "All", can: () => true, has: (c: string) => c === "make" }, none = { id: "com.x.none", name: "None", can: () => false, has: () => false };
  const ask = (m: string, ...a: unknown[]) => G.carryOut(all, m, JSON.stringify(a)) as Promise<any>;
  const doc = () => S.getState().doc, items = () => doc().items;
  for (const m of ["design.list", "design.add", "design.remove", "laser.current", "laser.list"]) check(/needs the permission/.test((await why(() => G.carryOut(none, m, "[]"))) ?? ""), `${m} needs its permission`);
  for (const m of ["laser.start", "laser.send", "toString", "__proto__", "constructor", "file.read"]) check(/There's no/.test((await why(() => G.carryOut(all, m, "[]"))) ?? ""), `there's no ${m}`);

  const steps = S.getState().past?.length ?? 0;
  const two = await ask("design.add", [{ type: "path", d: "M10 20 h30 v-10 a5 5 0 0 1 5 5 z" }, { type: "rect", x: 5, y: 6, width: 20, height: 10, cornerRadius: 2, name: "Box" }], { group: true });
  check(two.length === 2 && items().length === 2 && two[0].group && two[0].group === two[1].group, "several objects are added, grouped");
  check((S.getState().past?.length ?? 1) - steps === 1, "in one step for Undo");
  check(two[1].box.x === 5 && two[1].box.width === 20 && two[1].name === "Box", `at the place asked for (${JSON.stringify(two[1])})`);
  const got = await ask("design.get", two[0].id);
  check(got.path.startsWith("M10") && got.box.height > 9, "an object's path reads back");
  await ask("design.update", [two[1].id], { x: 100, name: "Moved" });
  check(items().find((i) => i.id === two[1].id)?.name === "Moved" && (await ask("design.get", two[1].id)).box.x === 100, "an object is moved and named");
  const before = JSON.stringify(doc());
  const no: [string, unknown[], string][] = [
    ["design.add", [[{ type: "path", d: "M0 0 L1e9 5" }]], "a point far off"], ["design.add", [[{ type: "path", d: "M0 0<script>" }]], "path data with other text"],
    ["design.add", [[{ type: "path", d: "M" }]], "an empty path"],
    ["design.add", [[{ type: "rect", width: 5 }]], "a shape without a height"], ["design.add", [[{ type: "rect", width: "5", height: 5 }]], "text for a number"],
    ["design.add", [[{ type: "rect", width: 5, height: 5, speed: 10 }]], "a setting there isn't"], ["design.add", [[{ type: "image", path: "/etc/passwd" }]], "a picture from a file"],
    ["design.add", [[{ type: "text", text: "a", path: "/x" }]], "a text with a file"], ["design.add", [[]], "nothing"], ["design.add", [Array(2001).fill({ type: "rect", width: 1, height: 1 })], "too many"],
    ["design.add", [[{ type: "rect", width: 1, height: 1, layer: "nope" }]], "a layer there isn't"], ["design.add", [[{ type: "rect", width: 1, height: 1 }, { type: "rect" }]], "one good and one bad"],
    ["design.update", [["nope"], { x: 1 }], "an object there isn't"], ["design.update", [[two[0].id], { powerMax: 100 }], "a change of power"], ["design.remove", ["all"], "ids that aren't a list"],
    ["design.addLayer", [{ name: "x", speed: 5 }], "a layer's speed"], ["design.offset", [[two[0].id], { distance: 1e9 }], "a huge offset"], ["design.combine", [[two[0].id], "explode"], "a way there isn't"],
  ];
  for (const [m, a, what] of no) check(await why(() => ask(m, ...a)), `${m} refuses ${what}`);
  check(JSON.stringify(doc()) === before, "and none of those changed the design");
  // path data of any kind either draws something proper or is refused, soon
  let seed = 7;
  const any = (l: string) => l[(seed = (seed * 48271) % 2147483647) % l.length];
  const t0 = Date.now();

  for (let i = 0; i < 400; i++) {
    const d = Array.from({ length: 30 }, () => any("MmLlHhVvCcSsQqTtAaZz0123456789..--+eE,   ")).join("");
    const r = await ask("design.add", [{ type: "path", d }]).catch(() => null);
    if (r && !Object.values(r[0].box).every((v) => Number.isFinite(v))) { check(false, `a path with a place that isn't a number: ${d}`); break; }
  }
  check(Date.now() - t0 < 20000, `no path data holds it up (${Date.now() - t0} ms)`);
  const tiny = await ask("design.add", [{ type: "path", d: "M0 0a5 5 0 0110 0a5 5 0 01-10 0" }, { type: "path", d: "M0 0a5 5 0 0 1 10 0a5 5 0 0 1 -10 0" }]);
  check(tiny[0].box.width === 10 && JSON.stringify(tiny[0].box) === JSON.stringify(tiny[1].box), `an arc with its flags run together is the same arc (${JSON.stringify(tiny[0].box)})`);
  check(/too much detail/.test((await why(() => ask("design.add", [{ type: "path", d: "M0 0" + "C0 90000 90000 0 90000 90000".repeat(5000) }]))) ?? ""), "far too detailed a path is refused before it's drawn");
  // a layer the user locked, or a job being got ready
  const lid = items()[0].layerId, layers = doc().layers;
  S.setState({ doc: { ...doc(), layers: layers.map((l) => (l.id === lid ? { ...l, locked: true } : l)) } });
  check(/hidden or locked/.test((await why(() => ask("design.remove", [two[0].id]))) ?? ""), "a locked layer's objects stay");
  check(/hidden or locked/.test((await why(() => ask("design.add", [{ type: "rect", width: 5, height: 5, layer: lid }]))) ?? ""), "and nothing goes on it");
  S.setState({ doc: { ...doc(), layers } });
  await S.holdTab(async () => check(/getting a job ready/.test((await why(() => ask("design.remove", [two[0].id]))) ?? ""), "nothing changes while a job is got ready"));
  const made = await ask("design.addLayer", { name: "Puzzle", type: "cut" });
  check(made.type === "cut" && doc().layers.some((l) => l.id === made.id && l.name === "Puzzle") && !("speed" in made) && !("powerMax" in made), "a layer is added");
  const photo = await ask("design.addLayer", { name: "Photos", type: "image" }), kept = doc().layers.find((l) => l.id === photo.id);
  {
    const of = async (color: string) => { const l = await ask("design.addLayer", { name: "C", type: "engrave", color }); return doc().layers.find((x) => x.id === l.id)!.color; };
    check((await of("#12A45B")) === "#12a45b" && (await of("#12a45b")) !== "#12a45b" && (await of("#fefefe")) !== "#fefefe", "a layer gets the color it asks for, unless one has it or it can't be seen");
    check(/#rrggbb/.test((await why(() => of("green"))) ?? ""), "a color is #rrggbb");
  }
  check(photo.type === "image" && kept?.mode === "image" && kept.speed === 150 && kept.powerMax === 50, "and one for pictures, with the speed and power PiLight gives those");

  const laser = { id: "m1", name: "Shop", maker: "Acme", model: "One", kind: "diode", motion: "gantry", watts: 10, workW: 400, workH: 300, host: "192.0.2.7", port: "/dev/x", serial: "SN-1", token: "secret" } as unknown as Machine;
  S.setState({ machine: laser, machines: [laser] });
  const seen = JSON.stringify([await ask("laser.current"), await ask("laser.list")]);
  check(/Shop/.test(seen) && !/192\.0|SN-1|secret|\/dev/.test(seen), `a laser is told without its address or serial number (${seen})`);
  S.setState({ projectPath: "/Users/someone/Private/Sign.pilight" });
  const info = await ask("design.info");
  check(info.project === "Sign.pilight" && !JSON.stringify(info).includes("someone"), "the project's name comes without its folder");

  let shown = 0;
  for (let i = 0; i < 8; i++) if (!(await why(() => ask("ui.message", "x".repeat(500))))) shown++;
  check(shown === 5, `at most 5 messages at once (${shown})`);
  check(S.getState().toast?.text.startsWith("All: ") && S.getState().toast!.text.length <= 205, "each with the plugin's name, and not long");

  // ---- shapes a plugin made that can be edited
  const { translate, scaleAbout, rotateAbout, itemBox } = await import("../src/lib/geom");
  const { madeOf, madeSize } = await import("../src/lib/plugins/made");
  const { plain: plainShape } = await import("../src/lib/actions/shapes");
  const row = (n: number) => Array.from({ length: n }, (_, i) => `M${i * 10} 0h4v4h-4z`).join("");
  const [ed] = await ask("design.add", { type: "path", d: row(3), x: 100, y: 100, name: "Row", edit: { command: "make", values: { count: 3 } } });
  const it = (id = ed.id) => items().find((i) => i.id === id) as any, put = (x: unknown) => S.setState({ doc: { ...doc(), items: items().map((i) => (i.id === ed.id ? x : i)) } as never });
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-3, mid = () => { const b = itemBox(it()); return [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2]; };
  check(it().paths.length === 3 && madeOf(it())?.plugin === all.id && JSON.stringify(madeOf(it())!.values) === '{"count":3}', "a shape keeps what it was made with");
  check(near(madeOf(it())!.frame[0].x, 100) && near(madeSize(madeOf(it())!).width, 24), "and its box, where it was put");
  put(translate(rotateAbout(it(), 100, 100, 90), 7, 9));
  const [mx, my] = mid(), past = S.getState().past?.length ?? 0, layerWas = it().layerId, copy = { ...it(), id: "copy1" };
  S.setState({ doc: { ...doc(), items: [...items(), copy] } });
  await ask("design.redraw", ed.id, { d: row(5), values: { count: 5 } });
  let b = itemBox(it());
  check(it().paths.length === 5 && near(mid()[0], mx) && near(mid()[1], my) && near(b.maxY - b.minY, 44) && near(b.maxX - b.minX, 4), `drawn again it's in its place and turned as it was (${JSON.stringify(b)})`);
  check(it().name === "Row" && it().layerId === layerWas && it("copy1").paths.length === 3 && it().made.values.count === 5, "with its name and layer; a copy is left alone");
  check((S.getState().past?.length ?? 1) - past === 1, "in one step for Undo");
  put(scaleAbout(it(), 0, 0, -1, 2));
  await ask("design.redraw", ed.id, { d: "M0 0h20v2h-20z", values: { count: 1 } });
  b = itemBox(it());
  check(near(b.maxY - b.minY, 20) && near(b.maxX - b.minX, 2), "one that was mirrored and resized is as big as its values say");
  const at = (id: string) => itemBox(it(id));
  const [flip] = await ask("design.add", { type: "path", d: "M0 0h10v10z", edit: { command: "make", values: {}, box: { x: 0, y: 0, width: 20, height: 20 } } });
  S.setState({ doc: { ...doc(), items: items().map((i) => (i.id === flip.id ? scaleAbout(i, 0, 0, -1, 1) : i)) } });
  await ask("design.redraw", flip.id, { d: "M0 0h5v5z", values: {}, box: { x: 0, y: 0, width: 20, height: 20 } });
  check(near(at(flip.id).maxX, 0) && near(at(flip.id).minX, -5) && near(at(flip.id).minY, 0), "mirrored it stays, placed by its own box");
  check(!("made" in plainShape(it())), "made into a plain path it can't be edited");
  const other = { ...all, id: "com.x.other" };
  check(/isn't one this plugin/.test((await why(() => G.carryOut(other, "design.redraw", JSON.stringify([ed.id, { d: "M0 0h5", values: {} }])))) ?? ""), "another plugin can't redraw it");
  check(await why(() => ask("design.redraw", two[0].id, { d: "M0 0h5", values: {} })), "nor can a plugin redraw a plain shape");

  {
  // several objects made together: edited from any of them
  const { mainOf, partsOf } = await import("../src/lib/plugins/made");
  const { freshGroups } = await import("../src/lib/groups");
  const [m, p1, p2, p3] = await ask("design.add", [{ type: "path", d: row(1), edit: { command: "make", values: {} } }, { type: "path", d: row(2) }, { type: "rect", width: 5, height: 5 }, { type: "rect", width: 6, height: 6 }]);
  const main = (...ids: string[]) => mainOf(items(), ids)?.id, d = row(1), values = {};
  check(main(m.id) === m.id && !main(m.id, p1.id) && !editable(main(p1.id)), "without parts only the object itself is edited");
  const steps = S.getState().past?.length ?? 0;
  await ask("design.redraw", m.id, { d, values, parts: [p1.id, p2.id] });
  check((S.getState().past?.length ?? 1) - steps === 1, "giving it parts is one step for Undo");
  check([[m.id], [p1.id], [p2.id], [p1.id, p2.id], [p1.id, m.id]].every((l) => main(...l) === m.id), "any of its parts, and several, lead to it");
  check(!main() && !main(p1.id, p3.id) && !main(p1.id, "gone") && !editable(main(p3.id)), "but not with something else selected too");
  check(partsOf(items(), it(m.id)).join() === [p1.id, p2.id].join(), "it knows its parts");
  await ask("design.redraw", m.id, { d, values });
  check(main(p2.id) === m.id, "drawn again it keeps them");
  // a copy of it all is edited on its own, and a copy of a part alone belongs to nothing
  const all = freshGroups([m, p1, p2].map((x) => ({ ...it(x.id), id: `${x.id}c` }))), lone = freshGroups([{ ...it(p1.id), id: "lone" }]);
  S.setState({ doc: { ...doc(), items: [...items(), ...all, ...lone] } as never });
  check(main(`${p1.id}c`) === `${m.id}c` && partsOf(items(), it(`${m.id}c`)).join() === [`${p1.id}c`, `${p2.id}c`].join() && partsOf(items(), it(m.id)).length === 2, "a copy has parts of its own");
  check(!editable(main("lone")) && !main("lone", p1.id), "a copy of one part isn't part of it");
  await ask("design.redraw", m.id, { d, values, parts: [p3.id] });
  check(main(p3.id) === m.id && !editable(main(p1.id)) && main(`${p1.id}c`) === `${m.id}c`, "new parts take the place of the old");
  await ask("design.redraw", m.id, { d, values, parts: [] });
  check(main(m.id) === m.id && !editable(main(p3.id)) && !partsOf(items(), it(m.id)).length, "and it can do without");
  check(await why(() => ask("design.redraw", m.id, { d, values, parts: ["nothing"] })), "parts have to be there");
  {
    // over several pages, all one step for Undo
    const all = () => S.allPages().flatMap((p) => p.doc.items), names = () => S.allPages().map((p) => p.doc.items.length).join(), start = doc(), was = names(), pages = S.getState().pages.length;
    const here = (id: string) => items().some((i) => i.id === id), there = (id: string) => all().some((i) => i.id === id) && !here(id);
    const [a, b, c, e] = await ask("design.add", [{ type: "path", d, edit: { command: "make", values: {} } }, ...[4, 5, 6].map((width) => ({ type: "rect", width, height: 5 }))]);
    await ask("design.redraw", a.id, { d, values, parts: [b.id, c.id, e.id] });
    const made = await ask("design.toPages", [[b.id], [c.id, e.id]]);
    S.joinUndo(start);
    check(made.length === 2 && S.getState().pages.length === pages + 2 && here(a.id) && [b, c, e].every((x) => there(x.id)), "parts go to new pages");
    check(S.allPages().find((p) => p.name === made[0])!.doc.layers.length === start.layers.length, "with this page's layers");
    const on = names();
    S.undo(); check(names() === was, "undone at once, pages and all"); S.redo(); check(names() === on, "and done again");
    const home = S.getState().pageId, second = S.allPages().find((p) => p.name === made[1])!.id;
    S.switchPage(second);
    check(!mainOf(items(), [c.id]) && mainOf(items(), [c.id], all)?.id === a.id && partsOf(all(), all().find((i) => i.id === a.id)!).length === 3, "it's edited from another page");
    // the user's own thing there stays, and so does the page then
    S.commit({ ...doc(), items: [...items(), { ...items()[0], id: "own", partOf: undefined } as never] });
    S.switchPage(home);
    check(await why(() => ask("design.remove", ["own"])), "a plugin can't reach what isn't its own on another page");
    check(await why(() => ask("design.remove", [a.id, "own"])) && here(a.id), "nor along with what is");
    const full = doc(), before = names();
    check((await ask("design.remove", [a.id, b.id, c.id, e.id])) === 4 && ![a, b, c, e].some((x) => all().some((i) => i.id === x.id)), "taken off every page");
    check(S.getState().pages.length === pages + 1 && S.allPages().find((p) => p.id === second)!.doc.items.map((i) => i.id).join() === "own", "an emptied page goes, one with something else stays");
    const [n, q] = await ask("design.add", [{ type: "path", d, edit: { command: "make", values: {} } }, { type: "rect", width: 7, height: 5 }]);
    await ask("design.redraw", n.id, { d, values, parts: [q.id] });
    check((await ask("design.toPages", [[q.id]], ["Roads"])).join() === "Roads" && S.allPages().find((p) => p.name === "Roads")?.doc.items[0]?.id === q.id, "a page can have a name");
    check(S.pageNames(["Roads", "", "Roads"]).join() === `Roads 2,${S.nextPageNames(2)[1]},Roads 3` && await why(() => ask("design.toPages", [[n.id]], ["a", "b"])), "names are made different, one for each page");
    S.joinUndo(full);
    const after = names();
    S.undo(); check(names() === before && doc() === full && [b, c, e].every((x) => there(x.id)), "a change over pages is undone at once"); S.redo(); check(names() === after && there(q.id), "and redone");
    check(await why(() => ask("design.toPages", [])) && await why(() => ask("design.toPages", [[]])) && await why(() => ask("design.toPages", [[n.id], [n.id]])) && await why(() => ask("design.toPages", ["x"])), "pages need objects, each on one");
    S.undo(); S.undo();
  }
  function editable(id?: string) { return !!id && !!madeOf(it(id)); }
  }

  {
  // reading a shape's own curves, and giving shapes new outlines
  const round = "M0 0C0 5 5 10 10 10L20 10L20 0Z", bent = (await ask("design.add", { type: "path", d: round, name: "Bent", x: 7, y: 9 }))[0];
  const curved = (await ask("design.get", bent.id, { curves: true })).path, open = (await ask("design.add", { type: "path", d: "M0 0L5 5C6 6 7 6 8 5" }))[0];
  check(curved === "M7 9C7 14 12 19 17 19L27 19L27 9Z", `curves come as they are (${curved})`);
  check(/^M0 0L5 5C6 6 7 6 8 5$/.test((await ask("design.get", open.id, { curves: true })).path), "of an open one too");
  check(!/C/.test((await ask("design.get", bent.id)).path) && (await why(() => ask("design.get", bent.id, { all: true }))), "without asking, only short lines; and nothing else can be asked");
  const undo = S.getState().doc;
  const redrawn = await ask("design.reshape", [{ id: bent.id, d: curved }, { id: ed.id, d: "M1 1L9 1L9 5Z" }]);
  const now = (id: string) => S.getState().doc.items.find((i) => i.id === id) as any;
  check(redrawn.length === 2 && JSON.stringify(now(bent.id).paths) === JSON.stringify((undo.items.find((i) => i.id === bent.id) as any).paths), "the same outline back changes nothing");
  check(now(ed.id).paths[0].pts.length === 3 && !now(ed.id).made && now(ed.id).layerId === (undo.items.find((i) => i.id === ed.id) as any).layerId, "one that could be edited is a plain shape after it, on its layer");
  S.undo();
  check(S.getState().doc.items === undo.items || JSON.stringify(S.getState().doc.items) === JSON.stringify(undo.items), "and one Undo brings them all back");
  check((await ask("design.get", ed.id)).editable === true && !("editable" in (await ask("design.get", bent.id))), "a plugin can tell which ones can still be edited");
  for (const bad of [[], [{ id: "nope", d: round }], [{ id: bent.id, d: "x" }], [{ id: bent.id, d: "" }], [{ id: bent.id }], [{ id: bent.id, d: round }, { id: bent.id, d: round }], [{ id: bent.id, d: round, layer: "L1" }], "x"]) check(await why(() => ask("design.reshape", bad)), `no reshaping with ${JSON.stringify(bad).slice(0, 60)}`);
  check(/needs the permission/.test((await why(() => G.carryOut(none, "design.reshape", "[]"))) ?? ""), "reshaping needs its permission");
  const oval = { type: "ellipse", x: 10, y: 20, width: 30, height: 30 };
  await ask("design.reshape", [{ id: bent.id, shape: oval }]);
  check(now(bent.id).shape?.type === "ellipse" && now(bent.id).paths[0].nodes.length === 4 && near(itemBox(now(bent.id)).minX, 10) && near(itemBox(now(bent.id)).maxY, 50) && now(bent.id).name === "Bent", "a shape can become one of the shape tool's");
  S.undo();
  {
    const all0 = S.getState().doc.items, at0 = all0.findIndex((i) => i.id === bent.id);
    S.setState({ selection: [bent.id] });
    const l = await ask("design.reshape", [{ id: bent.id, d: round, apart: [oval, { ...oval, type: "rect", height: 9 }] }]), items = S.getState().doc.items as any[], [a, b, c] = items.slice(at0);
    check(l.length === 3 && items.length === all0.length + 2 && a.id === bent.id && b.name === "Circle" && c.name === "Rectangle" && c.shape.h === 9 && a.groupId && a.groupId === b.groupId && b.groupId === c.groupId && b.layerId === a.layerId && b.id !== c.id, "shapes come out of an object, grouped with it");
    check(S.getState().selection.join() === [a.id, b.id, c.id].join(), "and selected with it");
    S.setState({ tool: "node" });
    await ask("design.select", [a.id]);
    const one = S.getState().tool;
    await ask("design.select", [a.id, b.id]);
    check(one === "node" && S.getState().tool === "select", "with the node tool on, several selected bring back the Select tool, so they show");
    S.undo();
    check(S.getState().doc.items.length === all0.length && !(now(bent.id).groupId), "one Undo puts them back");
    for (const apart of [oval, [{ ...oval, width: 0 }], Array(2001).fill(oval)]) check(await why(() => ask("design.reshape", [{ id: bent.id, d: round, apart }])), "not with a wrong list");
  }
  for (const bad of [{ id: bent.id, shape: oval, d: round }, { id: bent.id, shape: { ...oval, type: "path" } }, { id: bent.id, shape: { ...oval, width: 0 } }, { id: bent.id, shape: { ...oval, sides: 2 } }, { id: bent.id, shape: { ...oval, type: "polygon", sides: 40 } }, { id: bent.id, shape: { ...oval, inner: 1 } }, { id: bent.id, shape: { ...oval, base: [] } }, { id: bent.id, shape: { type: "rect" } }])
    check(await why(() => ask("design.reshape", [bad])), `it refuses ${JSON.stringify(bad).slice(0, 90)}`);
  }
  for (const [e, what] of [[{ command: "nope", values: {} }, "a command there isn't"], [{ command: "make" }, "no values"], [{ command: "make", values: [1] }, "a list"], [{ command: "make", values: { a: "x".repeat(200_001) } }, "too much"], [{ command: "make", values: {}, plugin: "x" }, "another plugin's name"], [{ command: "make", values: {}, box: { x: 0 } }, "half a box"]] as [unknown, string][])
    check(await why(() => ask("design.add", { type: "path", d: "M0 0h5", edit: e })), `edit refuses ${what}`);
  for (const m of [null, 5, {}, { plugin: "a", command: "b", values: {}, frame: "x" }, { plugin: "a", command: "b", values: {}, frame: [1, 2, 3] }, { plugin: "a", command: "b", values: null, frame: [] }]) {
    const odd = { ...it(), made: m };
    check(madeOf(odd) === null && !!scaleAbout(translate(odd, 1, 1), 0, 0, 2, 2), `a project's junk is no record (${JSON.stringify(m)})`);
  }

  // ---- its window
  const F = await import("../src/lib/plugins/form");
  const win = (fields: unknown, over = {}) => F.readForm({ title: "T", fields, ...over });
  const all5 = win([{ type: "number", id: "n", label: "N", value: 99.6, max: 50, min: 1, whole: true }, { type: "slider", id: "s", min: 0, max: 1, value: 0.5 }, { type: "check", id: "c", value: 1 }, { type: "choice", id: "o", options: ["a", { value: "b", label: "B" }], value: "zzz" }, { type: "text", id: "t", value: "x\u202Ey" }, { type: "color", id: "k", value: "#ff0000" }, { type: "note", text: "Hi" }]);
  check(JSON.stringify(F.valuesOf(all5.fields)) === '{"n":50,"s":0.5,"c":false,"o":"a","t":"x y","k":"#ff0000"}', `a window's values start within their limits (${JSON.stringify(F.valuesOf(all5.fields))})`);
  const n1 = { type: "number", id: "a" };
  for (const [v, what] of [
    [[], "no fields"], ["x", "fields that aren't a list"], [Array.from({ length: 81 }, (_, i) => ({ ...n1, id: `a${i}` })), "too many fields"], [[n1, n1], "the same id twice"], [[{ ...n1, id: "__proto__" }], "an odd id"],
    [[{ type: "html", id: "a" }], "a kind there isn't"], [[{ ...n1, onclick: "x" }], "a setting there isn't"], [[{ ...n1, min: 5, max: 1 }], "limits the wrong way round"], [[{ ...n1, value: "1" }], "text for a number"],
    [[{ ...n1, step: 0 }], "no step"], [[{ ...n1, unit: "W" }], "a unit there isn't"], [[{ type: "slider", id: "a" }], "a slider without limits"], [[{ type: "choice", id: "a", options: [] }], "a choice of nothing"], [[{ type: "color", id: "a", value: "url(x)" }], "a color that isn't one"],
  ] as [unknown, string][]) check(await why(() => win(v)), `a window refuses ${what}`);
  check(await why(() => win([n1], { title: "" })) && await why(() => win([n1], { html: "<b>" })), "or no title, or other settings");
  check(F.readPreview({ width: 5, height: 5, shapes: [{ d: "M0 0L5 5" }], note: "ok" }).picture?.shapes[0].look === "line", "a picture is read");
  for (const [v, what] of [
    [{ width: 5, height: 5, shapes: [{ d: "url(#x)" }] }, "other text for a path"], [{ width: 5, height: 5, shapes: [{ d: "M0 0", style: "x" }] }, "a style"], [{ width: 5, height: 5, shapes: [{ d: "M0 0", look: "red" }] }, "a look there isn't"],
    [{ width: 0, height: 5, shapes: [] }, "no width"], [{ width: 5, height: 5, shapes: Array(1001).fill({ d: "" }) }, "too many shapes"], [{ width: 5, height: 5, shapes: Array(3).fill({ d: "1".repeat(400000) }) }, "too much detail"], ["<svg/>", "text"],
  ] as [unknown, string][]) check(await why(() => F.readPreview(v)), `a picture refuses ${what}`);
  check(await why(() => ask("ui.form", {})), "the gate itself opens no window");

  check(JSON.stringify(F.valuesOf(all5.fields, { n: 1e9, s: "x", c: true, o: "gone", t: "a\nb", k: "red", z: 1 })) === '{"n":50,"s":0.5,"c":true,"o":"a","t":"a b","k":"#ff0000"}', "saved values that don't fit are put right");
  check(JSON.stringify(F.valuesOf(all5.fields, [])) === JSON.stringify(F.valuesOf(all5.fields)) && F.valuesOf([{ type: "number", id: "constructor", label: "", hint: "", value: 2, min: 0, max: 9, step: 1, unit: "", whole: false }], {}).constructor === (2 as never), "and none from an object's own names");

  {
    const two = [{ type: "number", id: "n", value: 5, min: 1, max: 9 }, { type: "check", id: "c" }], last = { n: 7, c: true }, of = (over: object) => F.valuesOf(F.readForm({ title: "T", fields: two, ...over }, last).fields);
    check(of({ remember: ["n"] }).n === 7 && of({ remember: ["n"] }).c === false && of({}).n === 5, "a window starts with what was chosen last, only for the fields it says");
    check(of({ remember: ["n", "c"], values: { n: 3 } }).n === 3 && of({ remember: ["n", "c"], values: { n: 3 } }).c === true, "but what's being edited goes first");
    for (const [v, what] of [[["x"], "a field that isn't there"], ["n", "a text"], [[5], "a number"]] as [unknown, string][]) check(await why(() => win(two, { remember: v })), `it can't remember ${what}`);
  }
  {
    const pick = { type: "choice", id: "k", options: ["a", "b"] }, tick = { type: "check", id: "c" }, view = { type: "view", id: "v", min: 0.1, max: 4 };
    const f = win([pick, tick, { ...n1, when: { field: "k", is: ["b"] } }, { type: "note", text: "x", when: { field: "c", is: [true] } }]).fields;
    check(!F.showing(f[2], { k: "a" }) && F.showing(f[2], { k: "b" }) && F.showing(f[0], {}) && F.showing(f[3], { c: true }) && !F.showing(f[3], { c: false }), "a field shows only for some choices");
    {
      const note = { type: "note", id: "how", title: "How", steps: ["One", { text: "Two", when: { field: "k", is: ["b"] } }] }, g = win([pick, note], { tabs: [{ label: "A", fields: ["k"] }, { label: "B", fields: ["how"] }] }), h = g.fields[1];
      check(h.type === "note" && h.steps.filter((x) => F.showing(x, { k: "a" })).map((x) => x.text).join() === "One" && h.steps.filter((x) => F.showing(x, { k: "b" })).length === 2, "a note has steps, some only for some choices");
      check(F.tabAt(g, { k: "a" }, 1) === 1 && F.onTab(g, h, 1) && !F.onTab(g, h, 0) && !("how" in F.valuesOf(g.fields)), "a note with an id can be all a tab has, and gives no value");
      for (const [v, what] of [[{ ...note, id: "k" }, "another field's id"], [{ ...note, id: "a b" }, "an odd id"], [{ ...note, steps: [{ text: "x", when: { field: "z", is: ["a"] } }] }, "a step that goes by a field that isn't there"], [{ ...note, steps: Array(31).fill("x") }, "31 steps"], [{ ...note, steps: [{ text: "x", html: "y" }] }, "a step with something else"]] as [unknown, string][]) check(await why(() => win([pick, v])), `a note can't have ${what}`);
    }
    const two = win([pick, tick, { ...n1, when: [{ field: "k", is: ["b"] }, { field: "c", is: [true] }] }]).fields[2];
    check(F.showing(two, { k: "b", c: true }) && !F.showing(two, { k: "b", c: false }) && !F.showing(two, { k: "a", c: true }), "or only when several are so");
    for (const [v, what] of [[{ field: "z", is: ["a"] }, "a field that isn't there"], [{ field: "a", is: ["1"] }, "a number"], [{ field: "k" }, "no values"], [{ field: "k", is: ["a"], not: 1 }, "other settings"], [[{ field: "k", is: ["a"] }, { field: "z", is: ["a"] }], "one of two that isn't there"]] as [unknown, string][]) check(await why(() => win([pick, n1, { type: "text", id: "t", when: v }])), `it can't go by ${what}`);
    const v = win([view]).fields;
    check(JSON.stringify(F.valuesOf(v)) === '{"v":{"x":0,"y":0,"size":1}}' && JSON.stringify(F.valuesOf(v, { v: { x: 2, y: -1, size: 99 } })) === '{"v":{"x":2,"y":-1,"size":4}}' && JSON.stringify(F.valuesOf(v, { v: { x: "2" } })) === '{"v":{"x":0,"y":0,"size":1}}', "a view is read, within its limits");
    {
      const o = [{ value: "1", label: "Red", color: "#ff0000" }, { value: "2", label: "Blue", color: "#0000FF" }], c = { type: "colors", id: "off", options: o }, f = win([c, { ...c, id: "b", value: ["2"] }]).fields;
      check(JSON.stringify(F.valuesOf(f)) === '{"off":[],"b":["2"]}' && JSON.stringify(F.valuesOf(f, { off: ["1", "9"], b: "2" })) === '{"off":["1","9"],"b":["2"]}', "colors to turn off, as a list of those that are off");
      const now = F.withOptions(f[0], F.readPreview({ options: { off: [{ value: "3", label: "Green", color: "#00ff00" }] } }).options.off);
      check(now.type === "colors" && now.options.length === 1 && now.options[0].color === "#00ff00", "a preview gives it new ones");
      for (const [v, w, what] of [[{ ...c, options: ["a"] }, {}, "one without a color"], [{ ...c, options: [{ ...o[0], color: "red" }] }, {}, "a color's name"], [{ ...c, value: "1" }, {}, "a value that's no list"], [c, { remember: ["off"] }, "to remember them"]] as [unknown, object, string][]) check(await why(() => win([v], w)), `it refuses ${what}`);
    }
    const z = F.zoomed({ x: 1, y: 0, size: 1 }, 0.5, { min: 0.1, max: 4 }, 0.5, -0.5);
    check(z.size === 0.5 && z.x === 1.25 && z.y === -0.25 && F.zoomed(z, 0.001, { min: 0.1, max: 4 }).size === 0.1, "zooming keeps the spot under the mouse, and stops at the limits");
    for (const [l, o, what] of [[[view, { ...view, id: "w" }], {}, "two views"], [[view, { type: "brush", id: "b", options: ["a"] }], {}, "a view and a brush"], [[view], { remember: ["v"] }, "to remember a view"], [[{ ...view, min: 2 }], {}, "one that can't show the start"]] as [unknown, object, string][]) check(await why(() => win(l, o)), `a window refuses ${what}`);
    const p = F.readPreview({ width: 9, height: 9, shapes: [], texts: [{ text: "Hi\u202E", x: 1, y: 2, size: 3, bold: true }], rows: [["Height", 5]], options: { k: ["c", { value: "d", label: "D" }] } });
    check(p.texts[0].align === "left" && p.texts[0].bold && !p.texts[0].text.includes("\u202E") && p.rows[0][1] === "5" && p.options.k[1].label === "D", "a preview's words, rows and new options are read");
    for (const [o, what] of [[{ texts: [{ text: "a", x: 0, y: 0 }] }, "words without a size"], [{ texts: Array(101).fill({ text: "a", x: 0, y: 0, size: 1 }) }, "too many words"], [{ options: { k: [] } }, "a choice of nothing"], [{ options: { k: ["a", "a"] } }, "the same option twice"]] as [object, string][]) check(await why(() => F.readPreview(o)), `a preview refuses ${what}`);
  }
  // ---- maps
  {
    const { MAPS } = await import("../src/lib/plugins/maps"), inside = (globalThis as any).__TAURI_INTERNALS__, was = inside.invoke, sent: [string, any][] = [];
    inside.invoke = async (cmd: string, a: any) => { sent.push([cmd, a]); return cmd === "plugin_places" ? [{ name: "X" }] : { data: btoa("abcd"), zoom: 3 }; };
    const area = { west: 1, south: 2, east: 3, north: 4 }, size = { width: 10, height: 10 };
    check((await MAPS["maps.find"](["  "]) as unknown[]).length === 0 && !sent.length, "looking up nothing asks nobody");
    check((await MAPS["maps.find"](["Oslo"]) as unknown[]).length === 1 && sent[0][1].text === "Oslo" && typeof sent[0][1].language === "string", "a place is looked up in the user's language");
    const h = (await MAPS["maps.heights"]([area, size])) as any;
    check(sent.at(-1)![1].asked.source === "mapterhorn" && /Mapterhorn/.test(JSON.stringify(h)) && !JSON.stringify(h).includes(btoa("abcd")), "heights come with where they're from, and their bytes apart");
    check(/OpenStreetMap/.test(JSON.stringify(await MAPS["maps.tiles"]([area]))) && sent.at(-1)![1].asked.zoom === 14, "and so does the map");
    const n = sent.length;
    for (const [m, a, what] of [["find", [5], "a number for a name"], ["find", ["x".repeat(101)], "a long text"], ["heights", [area, { ...size, source: "http://x" }], "a server of its own"], ["heights", [area, { width: 5000, height: 5 }], "too many heights"], ["heights", [{ ...area, east: 0 }, size], "an area inside out"],
      ["heights", [{ ...area, north: 89 }, size], "the pole"], ["heights", [{ ...area, url: "x" }, size], "other settings"], ["tiles", [area, { zoom: 15 }], "too close"], ["tiles", [null], "no area"]] as [string, unknown[], string][]) check(await why(() => MAPS[`maps.${m}`](a)), `maps refuse ${what}`);
    check(sent.length === n, "without asking anyone");
    check(read({ permissions: ["design.read", "maps"] }).permissions.includes("maps"), "maps are a permission");
    inside.invoke = was;
  }
  const again = win([{ type: "number", id: "n", value: 5, min: 1, max: 9 }, { type: "check", id: "c" }], { values: { n: 99, c: true, x: 1 } });
  check(JSON.stringify(F.valuesOf(again.fields)) === '{"n":9,"c":true}', "a window can start with other values, held to its limits");
  check(await why(() => win([n1], { value: {} })), "but not with a setting there isn't");

  const sq = (id: string, layerId: string) => ({ kind: "vector" as const, id, layerId, name: id, groupId: "g1", text: { content: "x" } as never, paths: [{ closed: true, pts: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] }] });
  // ---- pictures and the brush
  {
    const Pi = await import("../src/lib/plugins/pictures"), all = { id: "com.x.all", name: "All", can: () => true, has: () => false }, none = { ...all, can: () => false };
    const real = { ...Pi.pictures }, seen: any[] = [];
    let from: unknown[] = [];
    Pi.pictures.has = (id) => id !== "lost";
    Pi.pictures.read = async (it, size, f) => (from.push(f ?? it.imageId), { width: 2, height: 1, fullWidth: size, fullHeight: 1, pixels: new ArrayBuffer(8) });
    Pi.pictures.write = async (it, p, f) => { seen.push([it?.id, p.width, p.cut, p.bytes.length]); from.push(f ?? it?.imageId); return "new"; };
    const was = doc(), l0 = was.layers[0];
    S.commit({ ...was, items: [...was.items, { kind: "image", id: "pic", layerId: l0.id, name: "Pic", imageId: "old", x: 1, y: 2, w: 30, h: 15, brightness: 0.1, contrast: 0, gamma: 1, invert: true } as never, sq("vec", l0.id) as never] });
    const go = (who: typeof all, method: string, a: unknown[], b: Uint8Array | null = null) => G.carryOut(who, method, JSON.stringify(a), b);
    const got = (await go(all, "design.picture", ["pic"])) as InstanceType<typeof Pi.WithPixels>;
    check(got instanceof Pi.WithPixels && got.value.fullWidth === 1024 && got.value.negative === true && got.pixels.byteLength === 8 && !("pixels" in got.value), "a picture is read, 1024 across if it doesn't say");
    {
      let has = true;
      Pi.pictures.subject = async (_, size, f) => (from.push(f ?? "shown"), has ? { width: size, height: 1, mask: new ArrayBuffer(size) } : null);
      const s = (await go(all, "design.subject", ["pic", { size: 4 }])) as InstanceType<typeof Pi.WithPixels>;
      has = false;
      check(s instanceof Pi.WithPixels && s.value.width === 4 && s.pixels.byteLength === 4 && (await go(all, "design.subject", ["pic"])) === null, "what a picture shows, or null where the computer can't tell");
      check(await why(() => go(none, "design.subject", ["pic"])) && await why(() => go(all, "design.subject", ["vec"])) && await why(() => go(all, "design.subject", ["pic", { size: 5000 }])), "only of a picture, with the permission, at a size there is");
      from = [];
    }
    {
      // a picture 4 × 2 pixels, 40 × 20 mm, cropped to its left half and turned a quarter round its middle
      const read = Pi.pictures.read, set = (over: object) => S.setState({ doc: { ...doc(), items: doc().items.map((i) => (i.id === "pic" ? ({ ...i, x: 10, y: 10, w: 40, h: 20, ...over } as never) : i)) } }), before = doc();
      Pi.pictures.read = async () => ({ width: 4, height: 2, fullWidth: 4, fullHeight: 2, pixels: new Uint8ClampedArray(32).fill(255).buffer });
      const ask2 = async (o: object) => { const r = (await go(all, "design.picture", ["pic", o])) as any; return { at: r.value.corners.map((c: { x: number; y: number }) => `${Math.round(c.x)},${Math.round(c.y)}`).join(" "), see: [...new Uint8Array(r.pixels)].filter((_, i) => i % 4 === 3).join() }; };
      const half = [{ closed: true, pts: [{ x: 10, y: 10 }, { x: 30, y: 10 }, { x: 30, y: 30 }, { x: 10, y: 30 }] }];
      set({ mask: half });
      const a = await ask2({ cropped: true }), b = await ask2({});
      check(a.at === "10,10 50,10 50,30 10,30" && a.see === "255,255,0,0,255,255,0,0" && b.see === Array(8).fill(255).join(), `a picture's corners, and its crop see-through if it asks (${JSON.stringify(a)})`);
      set({ mask: undefined, flipX: true });
      check((await ask2({})).at === "50,10 10,10 10,30 50,30", "mirrored, its left is on the right");
      set({ flipX: false, rotation: 90, mask: [{ closed: true, pts: [{ x: 20, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 20 }, { x: 20, y: 20 }] }] });
      const t = await ask2({ cropped: true });
      check(t.at === "40,0 40,40 20,40 20,0" && t.see === "255,255,0,0,255,255,0,0", `turned, the crop is still where it's seen (${JSON.stringify(t)})`);
      S.setState({ doc: before });
      Pi.pictures.read = read;
      from = [];
    }
    for (const [a, what] of [[["vec"], "a shape"], [["gone"], "one that isn't there"], [["pic", { size: 5000 }], "one too big"], [["pic", { size: 1.5 }], "half pixels"], [["pic", { x: 1 }], "other settings"]] as [unknown[], string][]) check(await why(() => go(all, "design.picture", a)), `it refuses ${what}`);
    check(await why(() => go(none, "design.picture", ["pic"])) && await why(() => go(none, "design.setPicture", ["pic", { width: 1, height: 1, cut: true }], new Uint8Array(1))), "each needs its permission");
    await go(all, "design.setPicture", ["pic", { width: 2, height: 2, cut: true }], new Uint8Array(4));
    const now = doc().items.find((i) => i.id === "pic") as any;
    check(now.imageId === "new" && now.w === 30 && now.brightness === 0.1 && seen[0].join() === "pic,2,true,4", "a picture is changed in its place, with its adjustments");
    S.undo();
    check((doc().items.find((i) => i.id === "pic") as any).imageId === "old", "and Undo brings the old one back");
    // one the user can change again: the picture it began with stays, whatever is done to it
    {
      const mine = { ...all, has: (c: string) => c === "cut" }, one = { width: 1, height: 1, cut: true }, px = () => new Uint8Array(1), at = () => doc().items.find((i) => i.id === "pic") as any;
      check((await go(mine, "design.setPicture", ["pic", { ...one, edit: { command: "cut", values: { a: 1 } } }], px()) as any).editable === true && at().made.from === "old" && at().made.plugin === "com.x.all" && at().imageId === "new", "a picture can be changed again later");
      S.undo();
      check(at().imageId === "old" && !at().made, "in one step for Undo");
      S.redo();
      check(picturesOf({ kind: "image", imageId: "cut", whole: { imageId: "all", made: { plugin: "p", command: "c", values: {}, from: "first" } } }).join() === "cut,all,first", "and the whole one it was cropped from");
      check(picturesOf(at()).join() === "new,old" && picturesOf({ kind: "vector" }).length === 0 && picturesOf({ kind: "image", imageId: "a", made: { from: 5 } }).join() === "a", "a project takes both pictures along");
      from = [];
      const again = (await go(mine, "design.picture", ["pic", { original: true }])) as any;
      check(again.value.values.a === 1 && !("values" in ((await go(mine, "design.picture", ["pic"])) as any).value) && from.join() === "old,new", "its plugin gets the original and what was chosen, if it asks");
      check(!("values" in ((await go({ ...mine, id: "com.x.other" }, "design.picture", ["pic", { original: true }])) as any).value) && from[2] === "new", "another plugin doesn't");
      await go(mine, "design.setPicture", ["pic", { ...one, edit: { command: "cut", values: { a: 2 } } }], px());
      check(at().made.from === "old" && at().made.values.a === 2 && from[3] === "old", "and changing it cuts the original");
      for (const [e, what] of [[{ command: "gone", values: {} }, "a command there isn't"], [{ command: "cut" }, "no values"], [{ command: "cut", values: {}, box: {} }, "a box"], [{ command: "cut", values: { a: "x".repeat(200001) } }, "too much"]] as [object, string][]) check(await why(() => go(mine, "design.setPicture", ["pic", { ...one, edit: e }], px())), `it refuses ${what}`);
      S.setState({ doc: { ...doc(), items: doc().items.map((i) => (i.id === "pic" ? { ...i, made: { ...at().made, from: "lost" } } : i)) as never } });
      check(!("values" in ((await go(mine, "design.picture", ["pic", { original: true }])) as any).value) && from[4] === "new", "without the original it's a plain picture");
      await go(mine, "design.setPicture", ["pic", one], px());
      check(!at().made, "and a plain change makes it one for good");
    }
    for (const [a, b, what] of [[{ width: 2, height: 2, cut: true }, new Uint8Array(3), "too few bytes"], [{ width: 2, height: 2, cut: false }, new Uint8Array(4), "one byte for a color"], [{ width: 2, height: 2, cut: true }, null, "no bytes"], [{ width: 0, height: 2, cut: true }, new Uint8Array(0), "no width"], [{ width: 4096, height: 1, cut: true }, new Uint8Array(4096), "one too wide"]] as [object, Uint8Array | null, string][])
      check(await why(() => go(all, "design.setPicture", ["pic", a], b)), `a new picture is refused: ${what}`);
    seen.length = 0;
    S.setState({ doc: { ...doc(), layers: doc().layers.map((l) => (l.id === l0.id ? { ...l, locked: true } : l)) } });
    check(await why(() => go(all, "design.setPicture", ["pic", { width: 1, height: 1, cut: true }], new Uint8Array(1))) && !seen.length, "or on a locked layer");
    S.setState({ doc: was, selection: [] });
    // a new one
    {
      const px = () => new Uint8Array(4 * 200), two = { width: 20, height: 10 }, items = () => doc().items.length, n = items();
      const add = (p: unknown, v: unknown, b: Uint8Array | null = px(), who = all) => go(who, "design.addPicture", [p, v], b);
      const a = (await add(two, { x: 50, y: 40, anchor: "center", width: 60, name: "Card" })) as any, it = doc().items.at(-1) as any;
      check(items() === n + 1 && a.kind === "image" && a.name === "Card" && [it.x, it.y, it.w, it.h].join() === "20,25,60,30" && !it.invert && it.gamma === 1, "a new picture goes where it should, in proportion");
      check(doc().layers.find((l) => l.id === it.layerId)?.mode === "image", "on a layer for pictures");
      const b = (await add(two, null)) as any;
      check(Math.abs(b.box.width - 2) < 1e-9 && Math.abs(b.box.height - 1) < 1e-9, "a tenth of a mm for each pixel, if it doesn't say");
      const m = items();
      for (const [p, v, d, what] of [[two, {}, new Uint8Array(5), "too few bytes"], [two, {}, null, "no bytes"], [{ width: 4096, height: 1 }, {}, px(), "one too wide"], [two, { width: 0 }, px(), "no width"], [two, { layer: "gone" }, px(), "a layer that isn't there"],
        [two, { layer: doc().layers.find((l) => l.mode !== "image")!.id }, px(), "a layer for shapes"], [two, { edit: {} }, px(), "other settings"]] as [unknown, unknown, Uint8Array | null, string][]) check(await why(() => add(p, v, d)), `it refuses ${what}`);
      check(await why(() => add(two, {}, px(), none)) && items() === m, "or without the permission");
      S.setState({ doc: was, selection: [] });
    }
    // a crystal: a job of its own
    {
      const C = await import("../src/lib/crystal"), id = "com.x.c", mine = { id, name: "C", can: () => true, has: (c: string) => c === "open" } as never;
      let made = 0;
      Object.assign(Pi.pictures, { crystal: async () => ({ imageId: `cr${++made}`, layers: 7 }) });
      const dots = () => new Uint8Array(6 * 5), glass = { shape: "block", width: 50, depth: 40, height: 80, index: 1.54 }, crystals = () => doc().items.filter(C.isCrystal);
      const set = (v: object, b: Uint8Array | null = dots()) => go(mine, "design.setCrystal", [v], b) as Promise<any>;
      const machineWas = S.getState().machine;
      S.setState({ machine: { ...machineWas, bedW: 100, bedH: 100 } as never });
      const at = S.getState().pageId, pages = S.allPages().length;
      const a = await set({ ...glass, name: "Knot", edit: { command: "open", values: { n: 1 } } });
      check(S.allPages().length === pages + 1 && S.getState().pageId !== at && doc().items.length === 1 && doc().layers.length === 1 && doc().layers[0].mode === "inner", "a crystal gets a page of its own beside other objects");
      const it = crystals()[0], m = S.getState().machine;
      check(it.w === 50 && it.h === 40 && it.crystal.dots === 5 && it.crystal.layers === 7 && a.editable === true && Math.abs(it.x + 25 - (m?.bedW ?? 100) / 2) < 1e-9, "as big as its base, in the middle, and it can be edited");
      const l = doc().layers[0];
      check(l.dotTime === 200 && l.pulseNs === 180 && l.powerMax === 35 && l.speed === 1200 && l.frequencyKhz === 100 && !l.subs?.length, "with its own settings");
      // another laser: it stays under the lens, in the middle of a bed of any size, and so does what's beside it
      {
        const c = () => crystals()[0], mid = () => [c().x + 25, c().y + 20], was = S.getState().machine!, doc0 = doc();
        const laser = (w: number, h: number) => S.setState({ machine: { ...was, bedW: w, bedH: h } });
        S.setState({ doc: { ...doc0, items: doc0.items.map((i) => ({ ...i, x: (i as { x: number }).x + 3 }) as never) } });
        laser(1000, 600);
        check(Math.abs(mid()[0] - 503) < 1e-9 && Math.abs(mid()[1] - 300) < 1e-9, "a crystal follows the lens to a laser with another bed", mid());
        laser(200, 200);
        check(Math.abs(mid()[0] - 103) < 1e-9 && Math.abs(mid()[1] - 100) < 1e-9, "and to the next", mid());
        const same = doc();
        S.setState({ machine: { ...S.getState().machine! } });
        check(doc() === same, "nothing changes on one as big");
        // from before it said where it was placed
        S.setState({ doc: { ...same, items: same.items.map((i) => ({ ...i, crystalBed: undefined, x: 700, y: 500 }) as never) } });
        check(mid().join() === "100,100", "one off the work area goes to the middle", mid());
        // no laser: the area is 400 mm, and one placed when it was taken for 100 is brought back (the user, 2026-12-31)
        S.setState({ machine: null });
        const free = doc();
        S.setState({ doc: { ...free, items: free.items.map((i) => ({ ...i, crystalBed: [100, 100], x: 25, y: 30 }) as never) } });
        check(mid().join() === "200,200", "one off the area comes back with no laser too", mid());
        const there = doc();
        S.setState({ doc: { ...there, items: there.items.map((i) => ({ ...i, x: 5 }) as never) } });
        check(crystals()[0].x === 5, "but it can be put anywhere");
        S.setState({ doc: { ...free, items: [] }, tool: "node" as never, flatView: true });
        await set({ ...glass });
        check(mid().join() === "200,200" && S.getState().tool === "select" && !S.getState().flatView, "a new one with no laser is in the middle, and shows in 3D", mid());
        S.setState({ machine: was });
        S.setState({ doc: doc0 });
      }
      // it moves, but keeps its size, and nothing joins it
      const as = (o: object) => S.commit({ ...doc(), items: doc().items.map((i) => ({ ...i, ...o }) as never) });
      as({ x: 5, y: 6, rotation: 10 });
      check(crystals()[0].x === 5, "it can be moved and turned");
      as({ x: 0, w: 100, h: 80 });
      check(crystals()[0].w === 50 && crystals()[0].h === 40 && crystals()[0].x === 25, "scaling leaves its size, about its middle");
      for (const [o, what] of [[{ imageId: "z" }, "another image"], [{ skew: 0.2 }, "a skew"], [{ invert: true }, "an adjustment"], [{ mask: [{ pts: [], closed: true }] }, "a crop"]] as const) { as(o); check(!(Object.keys(o)[0] === "imageId" ? crystals()[0].imageId === "z" : JSON.stringify((crystals()[0] as any)[Object.keys(o)[0]]) === JSON.stringify(Object.values(o)[0])), `it refuses ${what}`); }
      const tool = { ...l, id: "tl", name: "Tool", mode: "tool" as const, color: "#123456" }, line = { ...l, id: "ln", name: "Line", mode: "line" as const, color: "#654321" };
      S.commit({ ...doc(), layers: [...doc().layers, line], items: [...doc().items, sq("extra", "ln")] as never });
      check(doc().items.length === 1, "nothing that's engraved joins it");
      S.commit({ ...doc(), layers: [...doc().layers, tool], items: [...doc().items, sq("jig", "tl")] as never });
      check(doc().items.length === 2, "but a jig on a Tool layer does");
      check(C.suits(crystals()[0], "inner") && !C.suits(crystals()[0], "image") && !C.suits({ kind: "vector" } as never, "inner") && !C.suits({ kind: "image" } as never, "inner"), "only a crystal goes on its layer");
      check(C.innerJob(doc()) && !C.innerJob({ ...doc(), layers: doc().layers.map((x) => ({ ...x, enabled: false })) }), "a job with it is known, unless its output is off");
      // changed again, where it is
      const x0 = crystals()[0].x + 25, y0 = crystals()[0].y + 20;
      await set({ ...glass, id: it.id, shape: "cylinder", width: 30, depth: 30, edit: { command: "open", values: { n: 2 } } });
      const n = crystals()[0] as any;
      check(crystals().length === 1 && n.id === it.id && n.name === "Knot" && n.w === 30 && n.crystal.shape === "cylinder" && n.made.values.n === 2 && n.x + 15 === x0 && n.y + 15 === y0, "changing it leaves it where it is");
      check(await why(() => go(mine, "design.setPicture", [it.id, { width: 1, height: 1 }], new Uint8Array(4))), "its image isn't one to change");
      for (const [v, b, what] of [[{ ...glass, index: 0.5 }, dots(), "an index below 1"], [{ ...glass, shape: "cone" }, dots(), "another shape"], [glass, new Uint8Array(5), "half a dot"], [glass, new Uint8Array(0), "no dots"], [glass, null, "no bytes"], [{ ...glass, id: "jig" }, dots(), "an object that isn't one"]] as [object, Uint8Array | null, string][])
        check(await why(() => set(v, b)), `it refuses ${what}`);
      check(await why(() => go(none, "design.setCrystal", [glass], dots())), "or without the permission");
      // an empty page is used as it is
      S.commit({ ...doc(), items: [] });
      const p = S.allPages().length;
      await set(glass);
      check(S.allPages().length === p && crystals().length === 1 && doc().layers.length === 1, "on an empty page it needs no other");
      S.switchPage(at);
    }
    Object.assign(Pi.pictures, real);

    const brush = { type: "brush", id: "b", options: ["keep", { value: "away", label: "Away" }] }, stroke = { kind: "away", size: 10, points: [1, 2, 3, 4] };
    const f = win([brush]).fields[0] as any;
    check(f.size === 40 && f.value.length === 0 && f.options[1].label === "Away", "a brush is read");
    check(JSON.stringify(F.valuesOf([f], { b: [stroke] }).b) === JSON.stringify([stroke]) && (F.valuesOf([f], { b: [{ ...stroke, kind: "x" }] }).b as unknown[]).length === 0, "strokes are kept if they're right");
    for (const [v, what] of [[[brush, { ...brush, id: "c" }], "two brushes"], [[{ ...brush, options: [] }], "one without kinds"], [[{ ...brush, size: 9999 }], "one too wide"], [[{ ...brush, value: [{ ...stroke, points: [1] }] }], "half a point"]] as [unknown, string][]) check(await why(() => win(v)), `a window refuses ${what}`);
    check(await why(() => F.readFields([brush])) && await why(() => F.readFields([brush], true)), "a brush is only for windows");
    check(F.withStroke([], stroke).length === 1 && F.withStroke(Array(500).fill(stroke), stroke).length === 500, "there are only so many strokes");
    check(F.readForm({ title: "x", fields: [{ type: "check", id: "a", label: "A" }], also: "Save…" }).also === "Save…" && (await why(() => F.readForm({ title: "x", fields: [{ type: "check", id: "also", label: "A" }], also: "Save…" }))), "a window can have a second button");
    const im = F.readPreview({ image: { width: 1, height: 2 }, note: "x" }, new Uint8Array(8));
    check(im.image?.pixels.length === 8 && im.picture === null, "a window's picture of pixels is read");
    check(await why(() => F.readPreview({ image: { width: 1, height: 2 } }, new Uint8Array(4))) && await why(() => F.readPreview({ image: { width: 1, height: 1 } })), "not with other sizes, or without pixels");
  }

  // ---- layers' shapes
  const Lay = await import("../src/lib/plugins/layerShapes");
  const lay = (id: string, over: object) => ({ ...doc().layers[0], id, name: id, enabled: true, mode: "line" as const, plugins: undefined, ...over }) as never;
  const on = { plugins: { "com.x.wave": { on: true, name: "Wave", values: {} } } };
  const d = (layers: never[], items: object[]) => ({ layers, items }) as never;
  const plainDoc = d([lay("a", {})], [sq("1", "a")]);
  check((await Lay.withPluginShapes(plainDoc)) === plainDoc, "a design without plugins is left as it is");
  check(/Wave.*isn't installed/.test((await why(() => Lay.withPluginShapes(d([lay("a", on)], [sq("1", "a")])))) ?? ""), "a job with a plugin that isn't there isn't made");
  for (const [over, what] of [[{ ...on, enabled: false }, "off"], [{ ...on, mode: "image" }, "for pictures"], [{ ...on, guide: true }, "only traced by Frame"], [{ plugins: { "com.x.wave": { on: false } } }, "with it switched off"], [{ plugins: "x" }, "with junk"], [{ plugins: { a: null } }, "with an empty one"]] as [object, string][])
    check((await why(() => Lay.withPluginShapes(d([lay("a", over)], [sq("1", "a")])))) === null, `a layer ${what} doesn't need it`);
  const from = [sq("1", "a"), sq("2", "a")] as never;
  const shaped = G.readShapes([{ id: "1", d: "M0 0L5 5" }, { id: "1", d: "M1 1L5 5" }], from);
  check(shaped.length === 2 && shaped[0].id === "1" && shaped[1].id === "1~p1" && shaped[0].groupId === "g1" && !shaped[0].text && shaped[0].layerId === "a", "new shapes take the place of the one they're from");
  check(G.readShapes([], from).length === 0, "or of nothing");
  for (const [v, what] of [["x", "text"], [null, "nothing at all"], [[{ id: "9", d: "M0 0L1 1" }], "a shape of another layer"], [[{ id: "1", d: "M0 0L1e9 1" }], "one too far out"], [[{ id: "1", d: "M0 0L1 1", speed: 9 }], "a speed"], [[{ id: "1" }], "one without a path"], [Array(50001).fill({}), "too many"]] as [unknown, string][])
    check(await why(() => G.readShapes(v, from)), `new shapes refuse ${what}`);

  // ---- the events
  const told: [string, any, string | null][] = [];
  const names = () => told.splice(0).map((x) => x[0] + (x[2] ? ` by ${x[2]}` : "")).join(" ");
  let noLaser = "";
  const w = watch((n, d, by) => { told.push([n, JSON.parse(JSON.stringify(d ?? null)), by]); if (!(d as any)?.laser?.id || !(d as any).laser.type) noLaser += n + " "; });
  w.flush(null);
  check(names() === "", "what was there before isn't told");
  await ask("design.add", [{ type: "rect", width: 5, height: 5 }]);
  w.flush("com.x.all");
  let n = names();
  check(n === "design.changed by com.x.all selection.changed by com.x.all", `a plugin's own change is marked as its own (${n})`);
  S.setState({ selection: [] });
  await new Promise((r) => setTimeout(r, 260));
  check((n = names()) === "selection.changed", `the user's is told a moment later (${n})`);
  S.setState({ connected: true });
  S.setState({ progress: { running: true, elapsedS: 0, estimateS: 9 } as never });
  S.setState({ paused: true }); S.setState({ paused: false });
  check((n = names()) === "laser.connected job.started job.paused job.resumed", `the laser's are told at once (${n})`);
  const doing = async () => ((await ask("laser.current")) as { state: string | null }).state, says = (state: string) => S.setState({ status: { state, x: 1, y: 2 } as never });
  check((await doing()) === null, "a laser that hasn't said what it's doing");
  says("Idle"); says("Idle"); says("Run");
  check((await doing()) === "Run" && ((await ask("laser.list")) as { id: string; state: unknown }[]).every((l) => l.state === (l.id === laser.id ? "Run" : null)), "what the laser is doing");
  check(told.map((x) => `${x[0]} ${x[1].laser.state}`).join() === "laser.state Idle,laser.state Run", "is told each time it changes, and only then");
  names();
  S.setState({ connected: false, status: null });
  check((await doing()) === null && (n = names()) === "laser.disconnected laser.state", `and gone with the laser (${n})`);
  S.setState({ connected: true }); names();
  S.setState({ connected: false, progress: null, machines: [laser, { ...laser, id: "m2", name: "Second" }], units: S.getState().units === "mm" ? "in" : "mm" });
  w.flush(null);
  check((n = names()) === "laser.disconnected laser.added units.changed", `a new laser and the units (${n})`);
  S.setState({ dirty: true }); w.flush(null); names();
  S.setState({ dirty: false }); w.flush(null);
  check((n = names()) === "project.saved", `saving (${n})`);
  const l2 = doc().layers.map((l, i) => (i ? l : { ...l, name: "Renamed" }));
  S.setState({ doc: { ...doc(), layers: l2 } }); w.flush(null);
  check((n = names()) === "layer.changed", `a layer's change (${n})`);
  S.setState({ machines: [laser] }); w.flush(null);
  check(told.at(-1)?.[1].laser.name === "Second", "a removed laser is named in full"); told.length = 0;
  // a tab that closes with its laser connected: the laser went with it
  const first = S.getState().tabId;
  S.addTab(S.freshTab(laser, "serial", "COM1"));
  S.setState({ connected: true }); w.flush(null); names();
  S.removeTab(S.getState().tabId); w.flush(null);
  check((n = names()) === "laser.disconnected tab.closed tab.activated" && S.getState().tabId === first, `closing a tab disconnects its laser (${n})`);
  check(noLaser === "", `every event says which laser it's about (${noLaser})`);
  w.stop();
  S.setState({ selection: [items()[0].id] });
  await new Promise((r) => setTimeout(r, 260));
  check(names() === "", "nothing more after it's stopped");
}
