// Checks sizes, rules and parameters on shapes from the page's side, with the real engine (the example `sketch` of
// crates/core): giving sides a parameter, what follows it, what may not change them, copies, Undo and other pages.
// Run with `npm run test-sizes`.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const engine = spawn("target/debug/examples/sketch");
const waiting: ((l: string) => void)[] = [];
createInterface({ input: engine.stdout }).on("line", (l) => waiting.shift()?.(l));
const invoke = async (cmd: string, a: any) => {
  if (cmd !== "sketch" && cmd !== "boolean_op") return null;
  const l = await new Promise<string>((r) => { waiting.push(r); engine.stdin.write(`${JSON.stringify(cmd === "sketch" ? a.ask : { op: a.op, items: a.items, groups: a.groups ?? [] })}\n`); });
  const v = JSON.parse(l);
  if (v.error) throw v.error;
  return v;
};
Object.assign(globalThis, {
  window: Object.assign(globalThis, {
    addEventListener: () => {},
    __TAURI_INTERNALS__: { invoke, transformCallback: () => 1, metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } } },
  }),
});

let failed = 0, checks = 0;
function check(ok: unknown, what: string, got?: unknown) {
  checks++;
  if (!ok) { failed++; console.error(`✗ ${what}${got === undefined ? "" : ` (${JSON.stringify(got)})`}`); }
}

