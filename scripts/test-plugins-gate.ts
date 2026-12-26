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
  Object.assign(globalThis, { window: Object.assign(globalThis, { __TAURI_INTERNALS__: { invoke: async () => null, transformCallback: () => 1, metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } } } }) });
  const { cleanIcon } = await import("../src/lib/plugins/icon");
  const { readManifest, readPackage } = await import("../src/lib/plugins/manifest");
  const G = await import("../src/lib/plugins/gate");
  const { watch } = await import("../src/lib/plugins/events");
  const S = await import("../src/lib/store");
  const why = async (f: () => unknown) => { try { await f(); return null; } catch (e) { return e instanceof Error ? e.message : String(e); } };

  // ---- the manifest
  const good = { id: "com.example.jigsaw", name: "Jigsaw", version: "1.0.0", api: 1, publisher: "Me", main: "main.js", permissions: ["design.read"], activate: ["event:design.changed"], contributes: { commands: [{ id: "go", title: "Go" }], menus: [{ menu: "tools", command: "go" }], toolbar: [{ bar: "plugins", command: "go" }] } };
  const read = (over: object) => readManifest(JSON.stringify({ ...good, ...over }), () => null);
  check(read({}).commands[0].title === "Go" && read({}).events[0] === "design.changed", "a proper manifest is read");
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
    [{ permissions: ["design.read", "job.shapes"], contributes: { layer: { fields: [{ type: "button", id: "b" }] } } }, "a button in a layer"], [{ contributes: { menus: [{ menu: "laser", command: "go" }] } }, "a menu it can't have"],
    [{ contributes: { menus: [{ menu: "tools", command: "go" }] } }, "a command there isn't"], [{ network: ["x"] }, "a setting there isn't"],
    [{ contributes: { commands: [{ id: "go", title: "Go", icon: "x.svg" }] } }, "an icon that isn't there"],
  ];
  for (const [over, what] of refused) check(await why(() => read(over)), `refused: ${what}`);
  check(read({ name: "Jig\u202Esaw\n x" }).name === "Jig saw x", "text to show has no hidden characters");

  // ---- the package
  const js = "console.log(1)";
  const p = await readPackage(zip({ "plugin.json": JSON.stringify(good), "main.js": js }));
  check(p.source === js && p.manifest.id === good.id, "a package is read");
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
    S.undo();
    check(S.getState().doc.items.length === all0.length && !(now(bent.id).groupId), "one Undo puts them back");
    for (const apart of [oval, [{ ...oval, width: 0 }], Array(2001).fill(oval)]) check(await why(() => ask("design.reshape", [{ id: bent.id, d: round, apart }])), "not with a wrong list");
  }
  for (const bad of [{ id: bent.id, shape: oval, d: round }, { id: bent.id, shape: { ...oval, type: "path" } }, { id: bent.id, shape: { ...oval, width: 0 } }, { id: bent.id, shape: { ...oval, sides: 2 } }, { id: bent.id, shape: { ...oval, type: "polygon", sides: 40 } }, { id: bent.id, shape: { ...oval, inner: 1 } }, { id: bent.id, shape: { ...oval, base: [] } }, { id: bent.id, shape: { type: "rect" } }])
    check(await why(() => ask("design.reshape", [bad])), `it refuses ${JSON.stringify(bad).slice(0, 90)}`);
  }
  for (const [e, what] of [[{ command: "nope", values: {} }, "a command there isn't"], [{ command: "make" }, "no values"], [{ command: "make", values: [1] }, "a list"], [{ command: "make", values: { a: "x".repeat(20001) } }, "too much"], [{ command: "make", values: {}, plugin: "x" }, "another plugin's name"], [{ command: "make", values: {}, box: { x: 0 } }, "half a box"]] as [unknown, string][])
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
    [[], "no fields"], ["x", "fields that aren't a list"], [Array.from({ length: 41 }, (_, i) => ({ ...n1, id: `a${i}` })), "too many fields"], [[n1, n1], "the same id twice"], [[{ ...n1, id: "__proto__" }], "an odd id"],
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

  const again = win([{ type: "number", id: "n", value: 5, min: 1, max: 9 }, { type: "check", id: "c" }], { values: { n: 99, c: true, x: 1 } });
  check(JSON.stringify(F.valuesOf(again.fields)) === '{"n":9,"c":true}', "a window can start with other values, held to its limits");
  check(await why(() => win([n1], { value: {} })), "but not with a setting there isn't");

  const sq = (id: string, layerId: string) => ({ kind: "vector" as const, id, layerId, name: id, groupId: "g1", text: { content: "x" } as never, paths: [{ closed: true, pts: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] }] });
  // ---- pictures and the brush
  {
    const Pi = await import("../src/lib/plugins/pictures"), all = { id: "com.x.all", name: "All", can: () => true, has: () => false }, none = { ...all, can: () => false };
    const real = { ...Pi.pictures }, seen: any[] = [];
    Pi.pictures.read = async (_it, size) => ({ width: 2, height: 1, fullWidth: size, fullHeight: 1, pixels: new ArrayBuffer(8) });
    Pi.pictures.write = async (it, p) => { seen.push([it.id, p.width, p.cut, p.bytes.length]); return "new"; };
    const was = doc(), l0 = was.layers[0];
    S.commit({ ...was, items: [...was.items, { kind: "image", id: "pic", layerId: l0.id, name: "Pic", imageId: "old", x: 1, y: 2, w: 30, h: 15, brightness: 0.1, contrast: 0, gamma: 1, invert: true } as never, sq("vec", l0.id) as never] });
    const go = (who: typeof all, method: string, a: unknown[], b: Uint8Array | null = null) => G.carryOut(who, method, JSON.stringify(a), b);
    const got = (await go(all, "design.picture", ["pic"])) as InstanceType<typeof Pi.WithPixels>;
    check(got instanceof Pi.WithPixels && got.value.fullWidth === 1024 && got.value.negative === true && got.pixels.byteLength === 8 && !("pixels" in got.value), "a picture is read, 1024 across if it doesn't say");
    for (const [a, what] of [[["vec"], "a shape"], [["gone"], "one that isn't there"], [["pic", { size: 5000 }], "one too big"], [["pic", { size: 1.5 }], "half pixels"], [["pic", { x: 1 }], "other settings"]] as [unknown[], string][]) check(await why(() => go(all, "design.picture", a)), `it refuses ${what}`);
    check(await why(() => go(none, "design.picture", ["pic"])) && await why(() => go(none, "design.setPicture", ["pic", { width: 1, height: 1, cut: true }], new Uint8Array(1))), "each needs its permission");
    await go(all, "design.setPicture", ["pic", { width: 2, height: 2, cut: true }], new Uint8Array(4));
    const now = doc().items.find((i) => i.id === "pic") as any;
    check(now.imageId === "new" && now.w === 30 && now.brightness === 0.1 && seen[0].join() === "pic,2,true,4", "a picture is changed in its place, with its adjustments");
    S.undo();
    check((doc().items.find((i) => i.id === "pic") as any).imageId === "old", "and Undo brings the old one back");
    for (const [a, b, what] of [[{ width: 2, height: 2, cut: true }, new Uint8Array(3), "too few bytes"], [{ width: 2, height: 2, cut: false }, new Uint8Array(4), "one byte for a color"], [{ width: 2, height: 2, cut: true }, null, "no bytes"], [{ width: 0, height: 2, cut: true }, new Uint8Array(0), "no width"], [{ width: 4096, height: 1, cut: true }, new Uint8Array(4096), "one too wide"]] as [object, Uint8Array | null, string][])
      check(await why(() => go(all, "design.setPicture", ["pic", a], b)), `a new picture is refused: ${what}`);
    S.setState({ doc: { ...doc(), layers: doc().layers.map((l) => (l.id === l0.id ? { ...l, locked: true } : l)) } });
    check(await why(() => go(all, "design.setPicture", ["pic", { width: 1, height: 1, cut: true }], new Uint8Array(1))) && seen.length === 1, "or on a locked layer");
    S.setState({ doc: was, selection: [] });
    Object.assign(Pi.pictures, real);

    const brush = { type: "brush", id: "b", options: ["keep", { value: "away", label: "Away" }] }, stroke = { kind: "away", size: 10, points: [1, 2, 3, 4] };
    const f = win([brush]).fields[0] as any;
    check(f.size === 40 && f.value.length === 0 && f.options[1].label === "Away", "a brush is read");
    check(JSON.stringify(F.valuesOf([f], { b: [stroke] }).b) === JSON.stringify([stroke]) && (F.valuesOf([f], { b: [{ ...stroke, kind: "x" }] }).b as unknown[]).length === 0, "strokes are kept if they're right");
    for (const [v, what] of [[[brush, { ...brush, id: "c" }], "two brushes"], [[{ ...brush, options: [] }], "one without kinds"], [[{ ...brush, size: 9999 }], "one too wide"], [[{ ...brush, value: [{ ...stroke, points: [1] }] }], "half a point"]] as [unknown, string][]) check(await why(() => win(v)), `a window refuses ${what}`);
    check(await why(() => F.readFields([brush])) && await why(() => F.readFields([brush], true)), "a brush is only for windows");
    check(F.withStroke([], stroke).length === 1 && F.withStroke(Array(500).fill(stroke), stroke).length === 500, "there are only so many strokes");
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
  check(noLaser === "", `every event says which laser it's about (${noLaser})`);
  w.stop();
  S.setState({ selection: [items()[0].id] });
  await new Promise((r) => setTimeout(r, 260));
  check(names() === "", "nothing more after it's stopped");
}