(async () => {
  const S = await import("../src/lib/store");
  const Z = await import("../src/lib/sizes");
  const { settled } = await import("../src/lib/settle");
  const G = await import("../src/lib/geom");
  const C = await import("../src/lib/corners");
  const K = await import("../src/lib/sketch");
  const A = await import("../src/lib/actions/shapes");
  const B = await import("../src/lib/actions/arrange");
  const N = await import("../src/lib/actions/nodes");
  const rulesOn = (id: string, other: string) => K.rulesOf(doc().items).some((p) => p.on.some((o) => o[0] === id) && p.on.some((o) => o[0] === other));
  const { getState, setState, commit, undo, redo, preview, pushHistory } = S;
  const rect = (id: string, x: number, y: number, w: number, h: number, more = {}): any => { const shape = { type: "rect", x, y, w, h, rotation: 0, radius: 0, sides: 4, inner: 0.5, ...more }; return { kind: "vector", id, layerId: "L1", name: id, shape, paths: G.shapePaths(shape as any) }; };
  const circle = (id: string, cx: number, cy: number, r: number): any => rect(id, cx - r, cy - r, 2 * r, 2 * r, { type: "ellipse" });
  const doc = () => getState().doc, it = (id: string) => doc().items.find((i) => i.id === id) as any;
  const box = (id: string) => { const b = G.itemBox(it(id)); return [b.minX, b.minY, b.maxX - b.minX, b.maxY - b.minY].map((v) => +v.toFixed(3)); };
  const is = (id: string, want: number[], what: string) => check(box(id).every((v, i) => Math.abs(v - want[i]) < 0.02), what, box(id));
  const reset = (items: any[]) => { Z.clearSizes(); setState({ doc: { layers: [S.makeLayer(0, { id: "L1" }), S.makeLayer(1, { id: "L2" })], items } as any, selection: [], units: "mm", toast: null } as any); };
  // sides of a rectangle as drawn: 0 top, 1 right, 2 bottom, 3 left
  const pick = (at: [number, number][]) => { Z.clearSizes(); at.forEach(([x, y], i) => Z.pickSize({ x, y }, 0.5, i > 0)); return Z.sizeState().picks.map((p) => p.join(" ")); };
  const wait = async () => { for (let i = 0; i < 8; i++) { await settled(); await new Promise((r) => setTimeout(r, 2)); } };
  const move = async (id: string, f: (i: any) => any) => { commit({ ...doc(), items: doc().items.map((i) => (i.id === id ? f(i) : i)) }); await wait(); };

  // the workflow asked for: a parameter first, then the sides it's for
  reset([rect("a", 10, 10, 50, 30)]);
  check((await Z.setParams([{ name: "Length", value: "80" }])) === "", "a parameter is added");
  check(pick([[35, 10]]).join() === "a l 0", "a click on a side picks it", Z.sizeState().picks);
  check(await Z.typeSize("Length"), "the side takes it", Z.sizeState());
  is("a", [10, 10, 80, 30], "the rectangle is 80 wide, and still one");
  check(Z.sizeState().picks.length === 0, "the picks are let go");
  await Z.setParams([{ name: "Length", value: "60" }]);
  is("a", [10, 10, 60, 30], "it follows the parameter");
  undo();
  is("a", [10, 10, 80, 30], "Undo takes that back");
  redo();
  is("a", [10, 10, 60, 30], "and Redo does it again");

  // several sides at once: also the opposite one, which follows by itself
  reset([rect("a", 0, 0, 50, 30)]);
  pick([[25, 0], [25, 30], [50, 15]]);
  check(Z.sizeState().picks.length === 3, "Shift-click picks several");
  const before = doc();
  check(await Z.typeSize("Length = 40"), "a name with a value adds the parameter and uses it", Z.sizeState());
  is("a", [0, 0, 40, 40], "all three sides are 40");
  check(doc().params?.[0].value === "40", "the parameter is there", doc().params);
  undo();
  check(doc() === before, "one Undo takes it all back");

  // a side first, and a name there's no parameter for
  reset([rect("a", 0, 0, 50, 30)]);
  pick([[0, 15]]);
  check(await Z.typeSize("Height"), "a new name");
  check(doc().params?.[0].name === "Height" && doc().params?.[0].value === "30", "starts at what the side measures", doc().params);
  is("a", [0, 0, 50, 30], "nothing moves");
  await Z.setParams([{ name: "Height", value: "20" }, { name: "Half", value: "Height / 2" }]);
  is("a", [0, 0, 50, 20], "and it follows");
  await Z.setParams([{ name: "Tall", value: "20" }, { name: "Half", value: "Tall / 2" }]);
  check(it("a").geo.rules.some((r: any) => r.size === "Tall"), "a new name goes into the sizes", it("a").geo.rules);
  check(/depends on itself/.test(await Z.setParams([{ name: "Tall", value: "Half" }, { name: "Half", value: "Tall" }])), "a circle of parameters is refused");
  check(/no parameter/i.test(await Z.setParams([{ name: "Tall", value: "Nope + 1" }])), "so is a name there isn't");
  check(doc().params?.length === 2, "and nothing changed");
  await Z.setParams([]);
  check(it("a").geo.rules.every((r: any) => !r.by), "removed, the sizes keep their numbers");
  is("a", [0, 0, 50, 20], "and the shape its size");

  // nothing in the editor changes a side with a parameter
  reset([rect("a", 0, 0, 50, 30), rect("b", 100, 0, 20, 20)]);
  pick([[25, 0]]);
  await Z.typeSize("W = 50");
  await move("a", (i) => G.scaleAbout(i, 0, 0, 2, 2));
  is("a", [0, 0, 50, 60], "scaled: the side with the parameter stays, the other grows");
  undo();
  is("a", [0, 0, 50, 30], "one Undo");
  const from = doc();
  preview({ ...from, items: from.items.map((i) => (i.id === "a" ? G.scaleAbout(i, 0, 0, 3, 1) : i)) });
  await wait();
  is("a", [0, 0, 50, 30], "nor while it's dragged");
  preview({ ...from, items: from.items.map((i) => (i.id === "a" ? G.scaleAbout(i, 0, 0, 1, 1.5) : i)) });
  await wait();
  is("a", [0, 0, 50, 45], "the other side follows the mouse");
  pushHistory(from);
  undo();
  is("a", [0, 0, 50, 30], "a drag is one step");
  await move("a", (i) => G.translate(i, 5, 7));
  is("a", [5, 7, 50, 30], "it can be moved");
  await move("a", (i) => G.rotateAbout(i, 5, 7, 90));
  check(Math.abs(box("a")[2] - 30) < 0.02 && Math.abs(box("a")[3] - 50) < 0.02, "and turned", box("a"));
  let now = doc();
  setState({ selection: ["a", "b"] });
  await A.convertToBitmap();
  check(doc() === now && /size of “a” that a parameter sets/.test(getState().toast?.text ?? ""), "Convert to Bitmap is refused, and says why", getState().toast);
  setState({ selection: ["a"] });
  A.convertToPath();
  check(!it("a").geo && it("a").paths.length === 1, "Convert to Path takes the sizes off");
  check(it("b").shape, "what has no sizes is as it was");

  // only the side with a parameter is held: the rest can be edited, and what's welded to it stays with it
  const node = (id: string, k: number, dx: number, dy: number, more = {}) => move(id, (i) => { const { shape: _s, ...r } = i; return { ...r, paths: i.paths.map((p: any, n: number) => (n ? p : (() => { const ns = p.nodes ?? p.pts; return N.fromNodes(ns.map((q: any, j: number) => (j === k ? { ...q, x: q.x + dx, y: q.y + dy, ...more } : q)), p.closed); })())) }; });
  const nodes = (id: string) => (it(id).paths[0].nodes ?? it(id).paths[0].pts);
  const told = () => /that a parameter sets/.test(getState().toast?.text ?? "");
  const plate = async (more: any[] = [], opt = {}) => { reset([rect("a", 0, 0, 50, 30, opt), ...more]); pick([[25, 0]]); check(await Z.typeSize("W = 50"), "a top side with a parameter", Z.sizeState()); };
  const weld = async (op: string, ids = ["a", "b"]) => { setState({ selection: ids, toast: null } as any); await B.booleanSelection(op as any); await wait(); return doc().items.find((i) => i.id === getState().selection[0]) as any; };
  const area = (i: any) => Math.abs(i.paths.reduce((s: number, p: any) => s + p.pts.reduce((t: number, q: any, k: number) => { const r = p.pts[(k + 1) % p.pts.length]; return t + (q.x * r.y - r.x * q.y) / 2; }, 0), 0));
  await plate();
  await node("a", 2, 10, 15);
  check(it("a").geo && Math.abs(nodes("a")[2].x - 60) < 0.01 && Math.abs(nodes("a")[2].y - 45) < 0.01, "a node on another side moves", nodes("a"));
  await Z.setParams([{ name: "W", value: "80" }]);
  check(Math.abs(Math.abs(nodes("a")[1].x - nodes("a")[0].x) - 80) < 0.01, "and the top side still follows", nodes("a"));
  undo(); undo();
  is("a", [0, 0, 50, 30], "one Undo for each");
  now = doc();
  await node("a", 1, 5, 0);
  check(doc() === now && told(), "a node of the side itself doesn't", getState().toast);
  setState({ selection: ["a"], toast: null } as any);
  N.insertNodeAt(0, 0, 0.5); await wait();
  check(doc() === now && told(), "nor can it be split");
  N.cutSegmentAt(0, 0); await wait();
  check(doc() === now, "or cut out");
  N.cutSegmentAt(0, 2); await wait();
  check(it("a").geo && !it("a").paths[0].closed, "the opposite side can", it("a").paths);
  await Z.setParams([{ name: "W", value: "40" }]);
  check(Math.abs(box("a")[2] - 40) < 0.02, "the open one follows too", box("a"));
  // a side made a curve
  await plate();
  await move("a", (i) => ({ ...i, paths: [N.fromNodes(i.paths[0].pts.map((q: any, k: number) => (k === 2 ? { ...q, out: { x: 40, y: 45 } } : k === 3 ? { ...q, in: { x: 10, y: 45 } } : q)), true)] }));
  check(it("a").geo && nodes("a")[2].out, "the bottom can be made a curve");
  const dip = box("a")[3];
  await Z.setParams([{ name: "W", value: "100" }]);
  check(Math.abs(box("a")[2] - 100) < 0.02 && nodes("a").length === 4 && nodes("a")[2].out, "and goes along", [box("a"), dip]);
  check(K.fits(it("a")), "its points and outline agree");
  await move("a", (i) => G.rotateAbout(i, 0, 0, 30));
  check(it("a").geo && K.fits(it("a")), "also turned");
  const again = JSON.parse(JSON.stringify(doc())); setState({ doc: again });
  check(K.fits(it("a")), "and opened again");
  // welded
  await plate([rect("b", 40, 10, 30, 10)]);
  let w = await weld("union");
  check(w?.geo?.rules.some((r: any) => r.by) && doc().items.length === 1, "Weld on another side keeps the size", getState().toast);
  check(Math.abs(area(w) - 1700) < 0.1, "and makes what it should", area(w));
  await Z.setParams([{ name: "W", value: "90" }]);
  w = doc().items[0];
  check(Math.abs(area(w) - 2900) < 0.1 && Math.abs(box(w.id)[2] - 110) < 0.02, "it follows, with what was welded on", [area(w), box(w.id)]);
  undo(); undo();
  check(it("a") && it("b"), "one Undo takes the Weld back");
  now = doc();
  await move("b", (i) => G.translate(i, -25, -15));
  now = doc();
  await weld("union");
  check(doc() === now && told(), "on the side itself it's refused, and says why", getState().toast);
  await weld("subtract");
  check(doc() === now, "so is cutting into it");
  await plate([circle("b", 50, 15, 8)]);
  w = await weld("union");
  check(w?.geo && w.geo.parts[0].pts.length < 10, "a round piece is one curve", w?.geo?.parts[0].pts.length);
  const had = area(w);
  await Z.setParams([{ name: "W", value: "70" }]);
  w = doc().items[0];
  check(Math.abs(area(w) - had - 600) < 0.5 && Math.abs(box(w.id)[2] - 78) < 0.05, "it stays as round", [area(w) - had, box(w.id)]);
  await Z.setParams([{ name: "W", value: "30" }]);
  w = doc().items[0];
  check(Math.abs(area(w) - had + 600) < 0.5, "smaller too", area(w) - had);
  // again, and with corners that are round already
  await plate([circle("b", 50, 15, 5), rect("c", 10, 25, 10, 20)], { radius: 4 });
  w = await weld("union");
  check(w?.geo?.rules.some((r: any) => r.kind === "round" && r.on.length === 4), "round corners stay corners", w?.geo?.rules ?? getState().toast);
  w = await weld("union", [w.id, "c"]);
  check(w?.geo && doc().items.length === 1, "welded once more", getState().toast);
  await Z.setParams([{ name: "W", value: "60" }]);
  w = doc().items[0];
  check(Math.abs(box(w.id)[2] - 65) < 0.05 && Math.abs(box(w.id)[3] - 45) < 0.02 && K.fits(w), "and it follows", box(w.id));
  // a hole with a parameter, cut out of the plate
  await plate([circle("b", 25, 15, 5)]);
  Z.clearSizes(); Z.pickSize({ x: 25, y: 10 }, 0.3, false);
  check(await Z.typeSize("D = 10"), "a hole with a diameter", Z.sizeState());
  w = await weld("subtract");
  check(w?.geo?.parts.length === 2 && w.geo.rules.filter((r: any) => r.by).length === 2, "it's a hole now, and both sizes hold", [w?.geo, getState().toast]);
  await Z.setParams([{ name: "W", value: "50" }, { name: "D", value: "20" }]);
  check(Math.abs(area({ paths: [doc().items[0] as any].flatMap((i) => i.paths[1]) }) - Math.PI * 100) < 1, "the hole follows");
  A.breakApart(); await wait();
  // Combine and Break Apart
  await plate([rect("b", 100, 0, 20, 20)]);
  setState({ selection: ["a", "b"] }); A.combineSelection(); await wait();
  check(doc().items.length === 1 && (doc().items[0] as any).geo, "Combine keeps it");
  A.breakApart(); await wait();
  check(doc().items.length === 2 && doc().items.filter((i: any) => i.geo).length === 1, "and Break Apart gives it to the piece it's on", doc().items.map((i: any) => !!i.geo));
  await Z.setParams([{ name: "W", value: "55" }]);
  check(doc().items.some((i) => { const b = G.itemBox(i); return Math.abs(b.maxX - b.minX - 55) < 0.02; }), "which follows");
  // Cut Shapes and Break into Segments give it to the piece that still has the side
  await plate([rect("b", -5, 25, 200, 100)]);
  setState({ selection: ["a", "b"] }); await B.cutShapesSelection(); await wait();
  check(doc().items.length === 2 && doc().items.filter((i: any) => i.geo?.rules.some((r: any) => r.by)).length === 1, "Cut Shapes keeps the size on the piece with that side", [doc().items.map((i: any) => i.geo?.rules), getState().toast]);
  await Z.setParams([{ name: "W", value: "55" }]);
  check(doc().items.some((i) => { const b = G.itemBox(i); return Math.abs(b.maxX - b.minX - 55) < 0.02; }), "and it follows", doc().items.map((i) => G.itemBox(i)));
  await plate([]);
  setState({ selection: ["a"] }); A.breakIntoSegments(); await wait();
  check(doc().items.length === 4 && doc().items.filter((i: any) => i.geo?.rules.some((r: any) => r.by)).length === 1, "so does Break into Segments", [doc().items.map((i: any) => i.geo?.rules), getState().toast]);
  // Remove Overlapping Lines: the wall a parameter sets stays, whichever shape comes first
  reset([rect("a", 0, 0, 50, 30)]);
  pick([[25, 30]]); check(await Z.typeSize("W = 50"), "the shared wall gets a size", Z.sizeState());
  commit({ ...doc(), items: [rect("n", 0, 30, 50, 30), ...doc().items] }); await wait();
  setState({ selection: ["n", "a"] }); A.removeOverlaps(); await wait();
  check(it("a").paths[0].closed && !it("n").paths[0].closed, "the neighbor gives way to the sized wall", [it("a").paths, it("n").paths, getState().toast]);
  // a rule between shapes goes along
  await plate([rect("b", 45, 5, 20, 10), circle("hole", 10, 25, 2)]);
  Z.clearSizes(); Z.pickSize({ x: 10, y: 25 }, 0.5, false); Z.pickSize({ x: 0, y: 12 }, 0.5, true);
  check(await Z.typeSize("E = 10"), "a hole at a distance from the left side", Z.sizeState());
  w = await weld("union");
  check(rulesOn("hole", w?.id), "is that far from the welded shape", [it("hole").geo?.rules, w?.geo?.rules, getState().toast]);
  const l0 = G.itemBox(w).minX;
  await move(w.id, (i) => G.translate(i, 10, 0));
  check(Math.abs(box("hole")[0] + 2 - (l0 + 20)) < 0.05, "and goes with it", box("hole"));
  // a drag: what's allowed is shown, and what isn't stays
  await plate();
  const start = doc(), drag = (k: number, dx: number) => preview({ ...start, items: start.items.map((i: any) => { const { shape: _s, ...r } = i; return { ...r, paths: [{ ...i.paths[0], pts: i.paths[0].pts.map((q: any, j: number) => (j === k ? { x: q.x + dx, y: q.y } : q)) }] }; }) });
  for (const dx of [2, 5, 9]) { drag(2, dx); await wait(); }
  is("a", [0, 0, 59, 30], "a node is dragged");
  check(nodes("a").length === 4 && it("a").geo.rules.some((r: any) => r.by), "and the size is still there");
  pushHistory(start); undo(); setState({ toast: null });
  drag(1, 4); await wait();
  check(doc().items[0] === start.items[0] && told(), "one of the held side isn't");
  pushHistory(start);
  // a plain number stays as long as its side does
  reset([rect("a", 0, 0, 50, 30)]); pick([[25, 0]]); await Z.typeSize("60");
  await node("a", 2, 5, 5);
  check(it("a").geo?.rules.some((r: any) => r.kind === "length"), "a plain number stays on its side");
  await node("a", 1, 5, 5);
  check(!it("a").geo, "and gives way when that side is changed");
  // speed: a shape of very many points
  const many = Array.from({ length: 1500 }, (_, k) => ({ x: 25 + 20 * Math.cos(k / 80) * (1 + 0.3 * Math.sin(k)), y: 40 + 10 * Math.sin(k / 80) }));
  await plate([{ kind: "vector", id: "b", layerId: "L1", name: "b", paths: [{ closed: true, pts: many.slice(0, 500) }] }]);
  const t0 = Date.now();
  w = await weld("union"); await Z.setParams([{ name: "W", value: "52" }]);
  check(Date.now() - t0 < 4000, "a crowded outline doesn't take long", Date.now() - t0);

  // corners: rounded, the side stays as it is
  reset([rect("a", 0, 0, 50, 30)]);
  pick([[25, 0]]);
  await Z.typeSize("W = 50");
  check(C.cornersOf(it("a")).length === 4, "corners have their dots");
  await move("a", (i) => C.roundAll(i, 5));
  is("a", [0, 0, 50, 30], "rounded, it's as wide");
  check(it("a").paths[0].nodes?.length === 8, "and round", it("a").paths[0].nodes?.length);
  await Z.setParams([{ name: "W", value: "70" }]);
  is("a", [0, 0, 70, 30], "and follows, round corners and all");
  pick([[0, 0]]);
  check(await Z.typeSize("R = 3"), "a corner takes a radius parameter", Z.sizeState());
  check(C.cornersOf(it("a")).length === 3, "that corner's dot is gone");
  reset([rect("a", 0, 0, 50, 30, { radius: 4 })]);
  pick([[25, 0]]);
  await Z.typeSize("60");
  check(it("a").paths[0].nodes?.length === 8 && !it("a").geo.rules.some((r: any) => r.by), "a rounded rectangle stays round, and a number is no parameter");
  is("a", [0, 0, 60, 30], "60 wide");
  await move("a", (i) => G.scaleAbout(i, 0, 0, 2, 1));
  is("a", [0, 0, 120, 30], "a plain number doesn't hold it in a scale");

  // rules between shapes: a hole in the middle of a plate
  reset([rect("plate", 0, 0, 100, 60), circle("hole", 20, 20, 5)]);
  pick([[50, 0]]);
  await Z.typeSize("W = 100");
  Z.clearSizes();
  Z.pickSize({ x: 20, y: 20 }, 0.5, false);
  Z.pickSize({ x: 70, y: 40 }, 0.5, true);
  check(Z.sizeState().picks.map((p) => p.join(" ")).join() === "hole c 0,plate s 0", "a circle and a plate", Z.sizeState().picks);
  await Z.addRule("middle");
  is("hole", [45, 25, 10, 10], "the hole goes to the middle");
  is("plate", [0, 0, 100, 60], "the plate stays");
  await Z.setParams([{ name: "W", value: "140" }]);
  const p = box("plate"), h = box("hole");
  check(Math.abs(p[2] - 140) < 0.02 && Math.abs(h[0] + 5 - p[0] - 70) < 0.02, "and stays in the middle", [p, h]);
  const at = box("hole");
  await move("plate", (i) => G.translate(i, 30, 10));
  check(Math.abs(box("hole")[0] - at[0] - 30) < 0.02 && Math.abs(box("hole")[1] - at[1] - 10) < 0.02, "it moves along with the plate", box("hole"));
  check(K.tiedOut(doc().items, ["plate"]) && !K.tiedOut(doc().items, ["plate", "hole"]), "PiLight knows what's tied");
  // copies have rules of their own
  commit({ ...doc(), items: [...doc().items, ...doc().items.map((i) => ({ ...G.translate(i, 0, 200), id: `${i.id}2` }))] });
  await wait();
  await move("plate2", (i) => G.translate(i, 50, 0));
  check(Math.abs(box("hole2")[0] - box("hole")[0] - 50) < 0.02, "a copy's hole goes with the copy", [box("hole2"), box("hole")]);
  // a rule that doesn't go
  pick([[p[0] + 30 + 70, p[1] + 10]]);
  const same = doc();
  check(Z.sizeState().picks.length === 1, "the plate's side is found", Z.sizeState().picks);
  check(!(await Z.typeSize("nope +")) && !!Z.sizeState().trouble && doc() === same, "nonsense changes nothing and says so", Z.sizeState());
  commit({ ...doc(), items: doc().items.filter((i) => i.id !== "plate") });
  await wait();
  check(it("hole").geo.rules.every((r: any) => r.kind !== "middle"), "a deleted plate takes its rules along");

  // inches, and other pages
  reset([rect("a", 0, 0, 50.8, 25.4)]);
  setState({ units: "in", pages: [{ id: getState().pageId, name: "Page 1", doc: doc() }, { id: "p2", name: "Page 2", doc: { ...doc(), items: [rect("z", 0, 0, 10, 10)] } }] } as any);
  pick([[25, 0]]);
  await Z.typeSize("W = 3");
  is("a", [0, 0, 76.2, 25.4], "3 is inches when inches are shown");
  setState({ units: "mm" } as any);
  pick([[0, 10]]);
  await Z.typeSize("40");
  is("a", [0, 0, 76.2, 40], "and 40 is mm when mm are");
  const one = getState().pageId;
  S.switchPage?.("p2");
  check(Z.paramsNow()[0]?.name === "W", "the other page has the parameter too", Z.paramsNow());
  pick([[5, 0]]);
  check(await Z.typeSize("W / 3"), "and can use it", Z.sizeState());
  is("z", [0, 0, 25.4, 10], "an inch");
  await Z.setParams([{ name: "W", value: "6" }]);
  is("z", [0, 0, 50.8, 10], "it follows here");
  S.switchPage?.(one);
  is("a", [0, 0, 152.4, 40], "and there");
  // saved and opened again
  const kept = JSON.parse(JSON.stringify(doc()));
  reset([]); setState({ doc: kept });
  await Z.setParams([{ name: "W", value: "2" }]);
  is("a", [0, 0, 50.8, 40], "a saved design still follows");

  // Intersect with a pattern: open lines, and a group that counts as one shape (PiLight#332)
  {
    const lines = (id: string, layerId: string, more = {}): any => ({ kind: "vector", id, layerId, name: id, paths: [[-5, 2, 15, 2], [3, -5, 3, 5]].map(([a, b, c, d]) => ({ closed: false, pts: [{ x: a, y: b }, { x: c, y: d }] })), ...more });
    const both = async (op: string, ids: string[]) => { setState({ selection: ids, toast: null } as any); await B.booleanSelection(op as any); await new Promise((r) => setTimeout(r, 50)); return doc().items; };
    reset([rect("s", 0, 0, 10, 10), lines("p", "L2")]);
    let left = await both("intersect", ["s", "p"]) as any[];
    check(left.length === 1 && left[0].layerId === "L2" && left[0].paths.length === 2 && left[0].paths.every((p: any) => !p.closed), "a pattern of lines is cut to the shape, on its own layer", left);
    reset([rect("s", 0, 0, 10, 10), lines("p", "L2")]);
    now = doc();
    await both("subtract", ["s", "p"]);
    check(doc() === now && /Only closed/.test(getState().toast?.text ?? ""), "lines can't be subtracted, and it says so", getState().toast);
    const dots = (g?: string) => [1, 5, 9].map((x, i) => rect(`d${i}`, x, 1, 2, 2)).map((d) => (g ? { ...d, groupId: g } : d));
    reset([rect("s", 0, 0, 10, 10), ...dots()]);
    now = doc();
    await both("intersect", ["s", "d0", "d1", "d2"]);
    check(doc() === now && /group those/.test(getState().toast?.text ?? ""), "loose parts: it says to group them", getState().toast);
    reset([rect("s", 0, 0, 10, 10), ...dots("g1")]);
    left = await both("intersect", ["s", "d0", "d1", "d2"]) as any[];
    check(left.length === 1 && left[0].paths.length === 3, "a grouped pattern is cut to the shape", left);
  }

  console.log(failed ? `${failed} of ${checks} checks failed` : `All ${checks} size checks passed`);
  engine.kill();
  process.exit(failed ? 1 : 0);
})();
