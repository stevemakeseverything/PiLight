// Checks edits to the design that take a while (Weld, Offset, Auto-join, nesting): they keep what was changed
// meanwhile, go to the tab and page they began in, and leave locked and hidden layers alone; and that ids never
// repeat. Tauri's calls are stood in for. Run with `npm run test-edits` (bundled by esbuild, run by node).
let during: () => void = () => {};
let fits = Infinity; // how many parts the stand-in nesting finds room for
let asked = 0; // how often it was
let nested: any = null; // what nesting was last asked for
let improved: ((r: any) => void) | null = null; // the search for a tighter nesting: sends a better one
let improvedFrom: any[] = [];
let endSearch: () => void = () => {};
const artFiles: Record<string, string> = {};
let artLib = "";
let artSaves = 0;
const libFiles: Record<string, string> = {}; // the imported libraries' files
const invoke = async (cmd: string, a: any) => {
  if (cmd === "read_file_b64") return artFiles[a.path] ?? "";
  if (cmd === "appdata_load" && a.name === "artlib.json") return artLib;
  if (cmd === "appdata_save" && a.name === "artlib.json") { artLib = a.json; artSaves++; return null; }
  if (cmd === "appdata_load") return libFiles[a.name] ?? "";
  if (cmd === "appdata_save" && a.name.startsWith("artlib-")) { libFiles[a.name] = a.json; return null; }
  if (cmd === "appdata_remove") { delete libFiles[a.name]; return null; }
  if (cmd === "nest_improve") {
    improvedFrom = a.from;
    improved = a.better.onmessage;
    return new Promise<void>((r) => (endSearch = r));
  }
  if (cmd === "nest_stop") return endSearch();
  if (/nest/.test(cmd)) { nested = a.options; asked++; }
  await new Promise((r) => setTimeout(r, 5));
  during();
  during = () => {};
  const box = [{ closed: true, pts: [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }] }];
  if (/offset_items/.test(cmd)) return { items: a.items.map(() => ({ outward: a.options.outward ? box : [], inward: a.options.inward ? box : [] })), hasInner: false };
  if (/boolean|offset/.test(cmd)) return box;
  if (/clean/.test(cmd)) return [box, { pathsBefore: 4, pathsAfter: 1, openBefore: 2, openAfter: 0, duplicatesRemoved: 1, overlapMm: 1 }];
  if (/nest/.test(cmd)) return a.parts.map((p: any, i: number) => (i < fits && p[0].pts[1].x - p[0].pts[0].x < 100 ? { dx: 100 + i * 20, dy: 0, rotation: 0 } : null));
  return null;
};
Object.assign(globalThis, {
  window: Object.assign(globalThis, {
    addEventListener: () => {},
    __TAURI_INTERNALS__: { invoke, transformCallback: () => 1, metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } } },
  }),
});

let failed = 0;
let checks = 0;
function check(ok: unknown, what: string) {
  checks++;
  if (!ok) {
    failed++;
    console.error(`✗ ${what}`);
  }
}

(async () => {
  const S = await import("../src/lib/store");
  const A = await import("../src/lib/actions/arrange");
  const C = await import("../src/lib/actions/shapes");
  const { startJob } = await import("../src/lib/actions/laser");
  const { newLaserTab } = await import("../src/lib/tabs");
  const { getState, setState, commit } = S;
  const sq = (id: string, x: number, layerId = "L1", more = {}): any => ({
    kind: "vector", id, layerId, name: id, ...more,
    paths: [{ closed: true, pts: [{ x, y: 0 }, { x: x + 5, y: 0 }, { x: x + 5, y: 5 }, { x, y: 5 }] }],
  });
  const x = (id: string) => (getState().doc.items.find((i) => i.id === id) as any)?.paths[0].pts[0].x;
  const ids = () => getState().doc.items.map((i) => i.id);
  const layers = [S.makeLayer(0, { id: "L1" }), S.makeLayer(1, { id: "locked", locked: true }), S.makeLayer(2, { id: "hidden", hidden: true })];
  const G = await import("../src/lib/groups");
  const reset = (items: any[], selection: string[] = []) =>
    setState({ doc: { ...getState().doc, layers, items }, selection, toast: null, machine: { id: "m", bedW: 400, bedH: 400, options: {} } as any });

  // ids
  check(S.newId() !== S.newId(), "ids differ");
  check(parseInt(S.newId().slice(1), 36) > 1.7e12, "ids count on from now, past any saved earlier");
  const own = S.ownIds([sq("a", 0), sq("b", 1), sq("a", 2)]);
  check(own[0].id === "a" && own[1].id === "b" && own[2].id !== "a" && new Set(own.map((i) => i.id)).size === 3, "a repeated id in a file: the second object gets its own");

  // what burns last is on top: the list's order first, then the order made
  const order = (ls: string[]) => S.inBurnOrder({ layers: ls.map((id) => ({ id })), items: [sq("g", 0, "green"), sq("r1", 0, "red"), sq("r2", 0, "red")] } as any).map((i) => i.id).join();
  check(order(["red", "green"]) === "r1,r2,g" && order(["green", "red"]) === "g,r1,r2", "objects lie in the layer list's order");

  // each edit: another object added and one moved meanwhile stay; then one that uses a changed object does nothing
  const edits: [string, () => Promise<unknown>][] = [
    ["Weld", () => A.booleanSelection("union")],
    ["Offset", () => A.offsetSelection({ distance: 1, direction: "out", corners: "round", outerOnly: false, keep: false })],
    ["Auto-join", () => C.cleanUp("join")],
    ["Delete Duplicates", () => C.cleanUp("dedupe")],
    ["Nest", () => C.nestSelection({ ...C.nestSettings(), group: false })],
  ];
  const home = getState().tabId;
  for (const [name, run] of edits) {
    const keeps = name === "Nest";
    reset([sq("a", 0), sq("b", 10), sq("c", 20)], ["a", "b"]);
    during = () => { S.updateItems(["c"], () => sq("c", 77)); commit({ ...getState().doc, items: [...getState().doc.items, sq("new", 50)] }); };
    await run();
    check(x("c") === 77 && ids().includes("new"), `${name}: edits made meanwhile stay`);
    check(keeps ? x("b") - x("a") === 30 : !ids().includes("b") , `${name}: and it's done`);

    reset([sq("a", 0), sq("b", 10)], ["a", "b"]);
    during = () => S.updateItems(["a"], () => sq("a", 33));
    await run();
    check(x("a") === 33 && x("b") === 10 && ids().length === 2, `${name}: an object changed meanwhile isn't changed back`);
    check(getState().toast?.kind === "error", `${name}: and a message says so`);

    // another tab in front by then
    reset([sq("a", 0), sq("b", 10)], ["a", "b"]);
    let other = "";
    during = () => { other = newLaserTab()!; };
    await run();
    check(getState().tabId === other && getState().doc.items.length === 0, `${name}: nothing goes into another tab`);
    const back = S.tabState(home)!.doc.items as any[];
    check(keeps ? back.find((i) => i.id === "b").paths[0].pts[0].x - back.find((i) => i.id === "a").paths[0].pts[0].x === 30 : !back.some((i) => i.id === "b"), `${name}: its own tab gets it`);
    S.switchTab(home);

    // another page by then
    reset([sq("a", 0), sq("b", 10)], ["a", "b"]);
    const page = getState().pageId;
    during = () => S.addPage("Page 2", { ...getState().doc, items: [] });
    await run();
    check(getState().pageId !== page && getState().doc.items.length === 0, `${name}: nothing goes onto another page`);
    S.switchPage(page);
  }

  // nothing selected: locked and hidden layers are left alone
  for (const op of ["join", "dedupe"] as const) {
    const l = sq("l", 20, "locked"), h = sq("h", 30, "hidden");
    reset([sq("a", 0), sq("b", 10), l, h]);
    await C.cleanUp(op);
    check(getState().doc.items.includes(l) && getState().doc.items.includes(h) && ids().length === 3, `${op} with nothing selected leaves locked and hidden objects alone`);
  }
  const l = sq("l", 20, "locked", { groupId: "g1" }), h = sq("h", 30, "hidden"), g = sq("g", 40, "L1", { groupId: "g1" });
  reset([sq("a", 0), sq("b", 10), l, h, g]);
  await C.nestSelection({ ...C.nestSettings(), group: false });
  check(x("b") - x("a") === 30, "nesting with nothing selected moves the free parts");
  check([l, h, g].every((i) => getState().doc.items.includes(i)), "and leaves locked and hidden ones, and a group with one in it");

  // parts that don't fit go off the work area (400 × 400 with no laser), clear of each other and of what's there
  const { itemBox, unionBox } = await import("../src/lib/geom");
  const boxOf = (id: string) => itemBox(getState().doc.items.find((i) => i.id === id)!);
  fits = 1;
  const there = sq("there", 450);
  reset([sq("a", 0), sq("b", 10), sq("c", 20), there], ["a", "b", "c"]);
  await C.nestSelection({ ...C.nestSettings(), group: true });
  check(x("a") === 10, "a part that fits is nested, where the parts were");
  const [b1, c1] = [boxOf("b"), boxOf("c")];
  check(b1.minX > itemBox(there).maxX && c1.minX > 400, "parts that don't fit go off the work area, past what's parked there");
  check(b1.maxY < c1.minY || c1.maxY < b1.minY || b1.maxX < c1.minX || c1.maxX < b1.minX, "and not on top of each other");
  check(getState().doc.items.includes(there), "what wasn't nested stays");
  fits = 0;
  reset([sq("a", 0), sq("b", 10)], ["a", "b"]);
  await C.nestSelection({ ...C.nestSettings(), group: true });
  check(x("a") === 0 && x("b") === 10 && getState().toast?.kind === "error", "when nothing fits, nothing moves and a message says so");
  // the packed parts sit where they were, inside the work area, and only the style and margin are asked for
  fits = Infinity;
  reset([sq("a", 100), sq("b", 160)], ["a", "b"]);
  const mid = (Math.min(boxOf("a").minX, boxOf("b").minX) + Math.max(boxOf("a").maxX, boxOf("b").maxX)) / 2;
  await C.nestSelection({ style: "keep", margin: 5, group: false });
  check(nested.style === "keep" && nested.margin === 5 && nested.areaW === 390, `what the packer is asked (${JSON.stringify(nested)})`);
  check(Math.abs((Math.min(boxOf("a").minX, boxOf("b").minX) + Math.max(boxOf("a").maxX, boxOf("b").maxX)) / 2 - mid) < 1e-6, "the packed parts' middle is where it was");
  // a piece of material: packed inside it, less the margin, in its top-left corner; the piece lies where the parts were
  reset([sq("a", 100), sq("b", 160)], ["a", "b"]);
  const was = unionBox(getState().doc.items.filter((i) => i.id === "a" || i.id === "b"))!;
  const pr = await C.previewNest({ style: "keep", margin: 5, group: false, into: "piece", pieceW: 120, pieceH: 80 });
  const pc = getState().nestPreview?.piece;
  check(!!pr && nested.areaW === 110 && nested.areaH === 70, `the packer gets the piece less the margin (${JSON.stringify(nested)})`);
  check(!!pc && pc.maxX - pc.minX === 120 && Math.abs((pc.minX + pc.maxX) / 2 - (was.minX + was.maxX) / 2) < 1e-6, `the piece lies where the parts were (${JSON.stringify(pc)})`);
  const pk = unionBox([...S.packedPreview()!.values()])!;
  await C.previewNest({ style: "keep", margin: 5, pageMargin: 12, group: false, into: "piece", pieceW: 120, pieceH: 80 });
  const pk2 = unionBox([...S.packedPreview()!.values()])!, pc2 = S.packedPiece()!;
  check(nested.margin === 5 && nested.areaW === 96 && nested.areaH === 56 && Math.abs(pk2.minX - pc2.minX - 12) < 1e-6 && Math.abs(pk2.minY - pc2.minY - 12) < 1e-6, `a page margin of its own (${JSON.stringify(nested)})`);
  reset([sq("a", 0), sq("b", 10)], ["a", "b"]);
  await C.nestSelection({ style: "keep", margin: 1, pageMargin: 30, group: false });
  check(nested.margin === 1 && nested.areaW === 340 && Math.abs(Math.min(boxOf("a").minX, boxOf("b").minX) - 30) < 1e-6 && Math.abs(boxOf("a").minY - 30) < 1e-6, "kept from the work area's edges too");
  check(!!pc && Math.abs(pk.minX - pc.minX - 5) < 1e-6 && Math.abs(pk.minY - pc.minY - 5) < 1e-6, "the parts sit in its top-left corner, the margin in from its edges");
  C.clearNestPreview();
  // the panel's live preview: shown, not in the design, gone once the design changes; OK puts in exactly that
  reset([sq("a", 100), sq("b", 160), sq("z", 300)], ["a", "b"]);
  const set = { style: "any" as const, margin: 2, group: false };
  const r0 = await C.previewNest(set);
  const seen = S.packedPreview()!;
  check(r0?.placed === 2 && r0.total === 2 && seen.size === 2 && !seen.has("z"), "the preview shows the parts packed");
  check(x("a") === 100 && x("b") === 160, "and the design isn't changed by it");
  const toastBefore = getState().toast;
  await startJob();
  check(getState().toast !== toastBefore && getState().toast?.kind === "error" && /preview/.test(getState().toast!.text), "Start is refused while it shows");
  nested = null;
  const want = (seen.get("b") as any).paths[0].pts[0].x;
  await C.nestSelection(set);
  check(nested === null && x("b") === want, "OK puts in what was shown, without working it out again");
  check(S.packedPreview() === null, "and the preview is over");
  await C.previewNest(set);
  S.updateItems(["a"], () => sq("a", 33));
  check(S.packedPreview() === null, "an edit ends the preview until it's worked out again");
  nested = null;
  await C.nestSelection(set);
  check(nested !== null, "and OK then works it out from the design as it is");
  // asked twice: only the newest shows
  const [first, second] = await Promise.all([C.previewNest(set), C.previewNest({ ...set, margin: 4 })]);
  check(first === null && second !== null, "an older preview never replaces a newer one");
  C.clearNestPreview();
  check(getState().nestPreview === null, "closing the panel clears it");
  // "Packing the parts…" shows while it's worked out, and goes with the panel
  const p1 = C.previewNest(set);
  check(getState().packing, "the canvas says the parts are being packed");
  C.clearNestPreview();
  check(!getState().packing, "closing the panel ends that");
  await p1;
  const p2 = C.previewNest({ ...set, margin: 6 });
  asked = 0;
  const p3 = C.nestSelection({ ...set, margin: 6 });
  C.clearNestPreview();
  check(getState().packing, "OK pressed meanwhile keeps saying so");
  await Promise.all([p2, p3]);
  check(asked === 0 && !getState().packing && getState().nestPreview === null && /^Nested 2/.test(getState().toast!.text), "and takes the packing already running");
  // Keep Improving: each better one shows, OK puts in the newest, and what comes after a stop or an edit doesn't
  reset([sq("a", 100), sq("b", 160), sq("z", 300)], ["a", "b"]);
  const spot = (gap: number) => [{ dx: 0, dy: 0, rotation: 0 }, { dx: -60 + gap, dy: 0, rotation: 0 }];
  const apart = () => (S.packedPreview()!.get("b") as any).paths[0].pts[0].x - (S.packedPreview()!.get("a") as any).paths[0].pts[0].x;
  await C.previewNest(set);
  const gains: any[] = [];
  const s1 = C.improveNest((g) => gains.push(g));
  improved!(spot(14));
  check(apart() === 14 && gains.at(-1).going && gains.at(-1).smaller > 0 && x("b") === 160, `a tighter layout is shown, not put in (${JSON.stringify(gains.at(-1))})`);
  improved!(spot(12));
  C.stopImproving();
  await s1;
  const s1b = C.improveNest((g) => gains.push(g));
  check(improvedFrom[1].dx === -48 && gains.at(-1).smaller > 0, "improving again goes on from what's shown, against the quick one");
  improved!(spot(11));
  const shown = (S.packedPreview()!.get("b") as any).paths[0].pts[0].x;
  await C.nestSelection(set);
  C.clearNestPreview();
  await s1b;
  check(x("b") === shown && !gains.at(-1).going, "OK puts in the newest and ends the search");
  reset([sq("a", 100), sq("b", 160)], ["a", "b"]);
  await C.previewNest(set);
  const s2 = C.improveNest(() => {});
  C.stopImproving();
  await s2;
  const before = apart();
  improved!(spot(11));
  check(apart() === before, "nothing changes once it's stopped");
  const s3 = C.improveNest(() => {});
  S.updateItems(["a"], () => sq("a", 33));
  improved!(spot(11));
  check(S.packedPreview() === null, "or once the design has changed");
  C.clearNestPreview();
  await s3;
  // more pages: what doesn't fit is nested on new pages after this one, as one undo step
  const many = { style: "any" as const, margin: 2, group: true, pages: true };
  const wide = (id: string): any => ({ ...sq(id, 0), paths: [{ closed: true, pts: [{ x: 0, y: 0 }, { x: 150, y: 0 }, { x: 150, y: 5 }] }] });
  const home1 = getState().pageId, had = getState().pages.length;
  const five = () => reset(["a", "b", "c", "d", "e"].map((id, i) => sq(id, i * 10)).concat([wide("big"), sq("z", 300)]), ["a", "b", "c", "d", "e", "big"]);
  fits = 2;
  five();
  const pf = await C.previewNest(many);
  const sh = S.packedSheets()!;
  check(nested.fill === true, "with more pages, each is to be as full as possible");
  check(pf?.pages === 3 && pf.placed === 5 && pf.total === 6 && sh.frames.length === 2, `the preview says how many pages it takes (${JSON.stringify(pf)})`);
  const drawnAt = (id: string) => itemBox(S.packedPreview()!.get(id)!);
  const inside = (id: string, f: { x: number; y: number }) => drawnAt(id).minX >= f.x && drawnAt(id).maxX <= f.x + 400 && drawnAt(id).minY >= f.y && drawnAt(id).maxY <= f.y + 400;
  check(inside("a", { x: 0, y: 0 }) && inside("c", sh.frames[0]) && inside("d", sh.frames[0]) && inside("e", sh.frames[1]), "each page's parts are drawn on it");
  check(getState().pages.length === had && x("c") === 20, "and nothing is added by the preview");
  asked = 0;
  await C.nestSelection(many);
  C.clearNestPreview();
  const at1 = S.allPages().findIndex((p) => p.id === home1);
  const now = S.allPages().slice(at1, at1 + 3);
  check(asked === 0 && getState().pages.length === had + 2 && getState().pageId === home1, "OK adds the pages shown and stays on this one");
  check(now.map((p) => p.doc.items.map((i) => i.id).join("")).join("|") === "abbigz|cd|e", `every part is on one page (${now.map((p) => p.doc.items.map((i) => i.id).join("")).join("|")})`);
  check(now.slice(1).every((p) => p.doc.layers.length === layers.length && p.doc.items.every((i) => { const b = itemBox(i); return b.minX >= 0 && b.maxX <= 400; })), "on the work area there, with this page's layers");
  check(boxOf("big").minX > 400, "what fits no page goes beside the work area");
  check(now[0].doc.items[0].groupId !== now[1].doc.items[0].groupId && !!now[1].doc.items[0].groupId && now[1].doc.items[0].groupId === now[1].doc.items[1].groupId && !now[2].doc.items[0].groupId, "each page's parts are a group of their own");
  check(new Set(S.allPages().map((p) => p.name)).size >= 3 && getState().selection.join() === "a,b,big" && /on 3 pages/.test(getState().toast!.text), `and it says so (${getState().toast!.text})`);
  S.undo();
  check(getState().pages.length === had && ids().join("") === "abcdebigz" && x("c") === 20, "undo takes the pages away and puts the parts back");
  S.redo();
  check(getState().pages.length === had + 2 && S.allPages()[at1 + 1].id === now[1].id && ids().join("") === "abbigz", "redo brings them back");
  S.switchPage(now[1].id);
  S.updateItems(["c"], () => sq("c", 5));
  S.switchPage(home1);
  S.undo();
  check(getState().pages.length === had && /changes on them/.test(getState().toast!.text), "undo says so when the pages had been changed since");
  S.redo();
  check((S.allPages()[at1 + 1].doc.items[0] as any).paths[0].pts[0].x === 5, "and redo brings the changes back");
  S.undo();
  five();
  await C.nestSelection({ ...many, pages: false });
  check(getState().pages.length === had && ids().length === 7 && nested.fill === false, "off: no pages are added");
  // a tighter first page: the pages after it are packed anew
  five();
  await C.previewNest(many);
  const g4: any[] = [];
  const s4 = C.improveNest((g) => g4.push(g));
  improved!([0, 1, 2, 3, 4, 5].map((i) => (i < 3 ? { dx: 100 + i * 20, dy: 0, rotation: 0 } : null)));
  // longer when the computer is busy
  for (let i = 0; i < 100 && !g4.at(-1)?.fewer; i++) await new Promise((r) => setTimeout(r, 30));
  check(g4.at(-1).fewer === 1 && g4.at(-1).pages === 2 && S.packedSheets()!.frames.length === 1, `more on the first page: fewer pages (${JSON.stringify(g4.at(-1))})`);
  // now "e" is on the first page in place of "a" and "b": fuller, but it would take a page more
  fits = 1;
  improved!([0, 1, 2, 3, 4, 5].map((i) => (i === 4 ? { dx: 100, dy: 0, rotation: 0 } : null)));
  await new Promise((r) => setTimeout(r, 30));
  check(g4.at(-1).pages === 2, "a fuller page isn't taken when it costs a page");
  fits = 2;
  endSearch();
  // a busy computer takes longer than a moment
  for (let i = 0; i < 100 && improvedFrom.length !== 3; i++) await new Promise((r) => setTimeout(r, 10));
  check(g4.at(-1).going && improvedFrom.length === 3, "then the next page is searched");
  C.stopImproving();
  await s4;
  check(!g4.at(-1).going, "until it's stopped");
  // closing the panel ends a long one
  five();
  asked = 0;
  const p5 = C.previewNest(many);
  C.clearNestPreview();
  await p5;
  check(asked === 1 && getState().nestPreview === null, "closing the panel packs no further pages");
  fits = Infinity;
  const { speedUnitFor } = await import("../src/lib/units");
  const su = (u: "mm" | "in", speedTime: string, speedLen: "auto" | "mm" | "in") => speedUnitFor(u, { speedTime, speedLen });
  check([su("mm", "auto", "auto"), su("in", "auto", "auto"), su("in", "s", "auto"), su("mm", "min", "auto")].join() === "mm/s,in/min,in/s,mm/min", "speeds follow the length unit until one is picked");
  check((["mm", "in"] as const).every((u) => [su(u, "s", "mm"), su(u, "min", "mm"), su(u, "s", "in"), su(u, "min", "in")].join() === "mm/s,mm/min,in/s,in/min"), "a picked speed stays with either length unit");
  const { sanitizePrefs } = await import("../src/lib/prefs");
  check([sanitizePrefs({ speedMm: true }), sanitizePrefs({ speedMm: false }), sanitizePrefs({ speedLen: "in", speedMm: true }), sanitizePrefs({ speedLen: "ft" })].map((x) => x.speedLen).join() === "mm,auto,in,auto", "speeds kept in mm by 0.29 stay so");
  const { parseThemeFile, themeFileJson } = await import("../src/lib/themes");
  const sized = (size: unknown) => { const x = parseThemeFile("a.json", JSON.stringify({ base: "moss", size })); return typeof x === "string" ? "refused" : x.size ?? 100; };
  check([undefined, 100, 150, 0, 1e9, "150"].map(sized).join() === "100,100,150,refused,refused,refused", "a theme's size is one of the choices, 100% when it doesn't say");
  const big = parseThemeFile("a.json", JSON.stringify({ base: "moss", size: 150 }));
  check(typeof big !== "string" && sized(JSON.parse(themeFileJson(big)).size) === 150, "a copy of a theme keeps its size");
  const { placeBox } = await import("../src/lib/parkParts");
  const off = placeBox({ minX: 0, minY: 0, maxX: 100, maxY: 50 }, { minX: 380, minY: -40, maxX: 500, maxY: 0 }, { w: 400, h: 300 });
  check(off.dx === 300 && off.dy === 0, `parts lying off the work area are packed at its edge (${JSON.stringify(off)})`);
  const inset = placeBox({ minX: 0, minY: 0, maxX: 100, maxY: 50 }, { minX: 380, minY: -40, maxX: 500, maxY: 0 }, { w: 400, h: 300 }, 5);
  check(inset.dx === 295 && inset.dy === 5, `and kept the part margin from the edges (${JSON.stringify(inset)})`);
  const { parkParts } = await import("../src/lib/parkParts");
  const box = (w: number, h: number) => ({ minX: 5, minY: 5, maxX: 5 + w, maxY: 5 + h });
  const at = parkParts([box(30, 60), box(30, 60), box(10, 500)], { w: 200, h: 100 }, [], 2).map((d) => [d.dx + 5, d.dy + 5].join());
  check(at.join(" ") === "210,0 245,0 280,0", `full columns go on to the right (${at.join(" ")})`);

  // resize handles: free without Shift, proportions kept with it (corner or side)
  {
    const { resizeBy, anchorOf, keepsShape } = await import("../src/lib/anchor");
    const { sanitizePrefs: prefsOf } = await import("../src/lib/prefs");
    const A = await import("../src/lib/store");
    const was = A.getState().doc;
    const rect = (id: string, anchor?: [number, number]) => ({ kind: "vector", id, layerId: was.layers[0].id, name: id, paths: [{ closed: true, nodes: [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }] }], ...(anchor ? { anchor } : {}) }) as never;
    const of = (id: string) => anchorOf(A.getState().doc.items.filter((i) => i.id === id))?.join();
    A.addItems([rect("an1")]);
    A.updateItems(["an1"], (it) => ({ ...it, anchor: [1, 0] }));
    A.addItems([rect("an2"), rect("an3", [0.5, 0.5])]);
    check(of("an1") === "1,0" && of("an2") === "0,1", `a new object starts at the bottom left, whatever anchor was picked before (${of("an1")} ${of("an2")})`);
    check(of("an3") === "0.5,0.5", "a copy keeps the anchor it had");
    check(!prefsOf(null).centerAnchorOnImport && prefsOf({ centerAnchorOnImport: true }).centerAnchorOnImport, "pictures start there too, unless a center anchor was asked for");
    A.setState({ doc: was, selection: [] });
    const b = { minX: 0, minY: 0, maxX: 40, maxY: 20 };
    const tl: [number, number] = [0, 0];
    const free = resizeBy(b, 4, tl, { x: 60, y: 22 }, false);
    check(free.sx === 1.5 && Math.abs(free.sy - 1.1) < 1e-9, "a corner without Shift stretches freely");
    const kept = resizeBy(b, 4, tl, { x: 60, y: 22 }, true);
    check(kept.sx === 1.5 && kept.sy === 1.5 && kept.ox === 0 && kept.oy === 0, "a corner with Shift keeps the proportions, the larger change winning");
    const side = resizeBy(b, 3, tl, { x: 60, y: 5 }, false);
    check(side.sx === 1.5 && side.sy === 1, "a side without Shift changes only its own way");
    const sideKept = resizeBy(b, 3, tl, { x: 60, y: 5 }, true);
    check(sideKept.sx === 1.5 && sideKept.sy === 1.5 && sideKept.ox === 0 && sideKept.oy === 10, "a side with Shift scales the other way as much, about its middle");
    check([1, 3, 5, 7].every((h) => !keepsShape(h, false, true) && keepsShape(h, true, true)) && [0, 2, 4, 6].every((h) => keepsShape(h, false, true) && !keepsShape(h, false, false)), "the closed lock is for the corners; a side needs Shift");
    const bottom = resizeBy(b, 5, [1, 1], { x: 0, y: 30 }, true);
    check(bottom.sx === 1.5 && bottom.sy === 1.5 && bottom.ox === 40 && bottom.oy === 0, "a bottom side with Shift keeps a right-hand anchor's line");
    const shrink = resizeBy(b, 0, tl, { x: 30, y: 18 }, true);
    check(shrink.sx === shrink.sy && shrink.ox === 40 && shrink.oy === 20, "the top-left corner with Shift scales evenly about the far corner");
  }

  // skewing: the far side stays put, and a text's settings always say how its letters became what they are
  {
    const { skewBy, sideWay } = await import("../src/lib/anchor");
    const G = await import("../src/lib/geom");
    check(sideWay(1, 9, 2) === "skew" && sideWay(3, 2, -9) === "skew" && sideWay(1, 2, 9) === "size" && sideWay(7, -9, 2) === "size", "a side: along it skews, in or out resizes");
    check(sideWay(5, 3, 0) === null && sideWay(5, 8, 7) === "size" && sideWay(4, 9, 0) === "size", "a side: nothing until it's clear, a slant resizes, a corner always does");
    const b = { minX: 0, minY: 0, maxX: 40, maxY: 20 };
    const at = (h: number, dx: number, dy: number, x: number, y: number, steps = false) => { const { m, ox, oy } = skewBy(b, h, dx, dy, steps); return [ox + m[0] * (x - ox) + m[2] * (y - oy), oy + m[1] * (x - ox) + m[3] * (y - oy)].map((v) => Math.round(v * 1e6) / 1e6).join(); };
    check(at(1, 10, 5, 0, 0) === "10,0" && at(1, 10, 5, 0, 20) === "0,20", "skew: the top slides, the bottom stays");
    check(at(5, -6, 0, 40, 20) === "34,20" && at(5, -6, 0, 40, 0) === "40,0", "skew: the bottom slides, the top stays");
    check(at(3, 0, 8, 40, 20) === "40,28" && at(3, 0, 8, 0, 20) === "0,20", "skew: the right slides, the left stays");
    check(at(7, 9, -4, 0, 0) === "0,-4" && at(7, 9, -4, 40, 0) === "40,0", "skew: the left slides, the right stays");
    check(skewBy(b, 1, 11, 0, true).deg === -30 && skewBy(b, 1, 1e9, 0, false).deg === -80 && skewBy({ ...b, maxY: 0 }, 1, 9, 0, false).deg === 0, "skew: steps of 15°, 80° at most, and nothing on a flat line");
    const pts = [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 10 }, { x: 12, y: 10 }, { x: 0, y: 7 }];
    let it = { kind: "vector", id: "s", layerId: "a", name: "T", paths: [{ closed: true, pts }], text: { content: "A", font: "Arial", size: 10, bold: false, italic: false, letterSpacing: 1 } } as any;
    const honest = () => {
      const up = G.uprightText(it), k = it.text.size / 10, q = up.paths[0].pts;
      const back = G.bendPaths(up.paths, up.cx, up.cy, up.m)[0].pts;
      return q.every((p, i) => Math.hypot(p.x - q[0].x - k * (pts[i].x - pts[0].x), p.y - q[0].y - k * (pts[i].y - pts[0].y)) < 1e-6) && back.every((p, i) => Math.hypot(p.x - it.paths[0].pts[i].x, p.y - it.paths[0].pts[i].y) < 1e-6) && Math.abs(it.text.letterSpacing - k) < 1e-9;
    };
    const steps: [string, () => any][] = [["moved", () => G.translate(it, 5, 3)], ["turned", () => G.rotateAbout(it, 3, 4, 25)], ["skewed", () => G.skewAbout(it, 0, 9, [1, 0, 0.4, 1])], ["widened", () => G.scaleAbout(it, 1, 1, 1.7, 1)], ["turned again", () => G.rotateAbout(it, 0, 0, -70)], ["taller", () => G.scaleAbout(it, 1, 1, 1, 2.2)], ["skewed the other way", () => G.skewAbout(it, 2, 0, [1, -0.3, 0, 1])], ["doubled", () => G.scaleAbout(it, 0, 0, 2, 2)]];
    for (const [what, f] of steps) { it = f(); check(honest(), `skew: a text ${what} is re-drawn as it looks`); }
    const plain = G.scaleAbout(G.scaleAbout({ ...it, paths: [{ closed: true, pts }], text: { content: "A", font: "Arial", size: 10 } } as any, 0, 0, 2, 1), 0, 0, 1, 2) as any;
    check(plain.text.size === 20 && !("skew" in plain.text), "skew: wider, then as much taller, is just bigger");
    // a picture: every corner goes where the same steps take a plain point, however it lies
    for (const [fx, fy] of [[false, false], [true, false], [false, true], [true, true]]) {
      let pic = { kind: "image", id: "i", x: 10, y: 20, w: 40, h: 30, flipX: fx, flipY: fy } as any;
      const dots = { kind: "vector", id: "d", paths: [{ closed: true, pts: G.imageCorners(pic) }] } as any;
      let d = dots;
      const does: ((x: any) => any)[] = [(x) => G.skewAbout(x, 10, 50, [1, 0, -0.5, 1]), (x) => G.rotateAbout(x, 0, 0, 33), (x) => G.scaleAbout(x, 5, 5, 2.5, 1), (x) => G.scaleAbout(x, 0, 0, -1, 1), (x) => G.skewAbout(x, 3, 3, [1, 0.7, 0, 1]), (x) => G.translate(x, -4, 9)];
      does.forEach((f, n) => {
        pic = f(pic); d = f(d);
        const c = G.imageToWorld(pic), at = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => c({ x: pic.x + u * pic.w, y: pic.y + v * pic.h }));
        check(at.every((p, i) => Math.hypot(p.x - d.paths[0].pts[i].x, p.y - d.paths[0].pts[i].y) < 1e-6), `skew: a picture (mirrored ${fx} ${fy}) lies as it should after step ${n + 1}`);
      });
      const mid = { x: pic.x + pic.w / 2, y: pic.y + pic.h / 2 }, corner = G.imageCorners(pic)[0], b = G.itemBox(pic);
      const near = (k: number) => ({ x: mid.x + (corner.x - mid.x) * k, y: mid.y + (corner.y - mid.y) * k });
      check(G.hitItem(pic, near(0.97), 0) && !G.hitItem(pic, near(1.03), 0) && [[b.minX, b.minY], [b.maxX, b.minY]].some(([x, y]) => !G.hitItem(pic, { x, y }, 0)), "skew: a click hits the picture as it lies, not its box");
    }
    const lean = G.skewAbout({ kind: "image", id: "i", x: 0, y: 0, w: 40, h: 20 } as any, 0, 20, [1, 0, -0.5, 1]) as any;
    check(lean.w === 40 && lean.h === 20 && Math.abs(lean.skew + 0.5) < 1e-9 && lean.rotation === 0, "skew: the picture's own size stays");
    check(!("skew" in G.skewAbout(lean, 0, 20, [1, 0, 0.5, 1])), "skew: skewed back, it's a rectangle again");
    const { pictureFrame: frame } = await import("../src/lib/svg");
    const f = frame({ name: "", mime: "", b64: "", box: { x: 0, y: 0, w: 40, h: 20 }, fit: "none", m: { a: 1, b: 0, c: -0.5, d: 1, e: 0, f: 0 } }, 40, 20);
    check(Math.abs(f.skew + 0.5) < 1e-9 && f.w === 40 && f.h === 20 && f.x === -5, "SVG picture: its slant is kept");
  }

  // tangent circles: every answer touches all three; three equal separate circles have all 8
  {
    const { tangentCircles, touches, circleOf } = await import("../src/lib/tangent");
    const { shapePaths } = await import("../src/lib/geom");
    const three: [any, any, any] = [{ x: 0, y: 0, r: 10 }, { x: 40, y: 0, r: 10 }, { x: 20, y: 30, r: 10 }];
    const sol = tangentCircles(three);
    check(sol.length === 8, `three equal separate circles have 8 tangent circles (got ${sol.length})`);
    check(sol.every((c) => three.every((g) => touches(c, g, 1e-6))), "every tangent circle touches all three");
    const odd: [any, any, any] = [{ x: 3, y: 7, r: 4 }, { x: 31, y: 2, r: 9 }, { x: 18, y: 26, r: 2.5 }];
    const s2 = tangentCircles(odd);
    check(s2.length === 8 && s2.every((c) => odd.every((g) => touches(c, g, 1e-6))), `uneven circles: 8 that all touch (got ${s2.length})`);
    const line: [any, any, any] = [{ x: 0, y: 0, r: 5 }, { x: 20, y: 0, r: 5 }, { x: 40, y: 0, r: 5 }];
    const s3 = tangentCircles(line);
    check(s3.length > 0 && s3.every((c) => line.every((g) => touches(c, g, 1e-6))), `centers in a line still give touching circles (got ${s3.length})`);
    const nested: [any, any, any] = [{ x: 0, y: 0, r: 30 }, { x: 0, y: 0, r: 10 }, { x: 0, y: 20, r: 3 }];
    check(tangentCircles(nested).every((c) => nested.every((g) => touches(c, g, 1e-6))), "nested circles: whatever comes back touches all three");
    const ring = { kind: "vector", id: "c", layerId: "", name: "", paths: shapePaths({ type: "ellipse", x: 10, y: 20, w: 30, h: 30, radius: 0, sides: 0, inner: 0 }) } as any;
    const c = circleOf(ring);
    check(c && Math.abs(c.x - 25) < 0.01 && Math.abs(c.y - 35) < 0.01 && Math.abs(c.r - 15) < 0.05, "an ellipse shape drawn round is a circle");
    const oval = { ...ring, paths: shapePaths({ type: "ellipse", x: 10, y: 20, w: 30, h: 20, radius: 0, sides: 0, inner: 0 }) };
    check(circleOf(oval) === null, "an oval isn't a circle");
    const box = { ...ring, paths: shapePaths({ type: "rect", x: 0, y: 0, w: 20, h: 20, radius: 0, sides: 0, inner: 0 }) };
    check(circleOf(box) === null, "a square isn't a circle");
  }

  // box selection that touches: real outlines, not just the object's box
  {
    const { touchesBox, shapePaths } = await import("../src/lib/geom");
    const ring = { kind: "vector", id: "r", layerId: "", name: "", paths: shapePaths({ type: "ellipse", x: 0, y: 0, w: 40, h: 40, radius: 0, sides: 0, inner: 0 }) } as any;
    check(touchesBox(ring, { minX: 35, minY: 15, maxX: 50, maxY: 25 }), "a box across a circle's edge touches it");
    check(!touchesBox(ring, { minX: 0, minY: 0, maxX: 4, maxY: 4 }), "a box in the empty corner of a circle's bounds doesn't touch it");
    check(!touchesBox(ring, { minX: 15, minY: 15, maxX: 25, maxY: 25 }), "a box inside a line circle doesn't touch it");
    check(touchesBox(ring, { minX: 15, minY: 15, maxX: 25, maxY: 25 }, true), "a box inside a filled circle touches it");
    check(touchesBox(ring, { minX: -10, minY: -10, maxX: 50, maxY: 50 }), "a box round the whole circle touches it");
    check(!touchesBox(ring, { minX: 60, minY: 0, maxX: 70, maxY: 10 }), "a box off to the side doesn't");
    const pic = { kind: "image", id: "i", layerId: "", name: "", x: 0, y: 0, w: 20, h: 10, rotation: 45 } as any;
    check(touchesBox(pic, { minX: 9, minY: 4, maxX: 11, maxY: 6 }), "a box in the middle of a rotated picture touches it");
    check(!touchesBox(pic, { minX: -0.6, minY: -5.6, maxX: 0.4, maxY: -4.6 }), "a box in a rotated picture's empty corner doesn't");
  }

  // Customize Shortcuts: key presses read by place, the user's keys over the style's, clashes, kept keys
  {
    const sc = await import("../src/lib/shortcuts");
    const ev = (code: string, m: Partial<KeyboardEvent> = {}) => ({ code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...m });
    check(sc.accelFromEvent(ev("KeyK", { metaKey: true, shiftKey: true }), true) === "CmdOrCtrl+Shift+K", "⇧⌘K reads as CmdOrCtrl+Shift+K");
    check(sc.accelFromEvent(ev("KeyE", { altKey: true }), true) === "Alt+E", "⌥E reads as Alt+E (not the accent it types)");
    const zk = (key: string, m = {}) => sc.plainZoom({ key, metaKey: false, ctrlKey: false, altKey: false, ...m });
    check(zk("+") === "view.zoomIn" && zk("=") === "view.zoomIn" && zk("-") === "view.zoomOut" && zk("_") === "view.zoomOut" && zk("a") === null && zk("-", { ctrlKey: true }) === null, "+ and - on their own zoom (PiLight#199)");
    check(["CmdOrCtrl+Shift+0", "CmdOrCtrl+Shift+,"].every((k) => sc.menuMisses(k, true) && !sc.menuMisses(k, false)) && !["CmdOrCtrl+0", "CmdOrCtrl+Shift+A", "CmdOrCtrl+Shift+Tab"].some((k) => sc.menuMisses(k, true)), "Linux's menus miss Shift + a digit or a sign (PiLight#207)");
    check(sc.accelFromEvent(ev("ShiftLeft", { shiftKey: true }), true) === null, "a modifier on its own isn't a key");
    check(sc.accelFromEvent({ ...ev("KeyQ", { ctrlKey: true }), key: "a" }, false) === "CmdOrCtrl+A", "an AZERTY A is A, not Q (PiLight#119)");
    check(sc.accelFromEvent({ ...ev("KeyW", {}), key: "z" }, false) === "Z" && sc.accelFromEvent({ ...ev("KeyQ", {}), key: "ф" }, false) === "Q", "a layout's own letter; a letter that isn't A–Z keeps the key's place");
    check(sc.normAccel("Cmd+Shift+z", true) === "CmdOrCtrl+Shift+Z" && sc.normAccel("Shift+CmdOrCtrl+Z", true) === "CmdOrCtrl+Shift+Z", "keys written either way match");
    check(sc.isMenuKey("CmdOrCtrl+J") && sc.isMenuKey("Alt+J") && sc.isMenuKey("F5") && !sc.isMenuKey("J") && !sc.isMenuKey("Shift+J"), "only ⌘ / Alt / function keys go on the menus");
    check(sc.reservedKey("CmdOrCtrl+C", true) === "Copy" && sc.reservedKey("Left", true) && !sc.reservedKey("CmdOrCtrl+J", true), "Copy and the arrows are kept");
    const items: [string, string, string][] = [["arrange.group", "Group", "CmdOrCtrl+G"], ["arrange.flipH", "Flip Horizontal", ""]];
    const base = sc.effectiveKeys(items, false, {});
    check(base["arrange.group"][0] === "CmdOrCtrl+G" && base["tool.rect"].includes("R") && base["laser.start"].length === 1, "the style's keys: menus, tools and laser");
    const mine = sc.effectiveKeys(items, false, { "arrange.flipH": "H", "tool.pan": "", "arrange.group": "" });
    check(mine["arrange.flipH"][0] === "H" && !mine["tool.pan"].length && !mine["arrange.group"].length, "the user's keys replace the style's, \"\" is none");
    const menuIds = new Set(items.map(([i]) => i));
    check(sc.commandForKey(mine, menuIds, "H", false) === "arrange.flipH", "a single key given to a menu command works on the design");
    check(sc.commandForKey(base, menuIds, "CmdOrCtrl+G", true) === null, "a menu's own key is left to the menu");
    check(sc.commandForKey(base, new Set(), "CmdOrCtrl+G", true) === "arrange.group", "where the menus don't get their keys (Windows), the page runs them");
    const blocked = "Couldn't send to the laser: No route to host (os error 65) (192.168.1.12)";
    check(sc.maybeNoLocalNetwork(blocked, true) && !sc.maybeNoLocalNetwork(blocked, false) && !sc.maybeNoLocalNetwork("Nothing answered (os error 60)", true), "only a Mac's \"No route to host\" points to its Local Network permission");
    const first = sc.oncePerPress();
    check(first("edit.duplicate", "key", 0) && !first("edit.duplicate", "menu", 20), "a press both the page and the menu get counts once");
    check(first("edit.duplicate", "key", 40) && first("edit.duplicate", "menu", 900), "a held key repeats, and the menu works again after it");
    check(sc.commandForKey(base, menuIds, "R", true) === null && sc.commandForKey(base, menuIds, "R", false) === "tool.rect", "single keys only on the design");
    const laser = base["laser.start"][0];
    check(sc.commandForKey(base, menuIds, laser, true) === "laser.start", "a laser key works anywhere");
    const p = { code: "KeyP", key: "π", metaKey: true, ctrlKey: false, altKey: true, shiftKey: true };
    const plug = sc.effectiveKeys([["tools.plugins", "Plugins", "CmdOrCtrl+Alt+Shift+P"]], false, {});
    check(sc.commandForKey(plug, new Set(), sc.accelFromEvent(p, true)!, true) === "tools.plugins" && sc.commandForKey(plug, new Set(), sc.accelFromEvent({ ...p, altKey: false }, true)!, true) === null, "⌥⇧⌘P opens the Plugins window on a Mac");
    check(sc.accelFromEvent({ ...p, key: "P", metaKey: false, ctrlKey: true }, false) === sc.accelFromEvent(p, true), "and Ctrl+Alt+Shift+P elsewhere");
    check(sc.keyUsers(base, "r", "tool.select").includes("tool.rect"), "a clash names the command that has the key");
    check(!sc.commandList([["app.about", "About PiLight", ""]]).some((c) => c.id === "app.about"), "About PiLight isn't offered a key");
    const names = sc.commandList(items);
    check(names.some((c) => c.id === "laser.frame") && names.some((c) => c.id === "tool.text") && names[0].id === "arrange.group", "every command is listed, menus first");
  }

  {
    // a LightBurn circle saved as a path whose edges lie on 0: LightBurn leaves out a handle's coordinate when it's 0
    // (issue 83: the circle came in with flat sides)
    {
      const { parseLbrn } = await import("../src/lib/lbrn");
      const k = 22.385763, K = 77.614237;
      const round = (shape: string) => {
        const it = parseLbrn(`<?xml version="1.0"?><LightBurnProject><Shape Type="Path" CutIndex="0" VertID="0" PrimID="0"><XForm>1 0 0 1 10 10</XForm>${shape}</Shape></LightBurnProject>`).items[0];
        if (it?.kind !== "vector") return 99;
        return Math.max(...it.paths.flatMap((pa) => pa.pts.map((q) => Math.abs(Math.hypot(q.x - 60, q.y + 60) - 50))));
      };
      const now = round(`<VertList>V0 50c0y${K}c1y${k}V50 100c0x${K}c0y100c1x${k}c1y100V100 50c0x100c0y${k}c1x100c1y${K}V50 0c0x${k}c1x${K}</VertList><PrimList>B0 1B1 2B2 3B3 0</PrimList>`);
      const old = round(`<V vx="0" vy="50" c0y="${K}" c1y="${k}"/><V vx="50" vy="100" c0x="${K}" c0y="100" c1x="${k}" c1y="100"/><V vx="100" vy="50" c0x="100" c0y="${k}" c1x="100" c1y="${K}"/><V vx="50" vy="0" c0x="${k}" c1x="${K}"/><P T="B" p0="0" p1="1"/><P T="B" p0="1" p1="2"/><P T="B" p0="2" p1="3"/><P T="B" p0="3" p1="0"/>`);
      check(now < 0.05 && old < 0.05, `a LightBurn circle touching 0 stays round, .lbrn2 and .lbrn (${now.toFixed(3)}, ${old.toFixed(3)} mm off)`);
      const flat = parseLbrn(`<LightBurnProject><Shape Type="Path" CutIndex="0"><VertList>V0 0c0x1c1x1V9 0c0x1c1x1V9 9c0x1c1x1</VertList><PrimList>L0 1L1 2L2 0</PrimList></Shape></LightBurnProject>`).items[0];
      check(flat?.kind === "vector" && flat.paths[0].nodes!.every((n) => !n.in && !n.out), "corners LightBurn marks as having no handles get none");
    }
    // LightBurn barcodes come in as barcodes PiLight can make again (Zint's type numbers), the rest are skipped with a note
    const { parseLbrn } = await import("../src/lib/lbrn");
    const p = parseLbrn(`<?xml version="1.0"?><LightBurnProject AppVersion="1.7" FormatVersion="1">
<Shape Type="BarCode" CutIndex="0" W="18" H="18" Content="https://example.com/" BarCodeType="58" Option_1="4"><XForm>0.5 0 0 0.5 60 150</XForm></Shape>
<Shape Type="BarCode" CutIndex="1" W="40" H="15" Content="9638507" BarCodeType="13"><XForm>1 0 0 1 20 20</XForm></Shape>
<Shape Type="BarCode" CutIndex="1" W="40" H="15" Content="SN-1" BarCodeType="71"><XForm>1 0 0 1 20 20</XForm></Shape>
<Shape Type="BarCode" CutIndex="1" W="40" H="15" Content="x" BarCodeType="92"><XForm>1 0 0 1 20 20</XForm></Shape>
</LightBurnProject>`);
    const bars = p.items.filter((i) => i.kind === "barcode") as Extract<(typeof p.items)[number], { kind: "barcode" }>[];
    check(bars.map((b) => b.barKind).join() === "qr,ean8,datamatrix", "LightBurn QR, EAN (8 digits) and Data Matrix read as barcodes");
    check(bars[0].ec === "H" && Math.abs(bars[0].w - 9) < 1e-9 && bars[0].cx === 60, "QR error correction, size and place from the file");
    check(p.warnings.some((w) => w.includes("barcode of a kind PiLight doesn't make")), "an Aztec code is skipped with a note");
  }

  // the open laser tab and the ruler numbers can be read on every theme's surround
  {
    const { BUILTIN_THEMES, contrast, onCanvas } = await import("../src/lib/themes");
    const solid = (c: string) => c.replace(/^rgba\((\d+), (\d+), (\d+).*/, "rgb($1, $2, $3)");
    const low = BUILTIN_THEMES.filter((t) => {
      const o = onCanvas(t.colors), bg = t.colors["canvas-bg"];
      return (contrast(o["on-canvas"], bg) ?? 0) < 4.5 || (contrast(solid(o["on-canvas-muted"]), bg) ?? 0) < 3;
    });
    check(!low.length, `tab and ruler text readable in every theme ${low.map((t) => t.id).join()}`);
    const denim = BUILTIN_THEMES.find((t) => t.id === "denim-apron")!;
    check(onCanvas(denim.colors)["on-canvas"] === "#ffffff", "Denim Apron's open tab has white text on its blue");
  }

  // the library tells cuts from other lines
  {
    const { DEFAULT_SETTINGS, importLightBurn, libraryType, libraryTypePatch, normalizeEntry, settingsToApply, typeAndName } = await import("../src/lib/library");
    const of = (name: string | undefined, mode = "line", more = {}) => normalizeEntry({ name, settings: { ...DEFAULT_SETTINGS, mode } as any, ...more } as any) as any;
    const label = (...a: Parameters<typeof of>) => typeAndName(of(...a));
    check(label("Cut") === "Cut" && label("Cut (10 W)") === "Cut · 10 W" && label("Cut; Mind the heat") === "Cut · Mind the heat", "settings named Cut become cuts, without the word twice");
    check(label("Kiss cut") === "Cut · Kiss cut" && label("Thin Sheet") === "Line · Thin Sheet" && label("") === "Line" && label("Cut-out") === "Line · Cut-out", "other lines stay lines");
    check(label("Cut", "fill") === "Fill · Cut" && of("Cut", "fill").cut === undefined, "only lines are cuts");
    check(label(undefined, "line", { operation: "Cut" }) === "Cut" && label(undefined, "line", { operation: "Score" }) === "Line · Score", "older files' operation read as Cut or Line");
    const kept = normalizeEntry({ ...of("x"), name: "Cut lines" });
    check(libraryType(kept) === "line" && kept.name === "Cut lines", "a setting the user made a Line stays one");
    const c = of("Cut");
    check(JSON.stringify(normalizeEntry(c)) === JSON.stringify(c), "reading a library again changes nothing");
    const line = { ...c, ...libraryTypePatch(c, "line") }, fill = { ...c, ...libraryTypePatch(c, "fill") };
    check(libraryType(line) === "line" && libraryType(fill) === "fill" && libraryTypePatch(fill, "cut").settings.mode === "line", "the type can be changed");
    check(settingsToApply(c.settings).mode === "line", "a cut runs as a line");
    const S = await import("../src/lib/store"), A = await import("../src/lib/libraryActions"), M = await import("../src/lib/layerMode");
    const { differences } = await import("../src/lib/library"), { findLayer, subKey } = await import("../src/lib/subLayers");
    const lay = S.makeLayer(0);
    S.setState({ doc: { ...S.getState().doc, layers: [lay] }, activeLayerId: lay.id });
    const now = (k = lay.id) => findLayer(S.getState().doc.layers, k)!;
    const entry = { ...c, id: "cut1", material: "Ply", thickness: 3, machineId: "", machineName: "", notes: "", tested: false, source: "user", created: "", updated: "" };
    check(M.modeChoice(now()) === "line", "a new layer is a Line");
    S.setState({ library: { version: 1, entries: [entry] } });
    A.applyEntry(lay.id, entry);
    check(M.modeChoice(now()) === "cut" && now().mode === "line" && !differences(now(), entry).length, "a Cut from the library makes the layer a Cut, which runs as a line");
    S.updateLayer(lay.id, M.modePatch("line"));
    check(M.modeChoice(now()) === "line" && differences(now(), entry).join() === "mode", "changing Cut to Line shows as a changed type");
    A.updateEntryFromLayer("cut1", lay.id);
    check(libraryType(S.getState().library.entries[0]) === "line", "Update entry takes the layer's type");
    for (const want of ["cut", "line", "fill"] as const) {
      S.updateLayer(lay.id, M.modePatch(want));
      A.saveLayerAsEntry(lay.id, { material: "Ply", thickness: 3, name: "", notes: "" });
      check(libraryType(S.getState().library.entries.at(-1)!) === want, `a ${want} layer is saved as a ${want} setting`);
    }
    // kerf: saved with cuts only, and a cut saved without one sets 0
    S.updateLayer(lay.id, { ...M.modePatch("cut"), kerfOffset: 0.1 });
    check(differences(now(), entry).join() === "kerfOffset", "a kerf the setting doesn't have shows as changed");
    A.saveLayerAsEntry(lay.id, { material: "Ply", thickness: 3, name: "", notes: "" });
    const withKerf = S.getState().library.entries.at(-1)!;
    A.applyEntry(lay.id, entry);
    check(now().kerfOffset === 0 && !differences(now(), entry).length, "a Cut without a kerf sets it to 0");
    A.applyEntry(lay.id, withKerf);
    check(withKerf.settings.kerfOffset === 0.1 && now().kerfOffset === 0.1, "a Cut brings its kerf");
    S.updateLayer(lay.id, M.modePatch("line"));
    A.saveLayerAsEntry(lay.id, { material: "Ply", thickness: 3, name: "", notes: "" });
    check(S.getState().library.entries.at(-1)!.settings.kerfOffset === 0, "a Line is saved without a kerf");
    // the Box Maker's layer
    let box = S.cutLayerFor(0.15, "Box");
    check(box.id === lay.id && box.layers.length === 1 && M.modeChoice(box.layers[0]) === "cut" && box.layers[0].kerfOffset === 0.15, "a box goes on the current layer while it's empty");
    const before = S.getState().doc;
    S.setState({ doc: { ...before, items: [{ kind: "vector", id: "v", layerId: lay.id, name: "v", paths: [] }] } });
    box = S.cutLayerFor(0.15, "Box");
    check(box.layers.length === 2 && box.id !== lay.id && box.layers[0] === before.layers[0] && box.layers[1].kerfOffset === 0.15 && box.layers[1].speed === now().speed, "a layer in use keeps its kerf: the box gets its own");
    S.setState({ doc: before });
    S.updateLayer(lay.id, M.modePatch("cut"));
    S.addSubLayer(lay.id);
    const key = subKey(lay.id, S.getState().doc.layers[0].subs![0].id);
    check(M.modeChoice(now(key)) === "line", "a new sub-layer is a Line, under a Cut too");
    A.applyEntry(key, entry);
    check(M.modeChoice(now(key)) === "cut", "a Cut can go on a sub-layer");
    const { subs: _s, ...plain } = JSON.parse(JSON.stringify(now()));
    check(M.modeChoice(plain) === "cut", "a saved project keeps Cut");
    const lb = importLightBurn(`<LightBurnLibrary><Material name="Ply"><Entry Thickness="3" Desc="Cut"><CutSetting type="Cut"><speed Value="10"/></CutSetting></Entry><Entry Thickness="3" Desc="Score"><CutSetting type="Cut"><speed Value="90"/></CutSetting></Entry></Material></LightBurnLibrary>`, null).entries;
    const lk = importLightBurn(`<LightBurnLibrary><Material name="Ply">${[["Cut", "0.05"], ["Cut", "-0.1"], ["Cut", "0"], ["Scan", "0.05"]].map(([k, v]) => `<Entry Thickness="3" Desc="Edge"><CutSetting type="${k}"><kerf Value="${v}"/></CutSetting></Entry>`).join("")}</Material></LightBurnLibrary>`, null).entries;
    check(lk.map((e) => `${libraryType(e)} ${e.settings.kerfOffset}`).join() === "cut 0.05,cut -0.1,line 0,fill 0", "LightBurn library settings bring their kerf offset, as Cut");
    const { parseLbrn } = await import("../src/lib/lbrn");
    const lp = parseLbrn(`<LightBurnProject>${[["Cut", "0.038"], ["Cut", "-0.1"], ["Cut", "0"], ["Scan", "0.05"]].map(([k, v], i) => `<CutSetting type="${k}"><index Value="${i}"/><kerf Value="${v}"/><SubLayer type="Cut" index="1"><kerf Value="0.2"/></SubLayer></CutSetting>`).join("")}</LightBurnProject>`);
    check(lp.layers.map((l) => `${M.modeChoice(l.settings as any)} ${l.settings.kerfOffset ?? 0}`).join() === "cut 0.038,cut -0.1,line 0,fill 0", "LightBurn designs bring their kerf offset, as Cut layers");
    check(lp.layers.every((l) => l.subs[0].cut && l.subs[0].kerfOffset === 0.2), "and so do their sub-layers");
    // LightBurn's minimum power: the power in corners. 0 (files from lasers without it), one as high as the power, and
    // rows leave it unset: the same as Power
    const mins = [["Cut", "20", "60"], ["Cut", "0", "60"], ["Cut", "60", "60"], ["Scan", "20", "60"], ["Offset", "20", "60"]];
    const cutOf = ([k, lo, hi]: string[], i: number) => `<CutSetting type="${k}"><index Value="${i}"/><minPower Value="${lo}"/><maxPower Value="${hi}"/></CutSetting>`;
    const cm = importLightBurn(`<LightBurnLibrary><Material name="Ply">${mins.map((c, i) => `<Entry Thickness="3" Desc="Edge">${cutOf(c, i)}</Entry>`).join("")}</Material></LightBurnLibrary>`, null).entries;
    const pm = parseLbrn(`<LightBurnProject>${mins.map(cutOf).join("")}</LightBurnProject>`);
    check(cm.map((e) => e.settings.cornerPower ?? "-").join() === "20,-,-,-,20" && pm.layers.map((l) => l.settings.cornerPower ?? "-").join() === "20,-,-,-,20", "LightBurn's minimum power comes in as the power in corners");
    // two tubes: which burn, and the second's powers. One that burns alone gives the layer its powers
    const tube = (e1: number, e2: number) => `<minPower Value="10"/><maxPower Value="20"/><minPower2 Value="15"/><maxPower2 Value="30"/><enableLaser1 Value="${e1}"/><enableLaser2 Value="${e2}"/>`;
    const tubes = [[1, 0], [0, 1], [1, 1]].map(([a, b], i) => `<CutSetting type="Cut"><index Value="${i}"/>${tube(a, b)}</CutSetting>`);
    const said = (s: any) => [s.laserSource || "1", s.cornerPower, s.powerMax, s.cornerPower2 ?? "-", s.power2 ?? "-"].join(" ");
    const want2 = "1 10 20 - -,2 15 30 - -,both 10 20 15 30";
    check(parseLbrn(`<LightBurnProject>${tubes.join("")}</LightBurnProject>`).layers.map((l) => said(l.settings)).join() === want2, "LightBurn designs bring which tubes burn, and their powers");
    const tl = importLightBurn(`<LightBurnLibrary><Material name="Ply">${tubes.map((c) => `<Entry Thickness="3" Desc="Edge">${c}</Entry>`).join("")}</Material></LightBurnLibrary>`, null).entries;
    check(tl.map((e) => said(e.settings)).join() === want2, "and so do its libraries");
    A.applyEntry(lay.id, { ...tl[2], id: "both" });
    check(now().power2 === 30 && !differences(now(), tl[2]).length, "a setting for both tubes goes on a layer");
    S.updateLayer(lay.id, { power2: 40 });
    check(differences(now(), tl[2]).includes("power2"), "a changed second power shows");
    A.applyEntry(lay.id, entry);
    check(now().power2 === undefined && now().cornerPower2 === undefined, "a setting without a second power takes it off again");
    A.applyEntry(lay.id, { ...entry, id: "low", settings: { ...entry.settings, powerMax: 60, cornerPower: 20 } } as any);
    check(now().cornerPower === 20, "a material sets it");
    A.applyEntry(lay.id, entry);
    check(now().cornerPower === undefined && !differences(now(), entry).length, "and a material without it takes it off again");
    S.updateLayer(lay.id, { cornerPower: 10 });
    check(differences(now(), entry).join() === "cornerPower", "one the setting doesn't have shows as changed");
    S.updateLayer(lay.id, { cornerPower: undefined });
    const lt = importLightBurn(`<LightBurnLibrary><Material name="Gold">${[["Base", "14K Rose", "Scan"], ["Cut", "10-14K Cut", "Cut"], ["Thin Sheet", "Cut", "Cut"], ["Dark", "General", "Scan"]].map(([d, n, k]) => `<Entry Thickness="-1.0000" Desc="${d}" NoThickTitle="${n}"><CutSetting type="${k}"><speed Value="10"/></CutSetting></Entry>`).join("")}</Material></LightBurnLibrary>`, null).entries;
    check(lt.map((e) => typeAndName(e)).join("|") === "Fill · 14K Rose, Base|Cut · 10-14K|Cut · Thin Sheet|Fill · Dark", "LightBurn's titles tell settings apart and say which are cuts");
    check(lb.map((e) => libraryType(e)).join() === "cut,line", "LightBurn settings named Cut come in as cuts");
    const air = importLightBurn(`<LightBurnLibrary><Material name="Sample Board"><Entry Thickness="3" Desc="Cut"><CutSetting type="Cut"><speed Value="12"/><runBlower Value="0"/></CutSetting></Entry><Entry Thickness="3" Desc="Engrave"><CutSetting type="Scan"><speed Value="180"/></CutSetting></Entry><Entry Thickness="3" Desc="Score"><CutSetting type="Cut"><speed Value="40"/><runBlower Value="1"/></CutSetting></Entry><Entry Thickness="3" Desc="Mark"><CutSetting type="Scan"><speed Value="90"/><airassist Value="0"/></CutSetting></Entry></Material></LightBurnLibrary>`, null).entries;
    check(air.map((e) => e.settings.airAssist).join() === "false,true,true,false", "LightBurn air assist comes from runBlower, and stays on when LightBurn left it out");
    const { mergeLightBurn, forModel } = await import("../src/lib/library");
    const first = forModel(importLightBurn(`<LightBurnLibrary><Material name="Sample Board"><Entry Thickness="3" Desc="Cut"><CutSetting type="Cut"><speed Value="12"/><runBlower Value="0"/></CutSetting></Entry></Material></LightBurnLibrary>`, null).entries, "Example", "Laser");
    const once = mergeLightBurn([], first);
    const twice = mergeLightBurn(once.entries, forModel(importLightBurn(`<LightBurnLibrary><Material name="Sample Board"><Entry Thickness="3" Desc="Cut"><CutSetting type="Cut"><speed Value="15"/><runBlower Value="0"/></CutSetting></Entry><Entry Thickness="3" Desc="Engrave"><CutSetting type="Scan"><speed Value="180"/></CutSetting></Entry></Material></LightBurnLibrary>`, null).entries, "Example", "Laser"));
    check(once.added === 1 && once.updated === 0 && twice.added === 1 && twice.updated === 1 && twice.entries.length === 2, "a second LightBurn import updates the matching setting and adds only the new one");
    check(twice.entries[0].id === once.entries[0].id && twice.entries[0].settings.speed === 15 && twice.entries[0].settings.airAssist === false, "the updated setting keeps its id and takes the new speed and air");
    const other = mergeLightBurn(twice.entries, forModel(first, "Example", "Other"));
    check(other.added === 1 && other.entries.length === 3, "the same library for another laser model is a separate setting");
    const mine = { ...once.entries[0], id: "mine", source: "user" as const, settings: { ...once.entries[0].settings, speed: 9 } };
    const keptUser = mergeLightBurn([mine], first);
    check(keptUser.added === 1 && keptUser.entries[0].settings.speed === 9, "a setting the user saved is not overwritten by a LightBurn import");
  }

  // LightBurn art libraries (.lbart): names and shapes, from a small made-up file
  {
    const { parseLbart } = await import("../src/lib/lbart");
    const { parseLbrn } = await import("../src/lib/lbrn");
    const { importLightBurn } = await import("../src/lib/library");
    const { readFileSync } = await import("node:fs");
    const lib = await parseLbart(new Uint8Array(readFileSync("scripts/fixtures/example-art.lbart")));
    check(lib.map((x) => x.name).join() === "Badge,Ring", "an art library lists each design by name");
    const badge = parseLbrn(lib[0].xml), ring = parseLbrn(lib[1].xml);
    check(badge.items.length === 1 && badge.items[0].kind === "vector" && ring.items.length === 1, "each design's shapes come in as vectors");
    const clb = importLightBurn(readFileSync("scripts/fixtures/example-materials.clb", "utf8"), null).entries;
    check(clb.length === 6 && clb.filter((e) => !e.settings.airAssist).length === 3, "the example library keeps air off where LightBurn has it off");
    check(clb.filter((e) => e.name === "Score").length === 2 && new Set(clb.filter((e) => e.name === "Score").map((e) => e.linkPath)).size === 2, "two settings that share a name both come in, each with LightBurn's path");
    const { mergeLightBurn, forModel } = await import("../src/lib/library");
    const tagged = forModel(clb, "Example", "Laser");
    const again = mergeLightBurn(mergeLightBurn([], tagged).entries, tagged);
    check(again.added === 0 && again.updated === 6 && again.entries.length === 6, "importing the example library again creates no duplicates");
    const older = tagged.map(({ linkPath, ...e }) => e);
    const upgraded = mergeLightBurn(older, tagged);
    check(upgraded.added === 0 && upgraded.updated === 6 && upgraded.entries.length === 6 && upgraded.entries.every((e, i) => e.id === older[i].id) && upgraded.entries.filter((e) => e.name === "Score").every((e) => e.linkPath), "a library imported before paths were kept still updates in place");
    const oldWay = older.map((e, i) => ({ ...e, id: `old${i}` }));
    const duplicated = [...oldWay, ...oldWay.map((e, i) => ({ ...e, id: `dup${i}`, photos: i === 0 ? [{ id: "p", note: "", taken: "" }] : e.photos }))];
    const cleaned = mergeLightBurn(duplicated, tagged);
    check(cleaned.entries.length === tagged.length && cleaned.entries.filter((e) => e.name === "Score").length === 2, "a library imported twice the old way ends up with one copy per setting after re-import");
    check(cleaned.entries.some((e) => e.id === "dup0" && e.photos?.length === 1), "the kept copy is the one with photos, and it keeps its id");

    const twinXml = (a: number, b: number) => `<LightBurnLibrary><Material name="Sample Board"><Entry Thickness="3" Desc="Score"><CutSetting type="Cut"><speed Value="${a}"/></CutSetting></Entry><Entry Thickness="3" Desc="Score"><CutSetting type="Cut"><speed Value="${b}"/></CutSetting></Entry></Material></LightBurnLibrary>`;
    const twins = forModel(importLightBurn(twinXml(20, 80), null).entries, "Example", "Laser");
    const firstTwins = mergeLightBurn([], twins);
    check(firstTwins.added === 2 && firstTwins.entries.length === 2 && firstTwins.entries.map((e) => e.settings.speed).sort((x, y) => x - y).join() === "20,80", "a first import keeps two settings that share a name when the file has no LightBurn path");

    const againTwins = mergeLightBurn(firstTwins.entries.map((e, i) => ({ ...e, photos: i === 0 ? [{ id: "p", note: "", taken: "" }] : e.photos, favoriteFor: i === 1 ? ["m1"] : e.favoriteFor })), twins);
    check(againTwins.added === 0 && againTwins.updated === 2 && againTwins.entries.length === 2 && againTwins.entries[0].id === firstTwins.entries[0].id && againTwins.entries[1].id === firstTwins.entries[1].id && againTwins.entries[0].settings.speed === 20 && againTwins.entries[1].settings.speed === 80 && againTwins.entries[0].photos?.[0]?.id === "p" && againTwins.entries[1].favoriteFor?.includes("m1"), "re-importing two same-name settings with no LightBurn path keeps both ids, speeds, photos and stars");

    const unrelated = mergeLightBurn(againTwins.entries, forModel(importLightBurn(`<LightBurnLibrary><Material name="Other Board"><Entry Thickness="2" Desc="Cut"><CutSetting type="Cut"><speed Value="12"/></CutSetting></Entry></Material></LightBurnLibrary>`, null).entries, "Example", "Laser"));
    check(unrelated.added === 1 && unrelated.updated === 0 && unrelated.entries.filter((e) => e.name === "Score").length === 2 && unrelated.entries.some((e) => e.id === firstTwins.entries[0].id && e.settings.speed === 20) && unrelated.entries.some((e) => e.id === firstTwins.entries[1].id && e.settings.speed === 80), "an unrelated library for the same laser leaves the other settings alone");

    const doubled = [...twins.map((e, i) => ({ ...e, id: `one${i}` })), ...twins.map((e, i) => ({ ...e, id: `two${i}`, settings: { ...e.settings, speed: e.settings.speed + 1 } }))];
    const folded = mergeLightBurn(doubled, twins);
    check(folded.added === 0 && folded.updated === 2 && folded.entries.length === 2 && folded.entries.every((e) => e.id === "one0" || e.id === "one1") && folded.entries.map((e) => e.settings.speed).sort((a, b) => a - b).join() === "20,80", "a library duplicated by an earlier import collapses back to one copy per setting, and those copies take the new speeds");

    const stale = [
      { ...twins[0], id: "stale0", settings: { ...twins[0].settings, speed: 10 } },
      { ...twins[0], id: "stale1", settings: { ...twins[0].settings, speed: 20 }, photos: [{ id: "p", note: "", taken: "" }] },
    ];
    const synced = mergeLightBurn(stale, twins.slice(0, 1).map((e) => ({ ...e, settings: { ...e.settings, speed: 50 } })));
    check(synced.entries.length === 1 && synced.entries[0].id === "stale1" && synced.entries[0].settings.speed === 50 && synced.entries[0].photos?.length === 1, "re-import writes the new speed onto the copy that is kept");

    const pathA = { ...twins[0], id: "pathA", linkPath: "Sample Board/3/Score", settings: { ...twins[0].settings, speed: 20 } };
    const pathB = { ...twins[0], id: "pathB", linkPath: "Sample Board/3/Score-light", settings: { ...twins[0].settings, speed: 80 } };
    const legacy = { ...twins[0], id: "legacy", settings: { ...twins[0].settings, speed: 10 } };
    delete (legacy as { linkPath?: string }).linkPath;
    const bridged = mergeLightBurn([legacy, pathA, pathB], forModel(importLightBurn(`<LightBurnLibrary><Material name="Sample Board"><Entry Thickness="3" Desc="Score"><CutSetting type="Cut"><speed Value="21"/><LinkPath Value="Sample Board/3/Score"/></CutSetting></Entry><Entry Thickness="3" Desc="Score"><CutSetting type="Cut"><speed Value="81"/><LinkPath Value="Sample Board/3/Score-light"/></CutSetting></Entry></Material></LightBurnLibrary>`, null).entries, "Example", "Laser"));
    check(bridged.entries.some((e) => e.id === "pathA") && bridged.entries.some((e) => e.id === "pathB") && bridged.entries.filter((e) => e.linkPath).length === 2, "a legacy entry does not join two settings that already have different LightBurn paths");

    // imported settings changed in PiLight since (updateEntry sets `updated`)
    const tuned = { ...twins[0], id: "tuned", notes: "mine", updated: "2099", settings: { ...twins[0].settings, speed: 33 } };
    const one = twins.slice(0, 1), keptOne = mergeLightBurn([tuned], one), keptBoth = mergeLightBurn([{ ...twins[0], id: "plain", settings: { ...twins[0].settings, speed: 1 } }, tuned], one);
    check(keptOne.kept === 1 && keptOne.added === 0 && keptOne.updated === 0 && keptOne.entries.length === 1 && keptOne.entries[0].settings.speed === 33 && keptOne.entries[0].notes === "mine", "an imported setting changed in PiLight isn't overwritten or added again");
    check(keptBoth.entries.map((e) => `${e.id} ${e.settings.speed}`).join() === "plain 20,tuned 33" && !Object.keys(keptBoth.replaced).length, "a changed copy isn't dropped for an untouched one");
    const pair = mergeLightBurn([{ ...twins[0], id: "a", updated: "2099", settings: { ...twins[0].settings, speed: 33 } }, { ...twins[1], id: "b" }], twins);
    check(pair.entries.map((e) => `${e.id} ${e.settings.speed}`).join() === "a 33,b 80" && pair.kept === 1, "the other setting of that name still gets its own values");
    const later = mergeLightBurn(mergeLightBurn([{ ...twins[0], id: "x" }], one).entries, one);
    check(later.updated === 1 && later.kept === 0, "a setting only imports have written keeps following LightBurn");

    const own = { ...twins[0], id: "own", source: "user" as const, settings: { ...twins[0].settings, speed: 9 } };
    const withOwn = mergeLightBurn([own, { ...twins[0], id: "lb1" }, { ...twins[0], id: "lb2" }], twins.slice(0, 1));
    check(withOwn.entries.some((e) => e.id === "own" && e.settings.speed === 9 && e.source === "user"), "a setting the user saved stays as it is when LightBurn copies are collapsed");

    const otherModel = { ...twins[0], id: "other", maker: "Example", model: "Other", settings: { ...twins[0].settings, speed: 7 } };
    const withOther = mergeLightBurn([otherModel, { ...twins[0], id: "here1" }, { ...twins[0], id: "here2" }], twins.slice(0, 1));
    check(withOther.entries.some((e) => e.id === "other" && e.settings.speed === 7) && withOther.entries.filter((e) => e.model === "Laser").length === 1, "copies for another laser model are left alone");

    const carried = mergeLightBurn([
      { ...twins[0], id: "keep", favoriteFor: ["m1"] },
      { ...twins[0], id: "gone", photos: [{ id: "p2", note: "", taken: "" }], favoriteFor: ["m2"] },
    ], twins.slice(0, 1));
    const kept = carried.entries.find((e) => e.id === "gone");
    check(carried.entries.length === 1 && kept?.photos?.some((p) => p.id === "p2") && kept.favoriteFor?.includes("m1") && kept.favoriteFor?.includes("m2") && carried.replaced.keep === "gone", "photos and stars from a removed copy move onto the survivor");

    const tied = mergeLightBurn([
      { ...twins[0], id: "earliest", settings: { ...twins[0].settings, speed: 10 } },
      { ...twins[0], id: "later", settings: { ...twins[0].settings, speed: 11 } },
    ], twins.slice(0, 1));
    check(tied.entries.length === 1 && tied.entries[0].id === "earliest", "when copies have the same photos and stars, the earliest is kept");

    const { mergeLightBurnEntries } = await import("../src/lib/libraryActions");
    const S = await import("../src/lib/store");
    const lay = S.makeLayer(0, { id: "relink" });
    S.setState({
      library: { version: 1, entries: stale },
      doc: { ...S.getState().doc, layers: [{ ...lay, material: { entryId: "stale0", label: "old" } }] },
    });
    mergeLightBurnEntries(twins.slice(0, 1).map((e) => ({ ...e, settings: { ...e.settings, speed: 50 } })));
    check(S.getState().library.entries.length === 1 && S.getState().library.entries[0].id === "stale1" && S.getState().doc.layers[0].material?.entryId === "stale1", "a layer that pointed at a removed copy is relinked to the survivor");
  }

  // importLbart files designs under the file name and does not duplicate on a second import
  {
    const { importLbart, artEntries, insertArt } = await import("../src/lib/actions/art");
    const S2 = await import("../src/lib/store");
    const { readFileSync } = await import("node:fs");
    // first, while nothing has been read yet: a damaged artlib.json is never saved over
    artLib = '{"version":1,"entries":[';
    artFiles["example-art.lbart"] = readFileSync("scripts/fixtures/example-art.lbart").toString("base64");
    await (await import("../src/lib/actions/art")).importLbart("example-art.lbart");
    check(artLib === '{"version":1,"entries":[', "a damaged art library file is left as it is");
    artLib = "";
    artFiles["example-art.lbart"] = readFileSync("scripts/fixtures/example-art.lbart").toString("base64");
    for (const k of Object.keys(libFiles)) delete libFiles[k];
    (await import("../src/lib/artStore")).forgetLibraries();
    await importLbart("example-art.lbart");
    const A3 = await import("../src/lib/actions/art");
    const once = await A3.libraryArt("example-art");
    check((await A3.artLibs()).map((l) => `${l.name} ${l.count}`).join() === "example-art 2" && artLib === "" && once.map((x) => x.entry.name).sort().join() === "Badge,Ring", "an art library becomes a library of the file's name, in a file of its own");
    const ring = once.find((x) => x.entry.name === "Ring")!.entry, before = S2.getState().doc.items.length;
    check(!ring.items.length && ring.lightburn!.png.startsWith("iVBOR") && Math.abs(ring.width - 16) < 0.01, "it's kept packed, with LightBurn's preview and its size");
    await insertArt(ring);
    const put = S2.getState().doc.items.slice(before);
    check(put.length === 1 && put[0].kind === "vector" && Math.abs(Math.max(...put[0].paths[0].pts.map((q: any) => q.x)) - Math.min(...put[0].paths[0].pts.map((q: any) => q.x)) - 16) < 0.01, "and unpacked when it's added to a design");
    const ids = once.map((x) => x.entry.id).sort().join();
    const badge = once.find((x) => x.entry.name === "Badge")!;
    await A3.renameLibraryArt(badge.lib, badge.entry.id, "Shop badge");
    await importLbart("example-art.lbart");
    const twice = await A3.libraryArt("example-art");
    check(twice.length === 2 && twice.map((x) => x.entry.id).sort().join() === ids && twice.some((x) => x.entry.name === "Shop badge"), "importing it again creates no duplicates, and a new name stays");
    await A3.renameShelf("example-art", "Badges");
    check((await A3.artLibs())[0].name === "Badges" && (await A3.libraryArt("Badges")).length === 2, "a library is renamed");
    await A3.removeShelf("Badges");
    check((await A3.artLibs()).length === 0 && Object.keys(libFiles).filter((k) => k.startsWith("artlib-lb")).length === 0, "and removed, with its file");

    // several at once, as Import folder does, over 100 designs saved before: some in a category an earlier PiLight
    // imported the same file into
    const saved = Array.from({ length: 100 }, (_, i) => ({ id: `old${i}`, name: `Saved ${i}`, items: [], layers: [], images: {}, width: 10, height: 10, savedAt: i, ...(i % 3 ? { category: i % 3 === 1 ? "Shop" : "example-art" } : {}) }));
    const earlier = { id: "lbold", name: "Ring", items: [], layers: [], images: {}, width: 16, height: 16, savedAt: 1, category: "example-art", lightburn: { xml: "x", png: "y" } };
    (await artEntries()).splice(0, Infinity, ...saved, earlier);
    artFiles["one/example-art.lbart"] = artFiles["two/Second.lbart"] = artFiles["example-art.lbart"];
    artFiles["two/broken.lbart"] = Buffer.from("not a library").toString("base64");
    artFiles["two/empty.lbart"] = Buffer.from([0, 0, 0, 8, 0, 0, 0, 0]).toString("base64");
    const paths = ["one/example-art.lbart", "two/broken.lbart", "two/empty.lbart", "two/Second.lbart"];
    await A3.importLbartFiles(paths);
    const now = JSON.parse(artLib).entries as any[];
    const counts = async () => (await A3.artLibs()).map((l) => `${l.name} ${l.count}`).join();
    check((await counts()) === "example-art 2,Second 2", `a folder comes in past a broken and an empty file (${await counts()})`);
    check(now.length === 100 && saved.every((e) => JSON.stringify(now.find((x) => x.id === e.id)) === JSON.stringify(e)), "all 100 designs saved before are there, unchanged");
    check((await A3.libraryArt("example-art")).some((x) => x.entry.id === "lbold" && x.entry.name === "Ring"), "one an earlier PiLight imported moves to its library, once");
    await A3.importLbartFiles(paths);
    check((await counts()) === "example-art 2,Second 2", "importing the folder again creates no duplicates");
    await Promise.all([A3.importLbartFiles(paths), A3.importLbartFiles(paths)]);
    check((await counts()) === "example-art 2,Second 2" && A3.artImport === null, "a second import waits for the first to end");
  }

  // node editing: Add, Delete, Scissors and what can be done to selected nodes
  {
    const N = await import("../src/lib/actions/nodes");
    const B = await import("../src/lib/bezier");
    const base = S.getState().doc;
    const layerId = base.layers[0].id;
    const square = { closed: true, pts: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }] };
    const circle = B.withNodes(B.ellipseNodes(0, 0, 10, 10), true);
    const line = (...xy: [number, number][]) => ({ closed: false, pts: xy.map(([x, y]) => ({ x, y })) });
    const put = (paths: any[], nodeSel: string[] = []) => S.setState({ doc: { ...base, items: [{ id: "n", kind: "vector", name: "n", layerId, paths } as any] }, selection: ["n"], nodeSel });
    const paths = () => (S.getState().doc.items[0] as any)?.paths as any[];
    const xy = (p: any) => (p.nodes ?? p.pts).map((q: any) => `${+q.x.toFixed(3)},${+q.y.toFixed(3)}`).join(" ");

    put([square]); N.insertNodeAt(0, 3, 0.5);
    check(xy(paths()[0]) === "0,0 10,0 10,10 0,10 0,5" && paths()[0].closed, "Add: a node on the closing side of a closed shape");
    put([circle]); N.insertNodeAt(0, 0, 0.5);
    check(paths()[0].nodes.length === 5 && paths()[0].pts.every((q: any) => Math.abs(Math.hypot(q.x, q.y) - 10) < 0.03), "Add: a circle keeps its shape");
    put([square]); N.deleteNodeAt("0:1");
    check(xy(paths()[0]) === "0,0 10,10 0,10" && paths()[0].closed, "Delete: one node, and the shape stays closed");

    put([square]); N.cutSegmentAt(0, 1);
    check(paths().length === 1 && !paths()[0].closed && xy(paths()[0]) === "10,10 0,10 0,0 10,0", "Scissors: a closed shape opens where it was cut");
    put([square]); N.cutSegmentAt(0, 3);
    check(xy(paths()[0]) === "0,0 10,0 10,10 0,10" && !paths()[0].closed, "Scissors: the closing side too");
    N.cutSegmentAt(0, 1);
    check(paths().map(xy).join(" | ") === "0,0 10,0 | 10,10 0,10", "Scissors: an open line comes apart in two");
    N.cutSegmentAt(0, 0);
    check(paths().map(xy).join() === "10,10 0,10", "Scissors: one of two lines goes");
    N.cutSegmentAt(0, 0);
    check(S.getState().doc.items.length === 0, "Scissors: the last line takes the shape with it");
    S.undo();
    check(paths().length === 1, "and Undo brings it back");
    put([circle]); N.cutSegmentAt(0, 0);
    check(paths()[0].nodes.length === 4 && !paths()[0].nodes[0].in && !paths()[0].nodes[3].out && paths()[0].pts.every((q: any) => Math.abs(Math.hypot(q.x, q.y) - 10) < 0.03), "Scissors: what's left of a circle is still round");
    // Paste what another app copied (PiLight#257)
    {
      const { api } = await import("../src/lib/api");
      const A = await import("../src/lib/actions/arrange");
      const real = { ...api }, here = () => S.getState().doc.items.filter((i) => i.id !== "n");
      let art: any[] = [], marked = 0, done = 0;
      Object.assign(api, {
        clipboardMark: async () => { marked++; art = []; }, clipboardArt: async () => art, clipboardDone: async () => { done++; },
        readText: async () => "<svg xmlns='http://www.w3.org/2000/svg' width='20mm' height='10mm' viewBox='0 0 20 10'/>",
        importVector: async () => ({ groups: [["", [square], "#ff0000"], ["", [line([20, 0], [30, 0])], "#0000ff"]], widthMm: 200, heightMm: 200, warnings: [] }),
      });
      put([square]); A.copySelection();
      check(marked === 1, "Copy: PiLight's own objects are what Paste gives next");
      await A.paste({ x: 50, y: 50 });
      check(here().length === 1 && here()[0].name === "n", "Paste: PiLight's own, with nothing copied elsewhere since");
      put([square]); art = [{ kind: "svg", path: "a.svg" }, { kind: "pdf", path: "a.pdf" }];
      await A.paste({ x: 50, y: 60 });
      const b = (await import("../src/lib/geom")).unionBox(here())!;
      check(here().length === 2 && new Set(here().map((i) => i.layerId)).size === 2 && !!here()[0].groupId && done === 1, "Paste from another app: an empty SVG is passed over for the PDF, a layer for each color, in one group");
      check(Math.abs((b.minX + b.maxX) / 2 - 50) < 1e-6 && Math.abs((b.minY + b.maxY) / 2 - 60) < 1e-6, "Paste from another app: its middle at the pointer, whatever the page around it");
      art = [{ kind: "pdf", path: "a.pdf" }]; api.importVector = (async () => { throw "no shapes"; }) as never; put([square]);
      await A.paste({ x: 50, y: 50 });
      check(here().length === 1 && here()[0].name === "n", "Paste from another app: nothing in it, so PiLight's own");
      Object.assign(api, real);
    }
    // Scissors from crossing to crossing (PiLight#253)
    {
      const T = await import("../src/lib/trim");
      const at = (paths: any[], pi: number, others: any[], x: number, y: number) => { const n = T.nearestOn(paths[pi], { x, y }); return T.pieceAt(paths[pi], pi, T.crossingsOn(paths, pi, others), n.at); };
      const cut = (own: any[], pi: number, others: any[], x: number, y: number) => { put(own); const pc = at(own, pi, others, x, y); if (pc) N.cutPiece("n", pc); return !!pc; };
      const v = (x: number) => line([x, -5], [x, 15]);
      cut([line([0, 0], [30, 0])], 0, [v(10), v(20)], 15, 0);
      check(paths().map(xy).join("|") === "0,0 10,0|20,0 30,0", "Scissors: the middle of a line goes, between the two lines that cross it");
      cut([line([0, 0], [30, 0])], 0, [v(10), v(20)], 25, 0);
      check(paths().map(xy).join("|") === "0,0 20,0", "Scissors: a line's end goes up to the crossing");
      cut([line([0, 0], [15, 0], [30, 0])], 0, [v(10), v(20)], 13, 0);
      check(paths().map(xy).join("|") === "0,0 10,0|20,0 30,0", "Scissors: nodes between two crossings go too");
      cut([square], 0, [line([5, -5], [5, 15])], 0, 5);
      check(paths().length === 1 && !paths()[0].closed && xy(paths()[0]) === "5,0 10,0 10,10 5,10", "Scissors: one half of a square, over its first corner");
      cut([square], 0, [line([5, -5], [5, 15])], 10, 5);
      check(xy(paths()[0]) === "5,10 0,10 0,0 5,0", "Scissors: and the other half");
      cut([square], 0, [line([2, -5], [2, 5]), line([8, -5], [8, 5])], 5, 0);
      check(xy(paths()[0]) === "8,0 10,0 10,10 0,10 0,0 2,0", "Scissors: both crossings on one side");
      cut([line([0, 0], [30, 0])], 0, [line([10, 0], [10, 9])], 25, 0);
      check(xy(paths()[0]) === "0,0 10,0", "Scissors: a line that only touches counts as crossing");
      const two = B.withNodes(B.ellipseNodes(10, 0, 10, 10), true);
      cut([circle], 0, [two], 10, 0);
      const c = paths()[0], ends = [c.pts[0], c.pts[c.pts.length - 1]];
      check(paths().length === 1 && !c.closed && c.pts.every((q: any) => Math.abs(Math.hypot(q.x, q.y) - 10) < 0.03 && q.x < 5.03) && ends.every((q: any) => Math.abs(q.x - 5) < 0.02 && Math.abs(Math.abs(q.y) - 8.66) < 0.02), "Scissors: two circles, and the part inside the other goes");
      cut([circle, two], 1, [], 0, 0);
      check(paths().length === 2 && paths()[0].closed && paths()[1].pts.every((q: any) => q.x > 4.97), "Scissors: paths of one shape cross each other");
      cut([line([0, 0], [20, 0], [20, 10], [10, 10], [10, -10])], 0, [], 15, 0);
      check(paths().length === 1 && xy(paths()[0]) === "0,0 10,0 10,-10", "Scissors: without its own loop, a line is still one line");
      check(!cut([square], 0, [], 5, 0) && !cut([square], 0, [line([5, -5], [5, 5])], 0, 5), "Scissors: nothing crosses, or only once: from node to node instead");
      const many = Array.from({ length: 4000 }, (_, i) => line([i / 100, -5], [i / 100 + 0.004, 15])), t0 = Date.now();
      T.crossingsOn([line(...Array.from({ length: 4000 }, (_, i) => [i / 100, Math.sin(i / 50)] as [number, number]))], 0, many);
      check(Date.now() - t0 < 1500, `Scissors: thousands of lines take a moment (${Date.now() - t0} ms)`);
    }
    // Ends that meet become one (the user, 2026-12-29)
    {
      const T = await import("../src/lib/trim"), J = await import("../src/lib/touching");
      const all = () => S.getState().doc.items as any[];
      const vec = (id: string, ps: any[], more = {}) => ({ kind: "vector", id, name: id, layerId: "L1", paths: ps, ...more });
      const load = (...its: any[]) => S.setState({ doc: { ...S.getState().doc, layers: [...layers, S.makeLayer(3, { id: "L4" })], items: its }, selection: [its[0].id], nodeSel: [], inGroup: null } as any);
      const snip = (id: string, x: number, y: number) => {
        const it = all().find((i) => i.id === id), rest = all().filter((i) => i.id !== id).flatMap((i) => i.paths);
        const pc = T.pieceAt(it.paths[0], 0, T.crossingsOn(it.paths, 0, rest), T.nearestOn(it.paths[0], { x, y }).at);
        if (pc) N.cutPiece(id, pc);
      };
      const box = (x: number, y: number) => ({ closed: true, pts: [{ x, y }, { x: x + 10, y }, { x: x + 10, y: y + 10 }, { x, y: y + 10 }] });
      load(vec("a", [box(0, 0)]), vec("b", [box(5, 5)]));
      snip("a", 10, 8); check(all().length === 2 && !all()[0].paths[0].closed, "Join: after one cut they're still two");
      snip("b", 5, 8);
      check(all().length === 1 && all()[0].id === "b" && all()[0].paths.length === 1 && all()[0].paths[0].closed && all()[0].paths[0].pts.length === 8, `Join: with the inner lines cut out, two squares are one closed outline: ${all().map((i) => i.paths.map(xy))}`);
      S.undo(); check(all().length === 2 && all()[1].paths[0].closed, "Join: Undo takes the cut and the join back");
      load(vec("a", [box(0, 0)]), vec("b", [box(5, 5)], { layerId: "L4" })); snip("a", 10, 8); snip("b", 5, 8);
      check(all().length === 2, "Join: not across layers");
      load(vec("a", [circle]), vec("b", [B.withNodes(B.ellipseNodes(10, 0, 10, 10), true)])); snip("a", 10, 0); snip("b", 0, 0);
      check(all().length === 1 && all()[0].paths[0].closed && !!all()[0].paths[0].nodes, "Join: two circles too, and they stay curves");
      load(vec("a", [line([0, 0], [10, 0])]), vec("b", [line([20, 5], [10, 5])]));
      S.setState({ nodeSel: ["0:1"] }); N.nudgeNodes(0, 5);
      check(all().length === 1 && xy(all()[0].paths[0]) === "0,0 10,5 20,5", "Join: an end nudged onto another's");
      load(vec("a", [line([0, 0], [10, 0])]), vec("b", [line([20, 5], [10, 5])]), vec("c", [line([10, 5], [10, 9])]));
      S.setState({ nodeSel: ["0:1"] }); N.nudgeNodes(0, 5);
      check(all().length === 3, "Join: three ends at one spot stay apart");
      load(vec("a", [line([0, 0], [10, 0], [10, 10], [0, 5])])); N.moveNodeTo(0, 3, 0, 0);
      check(all()[0].paths[0].closed && xy(all()[0].paths[0]) === "0,0 10,0 10,10", "Join: an end moved onto its own other end closes the line");
      load(vec("a", [line([0, 0], [4, 0], [10, 0], [10, 10])])); N.moveNodeTo(0, 1, 10, 0);
      check(xy(all()[0].paths[0]) === "0,0 10,0 10,10", "Join: a node moved onto the next one");
      load(vec("a", [box(0, 0)])); S.setState({ nodeSel: ["0:0"] }); N.breakAtNode();
      check(!all()[0].paths[0].closed && all()[0].paths[0].pts.length === 5, "Join: Break still leaves two ends");
      S.setState({ nodeSel: ["0:2"] }); N.nudgeNodes(1, 0);
      check(!all()[0].paths[0].closed, "Join: and moving another node doesn't close it again");
      const lots = (y: number) => Array.from({ length: 5000 }, (_, i) => line([i, y], [i + 0.5, y + 10]));
      load(vec("a", lots(50)), vec("b", lots(150)));
      const moved = { ...S.getState().doc, items: all().map((i) => (i.id === "a" ? { ...i, paths: [line([0, 0], [1, 1]), ...i.paths.slice(1)] } : i)) }, t0 = Date.now();
      J.joinTouching(S.getState().doc, moved as any, "a");
      check(Date.now() - t0 < 500, `Join: thousands of lines take a moment (${Date.now() - t0} ms)`);
    }
    put([square], ["0:0", "0:1", "0:2"]); N.deleteSegments();
    check(paths().map(xy).join("|") === "10,10 0,10 0,0", "Delete segment: every one between selected nodes, and no node left on its own");
    put([square], ["0:0", "0:2"]); N.deleteSegments();
    check(paths()[0].closed, "Delete segment: nodes that aren't neighbors leave it alone");

    put([line([0, 0], [10, 0]), line([20, 2], [30, 0])], ["0:1", "1:0"]); N.joinEnds("node");
    check(paths().map(xy).join("|") === "0,0 15,1 30,0", "Join: two ends become one node halfway");
    put([line([10, 0], [0, 0]), line([30, 0], [20, 2])], ["0:0", "1:1"]); N.joinEnds();
    check(paths().map(xy).join("|") === "0,0 10,0 20,2 30,0", "Join with a line: whichever way the lines run");
    put([line([0, 0], [10, 0], [10, 10], [0, 2])], ["0:0", "0:3"]); N.joinEnds("node");
    check(paths()[0].closed && paths()[0].pts.length === 3 && xy(paths()[0]).includes("0,1"), "Join: a line's own two ends close it");
    put([line([0, 0], [10, 0], [10, 10])], ["0:0", "0:2"]); N.joinEnds();
    check(paths()[0].closed && xy(paths()[0]) === "0,0 10,0 10,10", "Join with a line: a line's own two ends");
    put([line([0, 0], [10, 0])], ["0:0", "0:1"]); N.joinEnds();
    check(!paths()[0].closed, "a single straight line can't be closed");

    put([square], ["0:0", "0:1"]); N.setSegmentKind("curve");
    check(paths()[0].nodes[0].out && paths()[0].nodes[1].in && !paths()[0].nodes[1].out && paths()[0].pts.every((q: any) => q.y >= -1e-9), "Make curved: handles on that side only, the shape unchanged");
    N.setSegmentKind("line");
    check(!paths()[0].nodes, "Make straight: back to a plain outline");
    put([square], ["0:0"]); N.setNodeKind("symmetric");
    const n0 = paths()[0].nodes[0], len = (h: any) => Math.hypot(h.x - n0.x, h.y - n0.y);
    check(n0.sym && Math.abs(len(n0.in) - len(n0.out)) < 1e-9, "Symmetric: both handles the same length");
    const mv = B.moveHandle(n0, "out", { x: 6, y: 0 }, false);
    check(Math.abs(mv.in!.x + 6) < 1e-9 && Math.abs(mv.in!.y) < 1e-9, "and they stay so when one is dragged");
    N.setNodeKind("smooth");
    check(!paths()[0].nodes[0].sym, "Smooth undoes Symmetric");

    for (const t of [0.3, 0.5, 0.7]) {
      const was = B.cubicAt(B.segment(B.ellipseNodes(0, 0, 10, 10), 1)!, t);
      const now = B.cubicAt(B.segment(B.bendSegment(B.ellipseNodes(0, 0, 10, 10), 1, t, { x: 2, y: -3 }), 1)!, t);
      check(Math.hypot(now.x - was.x - 2, now.y - was.y + 3) < 1e-9, `dragging a line keeps it under the mouse (${t})`);
    }
    check(B.bendSegment([{ x: 0, y: 0 }, { x: 9, y: 0 }], 0, 0.5, { x: 0, y: 3 })[0].out!.y > 0, "dragging a straight line bends it");
    S.setState({ doc: base, selection: [], nodeSel: [] });
  }

  // the eraser: what came apart is an object of its own (the cutting itself is tested in crates/core/tests/erase.rs)
  {
    const { api } = await import("../src/lib/api");
    const { eraseAlong } = await import("../src/lib/actions/erase");
    const base = S.getState().doc;
    const layerId = base.layers[0].id;
    const sq = (x: number) => ({ closed: true, pts: [{ x, y: 0 }, { x: x + 10, y: 0 }, { x: x + 10, y: 10 }, { x, y: 10 }] });
    const item = (id: string, x: number) => ({ id, kind: "vector", name: id, layerId, paths: [sq(x)], shape: { type: "rect" } }) as any;
    S.setState({ doc: { ...base, items: [item("a", 0), item("b", 20), item("gone", 40), item("far", 500)] }, selection: ["a", "b", "gone"], nodeSel: [] });
    let asked = 0;
    const real = api.eraseShapes;
    api.eraseShapes = async (items) => { asked = items.length; return [{ rest: [], pieces: [[sq(0)], [sq(5)]] }, { rest: [sq(20)], pieces: [] }, { rest: [], pieces: [] }]; };
    await eraseAlong([{ x: -5, y: 5 }, { x: 60, y: 5 }], 2);
    api.eraseShapes = real;
    const now = S.getState().doc.items as any[];
    check(asked === 3, "Eraser: only what's near the swipe is worked on");
    check(now.length === 4 && new Set(now.map((i) => i.id)).size === 4 && now[0].id === "a" && now[0].paths.length === 1 && now[1].paths.length === 1, "Eraser: each piece is an object of its own");
    check(!now[0].shape && !now[2].shape && now[3].shape, "Eraser: what it cut is no longer a rectangle with settings; the rest is untouched");
    check(S.getState().selection.join() === "b", "Eraser: the pieces aren't left selected together");
    S.undo();
    check(S.getState().doc.items.map((i) => i.id).join() === "a,b,gone,far", "Eraser: one Undo takes back the swipe");
    S.setState({ doc: base, selection: [], nodeSel: [] });
  }

  // freehand pen: what was drawn → a steadied outline
  {
    const { strokePath } = await import("../src/lib/freehand");
    const px = 0.2; // mm per screen pixel
    const snap = (x: number, y: number) => ({ x: Math.round(x / px) * px, y: Math.round(y / px) * px });
    const arc = (turn: number) => Array.from({ length: 400 }, (_, i) => snap(50 + 30 * Math.cos((i / 399) * turn), 50 + 30 * Math.sin((i / 399) * turn)));
    const open = strokePath(arc(Math.PI), px)!;
    const ink = arc(Math.PI);
    check(!open.closed && open.pts[0].x === ink[0].x && open.pts.at(-1)!.x === ink.at(-1)!.x && open.pts.at(-1)!.y === ink.at(-1)!.y, "Freehand: a stroke starts and ends exactly where it was drawn");
    check(open.pts.every((q) => Math.abs(Math.hypot(q.x - 50, q.y - 50) - 30) < px), "Freehand: steadied, it stays within a pixel of the hand");
    const shut = strokePath(arc(2 * Math.PI - 0.03), px)!;
    check(shut.closed && shut.pts.every((q) => Math.abs(Math.hypot(q.x - 50, q.y - 50) - 30) < px), "Freehand: ending where it started closes the shape");
    check(!strokePath([], px) && !strokePath([{ x: 1, y: 1 }], px) && !strokePath([{ x: 1, y: 1 }, { x: 1.2, y: 1 }, { x: 1, y: 1 }], px), "Freehand: a click draws nothing");
    check(strokePath([{ x: 0, y: 0 }, { x: 40, y: 0 }], px)!.pts.length === 2, "Freehand: a quick flick is a line");
    // merging: with its own start, and with the ends of other open lines
    const { attach, attachDrawn, freeEnds, mergesWith, pullTo } = await import("../src/lib/freehand");
    const wide = arc(2 * Math.PI - 0.08); // let go 12 pixels short
    const w = strokePath(wide, px)!;
    check(mergesWith(wide, [], px).stop === "own" && w.closed && w.pts.every((q) => Math.abs(Math.hypot(q.x - 50, q.y - 50) - 30) < 2 * px), "Freehand: letting go near the start closes the shape");
    check(mergesWith(arc(2 * Math.PI - 0.15), [], px).stop === null, "Freehand: further off it stays open");
    const it = (id: string, ...paths: any[]) => ({ id, kind: "vector", name: id, layerId: "L", paths }) as any;
    const u = { closed: false, pts: [{ x: 0, y: 0 }, { x: 0, y: 50 }, { x: 50, y: 50 }, { x: 50, y: 0 }] };
    const other = { closed: false, pts: [{ x: 100, y: 0 }, { x: 150, y: 0 }] };
    const items = [it("u", u), it("other", other), it("shut", { closed: true, pts: u.pts })];
    const ends = freeEnds(items, "L");
    check(ends.length === 4 && freeEnds(items, "M").length === 0, "Freehand: only open lines on its layer have ends to merge with");
    const run = (from: [number, number], to: [number, number]) => {
      const drawn = Array.from({ length: 60 }, (_, i) => snap(from[0] + ((to[0] - from[0]) * i) / 59, from[1] + ((to[1] - from[1]) * i) / 59));
      const m = mergesWith(drawn, ends, px);
      const p = strokePath(pullTo(drawn, m.start, m.stop as any, px), px, false)!;
      return { m, p, r: attach(items, p, m.start, m.stop as any) };
    };
    const a = run([1, 1], [49, -1]);
    const up = a.r!.items.find((i) => i.id === "u") as any;
    check(a.r!.items.length === 3 && up.paths.length === 1 && up.paths[0].closed && new Set(up.paths[0].pts.map((q: any) => `${q.x},${q.y}`)).size === up.paths[0].pts.length && u.pts.every((c) => up.paths[0].pts.some((q: any) => q.x === c.x && q.y === c.y)), "Freehand: from one end of a line to its other end closes the shape");
    const b = run([51, 1], [99, 1]);
    const one = b.r!.items.find((i) => i.id === "u") as any;
    check(b.r!.items.length === 2 && !one.paths[0].closed && one.paths[0].pts[0].x === 0 && one.paths[0].pts.at(-1).x === 150, "Freehand: between two lines makes them one");
    const c = run([75, 40], [101, 1]);
    const far = c.r!.items.find((i) => i.id === "other") as any;
    check(!c.m.start && c.r!.id === "other" && far.paths[0].pts[0].x === 75 && far.paths[0].pts.at(-1).x === 150, "Freehand: ending on a line makes the stroke part of it");
    check(run([10, 20], [40, 20]).r === null, "Freehand: away from any end it's on its own");
    // the line and curve tools: right on an end, not just near one
    const line = (...pts: [number, number][]) => ({ closed: false, pts: pts.map(([x, y]) => ({ x, y })) });
    const got = (r: any, id: string) => r?.items.find((i: any) => i.id === id)?.paths[0];
    const side = attachDrawn(items, line([50, 0], [0, 0]), ends);
    check(side!.items.length === 3 && got(side, "u").closed && got(side, "u").pts.length === 4, "Line: the missing side closes the shape, with no doubled nodes");
    const round = attachDrawn(items, line([0, 0], [25, -20], [50, 0]), ends);
    check(got(round, "u").closed && got(round, "u").pts.length === 5, "Line: so does one with a point on the way");
    const on = attachDrawn(items, line([50, 0], [70, 20]), ends);
    check(on!.items.length === 3 && !got(on, "u").closed && got(on, "u").pts.length === 5 && got(on, "u").pts.at(-1).x === 70, "Line: from an end carries that line on");
    const into = attachDrawn(items, line([70, 20], [100, 0]), ends);
    check(into!.id === "other" && got(into, "other").pts.length === 3, "Line: ending on an end does too");
    const both = attachDrawn(items, line([50, 0], [100, 0]), ends);
    check(both!.items.length === 2 && got(both, "u").pts.length === 6, "Line: between two lines makes them one");
    check(attachDrawn(items, line([49, 0], [0, 1]), ends) === null && attachDrawn(items, { ...line([50, 0], [60, 9], [0, 0]), closed: true }, ends) === null, "Line: only near an end, or a closed shape, stays on its own");
    const back2 = attachDrawn(items, line([100, 0], [150, 0]), ends);
    check(!got(back2, "other").closed, "Line: back over a single line isn't a shape");
    const bow = attachDrawn(items, { closed: false, pts: line([50, 0], [25, -9], [0, 0]).pts, nodes: [{ x: 50, y: 0, out: { x: 40, y: -12 } }, { x: 0, y: 0, in: { x: 10, y: -12 } }] } as any, ends);
    check(got(bow, "u").closed && got(bow, "u").nodes.length === 4 && got(bow, "u").nodes.some((n: any) => n.in || n.out), "Curve: closes it with its curve kept");
  }

  // one corner's radius, dragged in
  {
    const { cornersOf, handleOf, radiusAt, roundCorner } = await import("../src/lib/corners");
    const { shapePaths, scaleAbout, rotateAbout, distSeg } = await import("../src/lib/geom");
    const { filletNodes } = await import("../src/lib/bezier");
    const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) < tol;
    const make = (shape: any) => ({ id: "c", kind: "vector", name: "c", layerId: "L", shape, paths: shapePaths(shape) }) as any;
    const spec = { type: "rect", x: 0, y: 0, w: 100, h: 60, radius: 0, sides: 0, inner: 0 };
    // every point of the arc is as far from its center
    const trueArc = (it: any, cx: number, cy: number, r: number) => {
      const on = it.paths[0].pts.filter((q: any) => q.x <= cx + 1e-6 && q.y <= cy + 1e-6);
      return on.length > 4 && on.every((q: any) => near(Math.hypot(q.x - cx, q.y - cy), r, 0.02));
    };
    const rect = make(spec), cs = cornersOf(rect);
    check(cs.length === 4 && cs.every((c) => c.r === 0 && near(c.max, 60)), "Corner: a rectangle has four, each with room for its shorter side");
    const one = roundCorner(rect, cs[0], 20);
    check(one.paths[0].nodes!.length === 5 && trueArc(one, 20, 20, 20), "Corner: only the one dragged becomes a true arc");
    check(near(cornersOf(one)[0].r, 20) && near(cornersOf(one)[1].max, 60) && near(cornersOf(one)[3].max, 40), "Corner: its neighbors get the room it leaves");
    check(trueArc(scaleAbout(one, 0, 0, 2, 1), 20, 20, 20), "Corner: resizing the shape keeps the arc round");
    check(roundCorner(one, cornersOf(one)[0], 0).paths[0].pts.length === 4, "Corner: dragged back it's sharp again");
    check(roundCorner(rect, cs[0], 500).paths[0].pts.every((q) => q.x > -1e-6 && q.y > -1e-6 && q.x < 100 + 1e-6 && q.y < 60 + 1e-6), "Corner: the radius stops at what fits");
    // no settings left (turned): the arc is found in the outline and can still be changed
    const turned = rotateAbout(one, 50, 30, 30) as any;
    const tc = cornersOf(turned), arc = tc.find((c) => c.r > 1)!;
    check(!turned.shape && tc.length === 4 && near(arc.r, 20, 0.01), "Corner: a turned shape's rounded corner is still known");
    const sharp = roundCorner(turned, arc, 0);
    const back = rotateAbout(sharp, 50, 30, -30) as any;
    check(back.paths[0].pts.length === 4 && back.paths[0].pts.some((q: any) => near(q.x, 0, 0.01) && near(q.y, 0, 0.01)), "Corner: and can be made sharp again");
    let plain = { ...rect, shape: undefined } as any;
    for (let k = 0; k < 4; k++) plain = roundCorner(plain, cornersOf(plain).find((c) => c.r === 0)!, 10);
    check(cornersOf(plain).length === 4 && cornersOf(plain).every((c) => near(c.r, 10, 0.01)), "Corner: every corner of a plain outline, one after the other");
    for (const c of cornersOf(plain)) { const again = roundCorner(plain, c, 15); check(cornersOf(again).length === 4 && cornersOf(again).filter((x) => near(x.r, 15, 0.01)).length === 1, `Corner: changing the one at ${c.at.x}, ${c.at.y} leaves the rest`); }
    const open = { id: "o", kind: "vector", name: "o", layerId: "L", paths: [{ closed: false, pts: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }] }] } as any;
    const bent = roundCorner(open, cornersOf(open)[0], 10);
    check(cornersOf(open).length === 1 && bent.paths[0].nodes!.length === 4 && !bent.paths[0].closed && bent.paths[0].pts.at(-1)!.y === 50, "Corner: an open line's bend rounds, its ends stay");
    check(cornersOf(make({ ...spec, type: "ellipse" })).length === 0 && cornersOf({ ...open, paths: [{ closed: true, pts: Array.from({ length: 90 }, (_, i) => ({ x: Math.cos((i * Math.PI) / 45), y: Math.sin((i * Math.PI) / 45) })) }] }).length === 0, "Corner: circles have none");
    const c0 = cs[0];
    check([0, 3, 25].every((r) => near(radiusAt(c0, handleOf(c0, 4, r), 4), r)), "Corner: the handle stays under the mouse");
    // on a hexagon's wide corner too, the handle keeps its distance from the curve
    const hex = make({ ...spec, type: "polygon", w: 60, h: 60, sides: 6 }), h0 = cornersOf(hex)[0], round = roundCorner(hex, h0, 20);
    const dot = handleOf(h0, 4, 20), line = round.paths[0].pts, gap = Math.min(...line.map((q: any, i: number) => distSeg(dot, q, line[(i + 1) % line.length])));
    check(Math.abs(gap - 4) < 0.05, "Corner: the handle moves only as far as the curve");
    // all corners together (Shift-drag; the user, 2026-12-29)
    {
      const { asStyle, inSync, roundAll } = await import("../src/lib/corners");
      const rs = (it: any) => cornersOf(it).map((c) => c.r);
      const all = roundAll(one, 12, false) as any;
      check(all.shape.radius === 12 && !all.shape.radii && rs(all).length === 4 && rs(all).every((r) => near(r, 12)), "All corners: a shape's one radius, single ones go", rs(all));
      const cv = roundAll(all, 9, true) as any;
      check(cv.shape.cove === true && cornersOf(cv).every((c) => c.cove && near(c.r, 9)) && !(roundAll(cv, 9, false) as any).shape.cove, "All corners: coves, and round again");
      check(near(inSync(rect, cs[0]).max, 30) && near(rs(roundAll(rect, 30, false))[0], 30), "All corners: they stop at half of the shorter side");
      const st = make({ ...spec, type: "star", sides: 5, inner: 0.5 }), s0 = cornersOf(st)[0], top = inSync(st, s0);
      check(cornersOf(st).length === 10 && near(cornersOf(roundAll(st, top.max, false))[0].r, top.max, 1e-3), "All corners: the dragged one reaches its own end, on a star");
      const outline = roundAll(turned, 8, false) as any;
      check(rs(outline).length === 4 && rs(outline).every((r) => near(r, 8, 0.01)), "All corners: a turned outline, one rounded already", rs(outline));
      const oc = roundAll(outline, 8, true) as any, full = roundAll(outline, 500, false) as any;
      check(cornersOf(oc).length === 4 && cornersOf(oc).every((c) => c.cove && near(c.r, 8, 0.01)), "All corners: an outline's coves");
      check(rs(full).length === 4 && rs(full).every((r) => near(r, 30, 0.01)) && near(inSync(outline, cornersOf(outline)[0]).max, 30, 0.01), "All corners: an outline as far as it goes, and still known", rs(full));
      check((roundAll(full, 0, false) as any).paths[0].pts.length === 4, "All corners: an outline sharp again");
      const ns = outline.paths[0].nodes, wrap = { ...outline, paths: [{ ...outline.paths[0], nodes: [...ns.slice(1), ns[0]] }] } as any;
      check(rs(roundAll(wrap, 5, false)).length === 4 && rs(roundAll(wrap, 5, false)).every((r) => near(r, 5, 0.01)), "All corners: also where the outline starts in an arc");
      const ob = roundAll(open, 10, false) as any;
      check(ob.paths[0].pts.at(-1)!.y === 50 && ob.paths[0].pts[0].x === 0 && near(cornersOf(ob)[0].r, 10, 0.01) && near(inSync(open, cornersOf(open)[0]).max, 50, 0.01), "All corners: an open line's ends stay");
      const zig = make((await import("../src/lib/geom")).pathSpec([{ closed: false, pts: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 100, y: 50 }] }])!);
      check(rs(roundAll(zig, 10, false)).length === 2 && rs(roundAll(zig, 10, false)).every((r) => near(r, 10, 0.01)), "All corners: an open line shape", rs(roundAll(zig, 10, false)));
      check(asStyle(cs[0], true).cove === true && near(inSync(rect, asStyle(cs[0], true)).max, 30), "All corners: coves stop at half too");
    }
    // one radius for all still comes out as before
    const tri = [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 0, y: 10 }];
    check(filletNodes(tri, 50).length === 6 && near(filletNodes(tri, 50)[1].x, 5), "Corner: one radius for all still stops at half of each line");
  }

  // editing inside a group (the user, 2026-12-18): g1 holds a, b and the group g2 (c, d); e is outside, f in g3
  {
    const g2 = { groupId: "g1", innerGroups: ["g2"] }, g1 = { groupId: "g1" };
    const fresh = (selection: string[] = []) => { setState({ inGroup: null }); reset([sq("a", 0, "L1", g1), sq("b", 10, "L1", g1), sq("c", 20, "L1", g2), sq("d", 30, "L1", g2), sq("e", 40), sq("f", 50, "L1", { groupId: "g3" }), sq("h", 60, "L1", { groupId: "g3" })], selection); };
    const it = (id: string) => getState().doc.items.find((i) => i.id === id)!;
    const path = (id: string) => G.groupPath(it(id)).join(">");
    const now = () => `${getState().inGroup}:${getState().selection.join()}`;
    fresh(["a", "b", "c", "d"]);
    check(A.selectedGroup() === "g1", "Enter Group: one group selected");
    A.enterGroup();
    check(now() === "g1:", "Enter Group: nothing selected in it yet");
    check(A.withGroups(["a"]).join() === "a" && A.withGroups(["c"]).join() === "c,d", "in a group: a part is picked alone, a group in it whole");
    setState({ selection: ["c", "d"] });
    A.enterGroup();
    check(now() === "g2:", "a group in the group is entered too");
    setState({ selection: ["c"] });
    A.deleteSelection();
    check(!ids().includes("c") && now() === "g2:", "in a group: one part is deleted alone");
    setState({ selection: ["d"] });
    A.duplicateSelection();
    const dup = getState().selection[0];
    check(dup !== "d" && path(dup) === "g1>g2", "in a group: a copy goes into it");
    A.exitGroup();
    check(now() === `g1:d,${dup}`, "Exit Group: one level up, with the group selected");
    A.exitGroup();
    check(now() === `null:a,b,d,${dup}`, "Exit Group: and out, with the group selected");
    // clicking outside
    fresh(); A.enterGroup("g1"); A.enterGroup("g2", "c");
    check(now() === "g2:c", "double-click: the part clicked is selected");
    setState({ selection: ["a"] });
    check(now() === "g1:a", "a click on the outer group's part goes up to it");
    setState({ selection: ["e"] });
    check(now() === "null:e", "a click outside leaves the group");
    // part of a group selected (its other layer hidden, or Shift-click on a layer): Ungroup and Group never tear it in two
    fresh(); setState({ selection: ["a"] }); A.ungroupSelection();
    check(path("a") === "" && path("b") === "" && path("c") === "g2" && path("d") === "g2", `Ungroup with part of a group selected takes all of it apart (${["a", "b", "c", "d"].map(path)})`);
    fresh(); setState({ selection: ["a", "e"] }); A.groupSelection();
    check(/^[^>]+>g1$/.test(path("a")) && path("b") === path("a") && path("e") === path("a").split(">")[0] && path("c") === `${path("a")}>g2`, "Group with part of a group selected keeps that group whole");
    fresh();
    // paste, group and ungroup inside
    setState({ selection: ["f", "h"] }); A.copySelection();
    A.enterGroup("g1"); A.pasteClipboard();
    const [p1, p2] = getState().selection;
    check(path(p1) === path(p2) && /^g1>(?!g3)/.test(path(p1)), "in a group: a pasted group goes in as a group of its own");
    A.ungroupSelection();
    check(path(p1) === "g1" && path("a") === "g1", "in a group: Ungroup takes off the inner group only");
    setState({ selection: ["a", "b"] }); A.groupSelection();
    check(/^g1>./.test(path("a")) && path("a") === path("b") && path("c") === "g1>g2", "in a group: Group makes a group inside it");
    S.undo();
    check(path("a") === "g1" && getState().inGroup === "g1", "undo stays in the group");
    // edits that replace objects stay in the group
    setState({ selection: ["a", "b"] });
    await A.booleanSelection("union");
    check(getState().selection.length === 1 && path(getState().selection[0]) === "g1" && getState().inGroup === "g1", "in a group: a weld's result stays in it");
    fresh(); A.enterGroup("g1"); setState({ selection: ["a"] });
    A.commitCopies(A.gridCopies([it("a")], 3, 1, 1, 0), "all", [it("a")]);
    check(getState().selection.every((id) => /^g1>auto[^>]*$/.test(path(id))), "in a group: an array goes into it, in one group");
    fresh(); A.enterGroup("g1");
    await C.nestSelection({ style: "any", margin: 2, group: true, into: "area", pieceW: 100, pieceH: 100 });
    check(x("e") === 40 && x("a") !== 0 && /^g1>auto[^>]*$/.test(path("a")) && /^g1>auto[^>]*>g2$/.test(path("c")), "in a group: nesting packs its parts only, and keeps them in it");
    // Paste goes to the pointer (the user, 2026-12-27)
    {
      fresh(); setState({ selection: ["e"] }); A.copySelection();
      const mid = (id: string) => { const b = unionBox([it(id)])!; return `${((b.minX + b.maxX) / 2).toFixed(1)},${((b.minY + b.maxY) / 2).toFixed(1)}`; };
      const here = (): string => mid(getState().selection[0]), e = unionBox([it("e")])!, ex = (e.minX + e.maxX) / 2, ey = (e.minY + e.maxY) / 2;
      A.setPastePointer(() => ({ x: 120, y: 80 }));
      A.pasteClipboard(); check(here() === "120.0,80.0", `Paste at the pointer (${here()})`);
      A.pasteClipboard(); check(here() === "125.0,85.0", `again there: beside the last one (${here()})`);
      S.undo(); A.pasteClipboard(); check(here() === "125.0,85.0", `undone and again: the same place (${here()})`);
      A.pasteClipboard({ x: 30, y: 200 }); check(here() === "30.0,200.0", `Paste where the right-click was (${here()})`);
      A.setPastePointer(() => null);
      fresh(); setState({ selection: ["e"] }); A.copySelection(); A.pasteClipboard();
      check(here() === `${(ex + 10).toFixed(1)},${(ey + 10).toFixed(1)}`, `the pointer elsewhere: beside the original (${here()})`);
      fresh(); setState({ selection: ["c", "d", "a", "b"] }); A.copySelection(); A.pasteClipboard({ x: 100, y: 100 });
      const b = unionBox(getState().selection.map(it))!;
      check(Math.abs((b.minX + b.maxX) / 2 - 100) < 1e-6 && Math.abs((b.minY + b.maxY) / 2 - 100) < 1e-6 && getState().selection.length === 4, "several pasted keep their places round the pointer");
    }
    // pasted into another design: onto its layer of that color and type, or the layer comes along (PiLight#225)
    {
      const L = (id: string, name: string, color: string, mode: "line" | "fill", over = {}) => S.makeLayer(0, { id, name, color, mode, ...over });
      const sqOn = (id: string, layerId: string) => ({ ...sq(id, 0), layerId }) as any;
      const go = (layers: any[], items: any[]) => setState({ inGroup: null, selection: items.map((i) => i.id), doc: { layers, items } as any });
      const from = [L("a1", "Layer 01", "#ff0000", "line", { speed: 5 }), L("a2", "Layer 02", "#00aa00", "fill", { speed: 77 }), L("a3", "Fine lines", "#0000ff", "line", { speed: 9 })];
      go(from, [sqOn("p", "a1"), sqOn("q", "a2"), sqOn("r", "a3")]); A.copySelection();
      go([L("b1", "Layer 01", "#FF0000", "line", { speed: 20 }), L("b2", "Layer 02", "#00aa00", "line")], []); A.pasteClipboard();
      let d = getState().doc; const lay = (k: number) => d.layers.find((l) => l.id === d.items[k].layerId)!;
      check(lay(0).id === "b1" && lay(0).speed === 20, "another design: its layer of the same color and type");
      check(d.layers.length === 4 && lay(1).mode === "fill" && lay(1).speed === 77 && lay(1).color !== "#00aa00" && lay(1).name === "Layer 03", `a layer of another type has the color: a new one (${lay(1).name}, ${lay(1).color})`);
      check(lay(2).name === "Fine lines" && lay(2).color === "#0000ff" && lay(2).speed === 9 && lay(2).id !== "a3", "no such layer: it comes along with its settings");
      A.pasteClipboard(); d = getState().doc;
      check(d.items.length === 6 && d.layers.length === 4 && d.items[3].layerId === d.items[0].layerId && d.items[5].layerId === d.items[2].layerId, "pasted again: no more layers");
      S.undo(); S.undo(); check(getState().doc.layers.length === 2 && !getState().doc.items.length, "one Undo takes the layers back with what was pasted");
      go(from, []); A.pasteClipboard(); d = getState().doc;
      check(d.layers.length === 4 && lay(0).id === "a1" && lay(2).id === "a3", "and back where it came from");
      go([L("b1", "Layer 01", "#ff0000", "line", { locked: true })], []); A.pasteClipboard(); d = getState().doc;
      check(d.items.every((i) => i.layerId !== "b1"), "never onto a locked layer");
    }
    // the group goes away
    fresh(); A.enterGroup("g1"); A.enterGroup("g2"); setState({ selection: ["c", "d"] }); A.deleteSelection();
    check(getState().inGroup === "g1", "an emptied group is left for the one round it");
    A.enterGroup("g1"); S.switchPage("none"); S.addPage("Other", { layers, items: [] });
    check(getState().inGroup === null, "another page: not in a group");
    setState({ inGroup: null });
    // a picture's own box shows only when it's picked on its own, not as part of a group (the user, 2026-12-23)
    const gi = (id: string, groupId?: string, innerGroups?: string[]) => ({ ...sq(id, 0), groupId, innerGroups } as any);
    const some = [gi("a", "g"), gi("b", "g"), gi("c"), gi("d", "alone"), gi("e", "o", ["i"]), gi("f", "o", ["i"]), gi("h", "o")];
    check([...G.groupedIds(some, null)].join() === "a,b,e,f,h" && [...G.groupedIds(some, "o")].join() === "a,b,e,f" && [...G.groupedIds(some, "i")].join() === "a,b", `groupedIds (${[...G.groupedIds(some, "i")]})`);
    // joined inside out again: the order of the groups holds
    check(G.groupPath(G.putIn(G.takeOut({ ...sq("z", 0), groupId: "o", innerGroups: ["i", "m"] } as any, "o"), ["o"])).join() === "o,m,i", "groups keep their order");
  }

  // an imported SVG: an object per element, all in one group (the user, 2026-12-18)
  {
    const { placeSvg } = await import("../src/lib/actions/importing");
    const el = (name: string, at: number) => ({ name, paths: sq("", at).paths });
    setState({ inGroup: null }); reset([]);
    placeSvg("logo.svg", [el("star", 10), el("", 30), el("", 50)]);
    const its = () => getState().doc.items;
    check(its().length === 3 && new Set(its().map((i) => i.groupId)).size === 1 && !!its()[0].groupId && getState().selection.length === 3, "SVG: its elements come in as one group");
    check(its()[0].name === "logo.svg · star" && its()[1].name === "logo.svg" && (its()[1] as any).paths[0].pts[0].x === 30, "SVG: named, and where the file has them");
    A.ungroupSelection();
    check(its().every((i) => !i.groupId), "SVG: one Ungroup frees every element");
    setState({ selection: [its()[1].id] });
    A.moveSelectionToLayer(S.getState().doc.layers[1].id);
    check(its().map((i) => i.layerId === "locked").join() === "false,true,false", "SVG: one element goes to another layer alone");
    reset([]); placeSvg("far.svg", [el("", 1000), el("", 1020)]);
    check((its()[1] as any).paths[0].pts[0].x - (its()[0] as any).paths[0].pts[0].x === 20 && (its()[0] as any).paths[0].pts[0].x === 187.5, "SVG: too far out, it's centered as a whole");
    reset([]); placeSvg("one.svg", [el("x", 10)]);
    check(its().length === 1 && !its()[0].groupId && its()[0].name === "one.svg", "SVG: a single shape needs no group");
  }

  // an import larger than the work area is scaled down to it, proportions kept (the user, 2026-12-23)
  {
    const { placeSvg, placeVector, fitScale } = await import("../src/lib/actions/importing");
    const { workArea } = await import("../src/lib/workArea");
    const { unionBox } = await import("../src/lib/geom");
    const { getPrefs, setPrefs } = await import("../src/lib/prefs");
    const { w: W, h: H } = workArea(getState().machine);
    const box = (w: number, h: number, x = 0) => ({ name: "", paths: [{ closed: true, pts: [{ x, y: 0 }, { x: x + w, y: 0 }, { x: x + w, y: h }, { x, y: h }] }] });
    const at = () => { const b = unionBox(getState().doc.items)!; return [b.minX, b.minY, b.maxX - b.minX, b.maxY - b.minY]; };
    const is = (...want: number[]) => at().every((v, i) => Math.abs(v - want[i]) < 1e-6);
    check(fitScale(W, H) === 1 && fitScale(W * 0.9, H) === 1 && fitScale(W * 2, H) === 0.5 && fitScale(W * 2, H * 4) === 0.25 && fitScale(W * 2, 0) === 0.5, "fit: only what's larger than the work area, by the side that needs it most");
    reset([]); let note = placeSvg("big.svg", [box(W * 2, H / 2, 500), box(W, H / 2, 500)]);
    check(is(0, H * 0.375, W, H / 4) && note.includes("50%"), `fit: an SVG, scaled as a whole and centered (${at()} ${note})`);
    reset([]); note = placeSvg("full.svg", [box(W, H)]);
    check(is(0, 0, W, H) && note === "", "fit: one exactly the size of the work area is left alone");
    const part = (w: number, h: number) => ({ label: "", r: { groups: [["", box(w, h).paths, null]], widthMm: w, heightMm: h, warnings: [] } as any });
    reset([]); placeVector("big.dxf", [part(W, H * 4)]);
    check(is(W * 0.375, 0, W / 4, H), `fit: a DXF (${at()})`);
    reset([]); placeVector("two.pdf", [part(W * 2, 10), part(W * 0.2, 10)]);
    check(is(0, H / 2 - 2.5, W * 1.1 + 10, 5), `fit: pages by the same, for the largest (${at()})`);
    // a PDF's images go along, cropped, on one layer of their own behind the lines (PiLight#300)
    {
      const { withPictures } = await import("../src/lib/actions/importing");
      const { api } = await import("../src/lib/api");
      const real = api.importImage;
      let read = 0;
      const Im = (globalThis as any).Image;
      (globalThis as any).Image = class { onload?: () => void; set src(_: string) { queueMicrotask(() => this.onload?.()); } decode() { return Promise.resolve(); } };
      api.importImage = (async () => ({ id: `p${++read}`, w: 20, h: 10 })) as never;
      const pic = (x: number, clip: any[] = []) => ({ picture: 0, m: { a: W, b: 0, c: 0, d: 10, e: x, f: 0 }, clip });
      const page = { ...part(W * 2, 10), r: { ...part(W * 2, 10).r, pictures: [{ mime: "image/png", b64: "AA==" }], images: [pic(0), pic(W, [{ closed: true, pts: [{ x: W, y: 0 }, { x: W * 1.5, y: 0 }, { x: W * 1.5, y: 10 }, { x: W, y: 10 }] }])] } };
      reset([]);
      const parts = await withPictures("a.pdf", [page, page]);
      placeVector("a.pdf", parts);
      const items = getState().doc.items as any[], pics = items.filter((i) => i.kind === "image");
      check(read === 2 && pics.length === 4 && items[0].kind === "image" && items[2].kind === "vector", `pdf images: behind the lines, each file read once a page (${read} ${items.map((i) => i.kind)})`);
      check(new Set(pics.map((i) => i.layerId)).size === 1 && getState().doc.layers.find((l) => l.id === pics[0].layerId)?.mode === "image", "pdf images: one image layer");
      check(pics[0].groupId === items[2].groupId && pics[2].groupId !== pics[0].groupId, "pdf images: grouped with their page");
      check(Math.abs(pics[1].x - W / 2) < 1e-6 && Math.abs(pics[1].w - W / 2) < 1e-6 && Math.abs(pics[1].h - 5) < 1e-6, `pdf images: as large as the page's lines (${pics[1].x} ${pics[1].w})`);
      const m = pics[1].mask[0].pts;
      check(!pics[0].mask?.length && Math.abs(m[0].x - W / 2) < 1e-6 && Math.abs(m[1].x - W * 0.75) < 1e-6, `pdf images: the crop goes along (${m.map((q: any) => q.x)})`);
      reset([]); placeVector("scan.pdf", (await withPictures("scan.pdf", [{ label: "", r: { ...page.r, groups: [], images: [pic(0)] } }])));
      check(getState().doc.items.length === 1 && !(getState().doc.items[0] as any).groupId, "pdf images: a scan on its own");
      (globalThis as any).Image = Im;
      api.importImage = real;
    }
    setPrefs({ ...getPrefs(), fitImports: false });
    reset([]); note = placeSvg("big.svg", [box(W * 2, 10)]);
    check(is(-W / 2, H / 2 - 5, W * 2, 10) && note === "", "fit: turned off, it keeps its size");
    setPrefs({ ...getPrefs(), fitImports: true });
    check(getPrefs().fitImports, "fit: on again");
  }

  // a drawing's colors get layers of the same colors (the user, 2026-12-22)
  {
    const { placeSvg, placeVector } = await import("../src/lib/actions/importing");
    const { cssHex, shapeColor, MAX_LAYERS } = await import("../src/lib/importColors");
    const { eyeColor, freeLayerColor, LAYER_COLORS, PICKER_COLUMNS } = await import("../src/lib/layerColors");
    const { contrast } = await import("../src/lib/themes");
    const el = (color: string | undefined, at: number) => ({ name: "", paths: sq("", at).paths, color });
    const its = () => getState().doc.items;
    const colors = () => its().map((i) => getState().doc.layers.find((l) => l.id === i.layerId)!.color).join();
    const was = getState().doc.layers, wasActive = getState().activeLayerId;
    const line = (id: string, color: string, over = {}) => S.makeLayer(0, { id, color, speed: 77, ...over });
    const start = (layers: any[], active = layers[0].id) => { reset([]); setState({ inGroup: null, doc: { ...getState().doc, layers, items: [] }, activeLayerId: active }); };
    start([line("a", "#123456")]);
    placeSvg("c.svg", [el("#ff0000", 0), el("#0000ff", 20), el("#FF0000", 40), el("#fe0201", 60)]);
    check(colors() === "#ff0000,#0000ff,#ff0000,#fe0201" && getState().doc.layers.length === 3, `colors: a layer for each, shared by the same color (${colors()})`);
    check(getState().doc.layers[0].id === "a" && getState().doc.layers[0].speed === 77, "colors: the empty layer worked on takes the first, settings kept");
    S.undo();
    check(its().length === 0 && getState().doc.layers.length === 1 && getState().doc.layers[0].color === "#123456", "colors: one undo takes the shapes and layers back");
    // a layer with something on it isn't recolored; one with the color is used
    start([line("a", "#123456"), line("b", "#00ff00")]);
    setState({ doc: { ...getState().doc, items: [{ ...sq("mine", 0), layerId: "a" } as any] } });
    placeSvg("c.svg", [el("#00ff00", 20), el("#ff0000", 40)]);
    check(colors() === "#123456,#00ff00,#ff0000" && its()[1].layerId === "b", `colors: layers in use keep theirs (${colors()})`);
    // image, tool, hidden and locked layers aren't used, whatever their color
    for (const over of [{ mode: "image" }, { mode: "tool" }, { hidden: true }, { locked: true }]) {
      start([line("a", "#123456"), line("b", "#ff0000", over)], "b");
      placeSvg("c.svg", [el("#ff0000", 0)]);
      check(its()[0].layerId !== "b" && new Set(getState().doc.layers.map((l) => l.color)).size === getState().doc.layers.length, `colors: not on a layer that's ${JSON.stringify(over)}`);
    }
    // no color: the layer worked on, which then keeps its own
    start([line("a", "#123456")]);
    placeSvg("c.svg", [el(undefined, 0), el("#ff0000", 20)]);
    check(colors() === "#123456,#ff0000", "colors: a shape with none goes on the layer worked on");
    start([line("a", "#123456")]);
    placeSvg("c.svg", [el("#ff0000", 0), el("#ffffff", 20)]);
    check(!colors().includes("#ffffff") && getState().doc.layers.length === 2, "colors: white gets a layer that shows");
    start([line("a", "#123456")]);
    placeSvg("c.svg", Array.from({ length: 200 }, (_, k) => el(`#${(k * 80000 + 4096).toString(16).padStart(6, "0")}`, k)));
    check(its().length === 200 && getState().doc.layers.length <= MAX_LAYERS, `colors: not hundreds of layers (${getState().doc.layers.length})`);
    const far = (n: number) => Array.from({ length: n }, (_, k) => el(`#${[k % 5, Math.floor(k / 5) % 5, Math.floor(k / 25)].map((v) => (v * 45 + 20).toString(16).padStart(2, "0")).join("")}`, k));
    start([line("a", "#123456")]);
    const t0 = performance.now();
    check(placeSvg("c.svg", far(MAX_LAYERS)) === "" && getState().doc.layers.length === MAX_LAYERS, "colors: nothing to say when each has its layer");
    console.log(`(${MAX_LAYERS} layers took ${Math.round(performance.now() - t0)} ms)`);
    check(new Set(colors().split(",")).size === MAX_LAYERS, "colors: a hundred layers, each its own color");
    start([line("a", "#123456")]);
    const said = placeSvg("c.svg", far(MAX_LAYERS + 5));
    check(said.includes("100") && said.endsWith(": 5"), `colors: says how many joined another layer (${said})`);
    start([line("a", "#123456")]);
    check(placeSvg("c.svg", Array.from({ length: 90 }, (_, k) => el(`#0000${(k + 1).toString(16).padStart(2, "0")}`, k))) === "" && new Set(colors().split(",")).size === 90, "colors: a program's numbered shades each get a layer");
    start([line("a", "#123456")]);
    placeVector("d.dxf", [{ label: "", r: { groups: far(MAX_LAYERS + 5).map((e, k) => [`${k}`, e.paths, e.color]), widthMm: 30, heightMm: 10, warnings: [] } as any }]);
    check(!!getState().toast?.text.includes("closest one: 5"), "colors: said for a PDF, AI or DXF too");
    // PDF, AI and DXF: a group for each color
    start([line("a", "#123456")]);
    placeVector("d.ai", [{ label: "", r: { groups: [["Page 1", sq("", 0).paths, "#00ffff"], ["Page 1", sq("", 20).paths, "#000000"]], widthMm: 30, heightMm: 10, warnings: [] } as any }]);
    check(colors() === "#00ffff,#000000" && new Set(its().map((i) => i.groupId)).size === 1 && !!its()[0].groupId && its()[0].name === "d.ai", `colors: a PDF's too, in one group (${colors()})`);
    // a hundred layers that can be told apart (the user, 2026-12-24)
    {
      const eye = LAYER_COLORS.map(eyeColor);
      const least = (n: number) => Math.min(...eye.slice(0, n).flatMap((a, i) => eye.slice(0, i).map((b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]))));
      check(LAYER_COLORS.length === 100 && least(10) > 0.2 && least(40) > 0.1 && least(100) > 0.07, `layer colors: far apart (${[10, 40, 100].map((n) => least(n).toFixed(3)).join()})`);
      check(LAYER_COLORS.every((c) => contrast(c, "#ffffff")! >= 1.6 && contrast(c, "#141516")! >= 1.8), "layer colors: each shows on a white and on a dark work area");
      check(new Set(PICKER_COLUMNS.flat()).size === 100 && PICKER_COLUMNS.every((c) => c.length === 10), "layer colors: the picker has them all");
      const ls = [S.makeLayer(0)];
      while (ls.length < 130) ls.push(S.makeLayer(ls.length, { color: freeLayerColor(ls) }));
      check(ls.slice(0, 100).map((l) => l.color).join() === LAYER_COLORS.join() && new Set(ls.map((l) => l.color)).size === 130, "layer colors: new layers take them in order, then made-up ones");
      const lb = [S.makeLayer(0, { color: "#ff0000" })];
      check(!["#ff3d1a", "#dd2200", "#cc0044"].includes(freeLayerColor(lb)) && freeLayerColor(lb, "#00e000") === "#00e000", "layer colors: a new one stands out from those in use; a wanted one is kept when free");
    }
    check(cssHex("rgb(255, 0, 16)") === "#ff0010" && cssHex("rgba(1, 2, 3, 0)") === null && cssHex("none") === null && cssHex("color(srgb 1 0.5 0)") === "#ff8000", "colors: read as the browser writes them");
    check(shapeColor("#000000", "#00ff00") === "#00ff00" && shapeColor("#ff0000", null) === "#ff0000" && shapeColor("#000000", "#ffffff") === "#000000" && shapeColor(null, "#ffffff") === "#ffffff" && shapeColor(null, null) === undefined, "colors: the fill's, else the outline's");
    reset([]); setState({ doc: { ...getState().doc, layers: was }, activeLayerId: wasActive });
  }

  // pictures inside an SVG (the user, 2026-12-22)
  {
    const { pictureFrame, dataPicture } = await import("../src/lib/svg");
    const { placeSvg } = await import("../src/lib/actions/importing");
    const id = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    const pic = (over = {}) => ({ name: "", mime: "image/png", b64: "x", box: { x: 10, y: 20, w: 100, h: 50 }, fit: "xMidYMid meet", m: id, ...over });
    const say = (f: any) => [f.x, f.y, f.w, f.h, f.rotation].map((v) => +v.toFixed(4)).join();
    check(say(pictureFrame(pic(), 200, 100)) === "10,20,100,50,0", "SVG picture: in its box");
    check(say(pictureFrame(pic(), 100, 100)) === "35,20,50,50,0", "SVG picture: whole and in the middle of a box of another shape");
    check(say(pictureFrame(pic({ fit: "none" }), 100, 100)) === "10,20,100,50,0", "SVG picture: stretched when the file says so");
    const cut = pictureFrame(pic({ fit: "xMinYMin slice" }), 100, 100);
    check(say(cut) === "10,20,100,100,0" && cut.crop?.map((p) => `${p.x} ${p.y}`).join() === "10 20,110 20,110 70,10 70", "SVG picture: cut off at a box it fills");
    // scaled by 2 and turned a quarter: about its own middle
    const turned = pictureFrame(pic({ m: { a: 0, b: 2, c: -2, d: 0, e: 300, f: 0 } }), 200, 100);
    check(say(turned) === "110,70,200,100,90" && !turned.flipY, `SVG picture: scaled and turned (${say(turned)})`);
    check(pictureFrame(pic({ m: { ...id, d: -1 } }), 200, 100).flipY, "SVG picture: mirrored");
    check(dataPicture("data:image/png;base64,iV Bo\nRw==")?.b64 === "iVBoRw==" && dataPicture("photo.png") === null && dataPicture("https://a.b/c.png") === null && dataPicture("data:image/svg+xml;base64,PHN2Zz4=") === null, "SVG picture: only ones inside the file");
    setState({ inGroup: null }); reset([]);
    const image = { kind: "image", id: "pic", layerId: "locked", name: "p", imageId: "i", x: 40, y: 40, w: 10, h: 10, brightness: 0, contrast: 0, gamma: 1, invert: false } as any;
    placeSvg("p.svg", [{ name: "", paths: sq("", 10).paths }], [image]);
    const its = getState().doc.items;
    check(its.length === 2 && its[1].kind === "image" && !!its[0].groupId && its[0].groupId === its[1].groupId, "SVG picture: in one group with the shapes");
    reset([]); placeSvg("p.svg", [], [image]);
    check(getState().doc.items.length === 1 && !getState().doc.items[0].groupId, "SVG picture: alone, no group");
    reset([]);
  }

  // artwork drawn as one shape full of holes comes apart with Ungroup or Break Apart (issue 85)
  {
    const { placeSvg } = await import("../src/lib/actions/importing");
    const its = () => getState().doc.items as any[];
    const ring = (x: number, y: number, r: number) => ({ closed: true, pts: [{ x: x - r, y: y - r }, { x: x + r, y: y - r }, { x: x + r, y: y + r }, { x: x - r, y: y + r }] });
    const M = await import("../src/lib/actions/menu");
    const ornament = [ring(50, 50, 40), ring(30, 50, 5), ring(50, 50, 5), ring(70, 50, 5)];
    for (const how of ["arrange.ungroup", "arrange.breakApart"]) {
      setState({ inGroup: null }); reset([]);
      placeSvg("4.svg", [{ name: "", paths: ornament }]);
      check(its().length === 1 && its()[0].paths.length === 4, "one shape with holes comes in as one object");
      M.handleMenu(how);
      check(its().length === 4 && its().every((i) => i.paths.length === 1 && !i.groupId) && getState().selection.length === 4, `${how}: an object for each outline`);
      S.undo();
      check(its().length === 1 && its()[0].paths.length === 4, `${how}: one undo puts it back`);
    }
    // two shapes with holes: they part first, holes and all; a second time the holes come off
    reset([]);
    placeSvg("two.svg", [{ name: "", paths: [ring(50, 50, 10), ring(50, 50, 5), ring(90, 50, 10), ring(90, 50, 5)] }]);
    M.handleMenu("arrange.breakApart");
    check(its().map((i) => i.paths.length).join() === "2,2", "Break Apart: holes stay with their shapes first");
    M.handleMenu("arrange.breakApart");
    check(its().map((i) => i.paths.length).join() === "1,1,1,1", "Break Apart again: the holes come off");
    // a real group is undone first, and its shapes keep their holes
    reset([]);
    placeSvg("grouped.svg", [{ name: "", paths: ornament }, { name: "", paths: [ring(150, 50, 5)] }]);
    M.handleMenu("arrange.ungroup");
    check(its().map((i) => i.paths.length).join() === "4,1" && its().every((i) => !i.groupId), "Ungroup: a group's shapes keep their holes");
    // text stays whole
    reset([]);
    placeSvg("t.svg", [{ name: "", paths: ornament }]);
    setState({ doc: { ...getState().doc, items: its().map((i) => ({ ...i, text: { text: "o" } })) } });
    M.handleMenu("arrange.ungroup"); M.handleMenu("arrange.breakApart");
    check(its().length === 1 && its()[0].paths.length === 4, "text isn't taken apart into holes");
  }

  // tall script letters get room in the picture they're traced from; ordinary ones keep the picture as it was (issue 128)
  {
    const { inkRoom } = await import("../src/lib/textPath");
    const usual = inkRoom([{ ink: { left: 0, right: 300, ascent: 5, descent: 90 }, x: 0, y: 0 }], 25, 350, 180, 10);
    check(usual.x === 25 && usual.y === 25 && usual.w === 350 && usual.h === 180, "an ordinary font's picture is as before");
    const tall = inkRoom([{ ink: { left: 60, right: 420, ascent: 80, descent: 200 }, x: 0, y: 0 }], 25, 350, 180, 10);
    check(tall.x === 70 && tall.y === 90 && tall.w === 500 && tall.h === 300, "a script font's tall and long letters aren't cut off");
  }

  // LightBurn's tool layers T1 and T2 are guides: never a layer the laser runs (issue 67)
  {
    const { parseLbrn } = await import("../src/lib/lbrn");
    const lp = parseLbrn(`<LightBurnProject><CutSetting type="Cut"><index Value="0"/></CutSetting><CutSetting type="Tool"><index Value="30"/><name Value="T1"/><tabsEnabled Value="1"/><SubLayer type="Cut" index="1"/></CutSetting><CutSetting type="Cut"><index Value="31"/></CutSetting></LightBurnProject>`);
    check(lp.layers.map((l) => `${l.settings.name} ${l.settings.mode} ${l.settings.color} ${l.subs.length}`).join() === "C00 line #000000 0,T1 tool #f36926 0,T2 tool #0c96d9 0", "LightBurn's tool layers come in as Tool layers");
    // LightBurn 2.2's pages: the first page's shapes at the top, each further page a group with SubType "Page"
    const pg = parseLbrn(`<LightBurnProject CurrentPage="1" Page0Name="Front"><CutSetting type="Cut"><index Value="0"/></CutSetting><Shape Type="Rect" CutIndex="0" W="10" H="10" Cr="0"><XForm>1 0 0 1 20 20</XForm></Shape><Shape Type="Group" SubType="Page" Name="Back"><XForm>1 0 0 1 0 0</XForm><Children><Shape Type="Ellipse" CutIndex="0" Rx="5" Ry="5"><XForm>1 0 0 1 20 20</XForm></Shape></Children></Shape></LightBurnProject>`);
    check(pg.pages.join() === "Front,Back" && pg.currentPage === 1 && pg.items.map((i) => `${i.page ?? 0}${i.name}`).join() === "0Rectangle,1Circle", "LightBurn pages stay pages, with their names (not one group)");
  }

  // LightBurn's text stays text when PiLight draws the same outlines from its settings (the user, 2026-12-27)
  {
    const { lbTextSpec, qtFont } = await import("../src/lib/lbText");
    const { parseLbrn } = await import("../src/lib/lbrn");
    type S = import("../src/lib/types").TextSpec;
    // a make-believe font: each letter a block as wide and high as its character says
    const wideOf = (ch: string) => 0.3 + (ch.charCodeAt(0) % 7) / 10, highOf = (ch: string) => 0.5 + (ch.charCodeAt(0) % 5) / 10;
    const draw = async (s: S) => {
      const rows = s.content.split("\n"), gap = s.letterSpacing ?? 0;
      const len = (r: string) => Array.from(r).reduce((n, ch) => n + wideOf(ch) * s.size + gap, -gap), most = Math.max(...rows.map(len));
      return rows.flatMap((r, i) => {
        let x = s.align === "center" ? (most - len(r)) / 2 : s.align === "right" ? most - len(r) : 0;
        return Array.from(r).map((ch) => {
          const w = wideOf(ch) * s.size * 0.9, y = (i * (s.lineSpacing ?? 1.2) + 1) * s.size, t = y - highOf(ch) * s.size, x0 = x;
          x += wideOf(ch) * s.size + gap;
          return { closed: true, pts: [{ x: x0, y: t }, { x: x0 + w, y: t }, { x: x0 + w, y }, { x: x0, y }] };
        });
      });
    };
    const put = (ps: { closed: boolean; pts: { x: number; y: number }[] }[], [a, b, c, d]: number[]) => ps.map((p) => ({ ...p, pts: p.pts.map((q) => ({ x: a * q.x + c * q.y + 40, y: b * q.x + d * q.y - 7 })) }));
    const plain = { font: "F", bold: false, italic: false, height: 10, align: "center" as const, spaced: false };
    const as = async (s: Partial<S> & { content: string }, m: [number, number, number, number], more = {}) =>
      lbTextSpec({ ...plain, content: s.content, m, ...more }, put(await draw({ font: "F", size: 10, bold: false, italic: false, align: "center", ...s }), m), draw);
    const same = (v: number | undefined, w: number) => v !== undefined && Math.abs(v - w) < 0.02;
    const one = await as({ content: "Hello you" }, [1, 0, 0, 1]);
    check(one?.size === 10 && !one.skew && !one.rotation && !one.lineSpacing && one.content === "Hello you", "a plain LightBurn text comes in as text");
    const lean = await as({ content: "Hello" }, [1, 0, -0.64, 1]);
    check(!!lean?.skew && same(lean.skew[2], -0.64) && same(lean.skew[0], 1) && lean.size === 10, "a skewed one keeps its skew");
    const turned = await as({ content: "Hello" }, [0, 2, -2, 0]);
    check(turned?.size === 20 && turned.rotation === 90 && !turned.skew, "a turned one its angle, and its real size");
    const back = await as({ content: "Hello" }, [-1, 0, 0, 1]);
    check(!!back?.skew && back.skew[3] === -1 && Math.abs(back.rotation ?? 0) === 180, "a mirrored one stays mirrored");
    const more = await as({ content: "Hello\nto you all", lineSpacing: 1.5 }, [1, 0, 0, 1]);
    check(same(more?.lineSpacing, 1.5) && more?.size === 10, "several lines keep the room between them");
    const loose = await as({ content: "Hello", letterSpacing: 2 }, [2, 0, 0, 2], { spaced: true });
    check(same(loose?.letterSpacing, 4) && loose?.size === 20, "and letters the room between them");
    const other = lbTextSpec({ ...plain, content: "Hello", m: [1, 0, 0, 1] }, put(await draw({ font: "F", size: 10, bold: false, italic: false, content: "Jumpy" }), [1, 0, 0, 1]), draw);
    check((await other) === null, "outlines that aren't those words stay outlines");
    check(qtFont("Arial,-1,100,5,75,1,0,0,0,0")?.bold === true && qtFont("Arial,-1,100,5,50,0,0,0,0,0")?.bold === false && qtFont("Arial,-1,4096,5,400,0,0,0,0,0")?.bold === false && qtFont("Arial,-1,4096,5,700,1,0,0,0,0")?.italic === true && qtFont("") === null, "bold and italic, in old and new LightBurn files");
    const it = parseLbrn(`<LightBurnProject><Shape Type="Text" CutIndex="0" Font="Arial,-1,4096,5,400,0,0,0,0,0" Str="A&#10;b" H="25" LS="0" Ah="1" HasBackupPath="1"><BackupPath Type="Path"><XForm>1 0 0.5 1 10 10</XForm><VertList>V0 0V9 0V9 9</VertList><PrimList>L0 1L1 2L2 0</PrimList></BackupPath><XForm>1 0 0.5 1 10 10</XForm></Shape></LightBurnProject>`).items[0];
    const tx = it.kind === "vector" ? it.text : null;
    check(tx?.content === "A\nb" && tx.height === 25 && tx.align === "center" && tx.m.join() === "1,0,-0.5,1", "a LightBurn text's words and settings are read");
  }

  // LightBurn's Offset Fill is a fill, with its line interval (PiLight#194)
  {
    const { parseLbrn } = await import("../src/lib/lbrn");
    const l = parseLbrn(`<LightBurnProject><CutSetting type="Offset"><index Value="1"/><speed Value="100"/><interval Value="0.0423"/></CutSetting><CutSetting type="Scan"><index Value="2"/></CutSetting><CutSetting type="Cut"><index Value="3"/></CutSetting></LightBurnProject>`).layers.map((x) => x.settings);
    check(l[0].mode === "fill" && l[0].offsetFill === true && l[0].interval === 0.0423 && !l[0].outline, "a LightBurn Offset Fill layer stays one, with its line interval");
    check(l[1].mode === "fill" && !l[1].offsetFill && l[2].mode === "line", "its Fill and Line layers are as before");
  }

  // pictures come in as they are (issue 67)
  {
    const P = await import("../src/lib/prefs");
    check(!P.DEFAULT_PREFS.grayImports && !P.DEFAULT_PREFS.showImageAdjustments, "pictures keep their look unless asked");
    const kept = P.sanitizePrefs({ grayImports: true, showImageAdjustments: true, bedShade: "medium" });
    check(kept.grayImports && kept.showImageAdjustments && !("bedShade" in kept), "saved choices stay; an old work area color is dropped");
  }

  // File ▸ Open Recent (issue 67)
  {
    const R = await import("../src/lib/recent");
    let l: string[] = [];
    for (let i = 0; i < 12; i++) l = R.withRecent(l, `/a/${i}.pilight`);
    check(l.length === 10 && l[0] === "/a/11.pilight" && l[9] === "/a/2.pilight", "recent: the last ten, newest first");
    l = R.withRecent(l, "/a/5.pilight");
    check(l.length === 10 && l[0] === "/a/5.pilight" && l.filter((p) => p === "/a/5.pilight").length === 1, "recent: opened again, it moves to the top");
    check(R.recentNames(["/x/Sign.pilight", "C:\\jobs\\Sign.pilight", "/x/Tag.lbrn2"]).join() === "Sign.pilight (x),Sign.pilight (jobs),Tag.lbrn2", "recent: the folder tells two of one name apart");
  }

  // the Art Library's categories (issue 82)
  {
    const L = await import("../src/lib/artLibrary");
    const art = (id: string, name: string, category?: string) => ({ id, name, items: [], layers: [], images: {}, width: 1, height: 1, savedAt: 0, ...(category ? { category } : {}) });
    const all = [art("1", "Logo", "Shop"), art("2", "Coin jig", "Jigs"), art("3", "Border"), art("4", "Tag jig", "Jigs")];
    check(JSON.stringify(L.artCategories(all)) === '[{"name":"Jigs","count":2},{"name":"Shop","count":1}]', "art: categories by name, with their counts");
    check(L.categoryFor(all, "  jigs ") === "Jigs" && L.categoryFor(all, "Big  signs") === "Big signs" && L.categoryFor(all, "  ") === undefined, "art: a typed category matches one there, or is new, or none");
    check(L.searchArt(all, "jigs").length === 2 && L.searchArt(all, "coin jigs").length === 1 && L.searchArt(all, "border").length === 1, "art: search looks in names and categories");
    const cat = (l: any[]) => l.map((e) => e.category ?? "-").join();
    check(cat(L.moveCategory(all, "Jigs", "Fixtures")) === "Shop,Fixtures,-,Fixtures", "art: a category is renamed");
    check(cat(L.moveCategory(all, "Jigs", "JIGS")) === "Shop,JIGS,-,JIGS", "art: its capitals can be changed");
    check(cat(L.moveCategory(all, "Jigs", "shop")) === "Shop,Shop,-,Shop", "art: renamed onto another, they merge");
    const gone = L.moveCategory(all, "Jigs", "");
    check(cat(gone) === "Shop,-,-,-" && gone.length === 4 && !("category" in gone[1]), "art: removing one keeps its designs");
  }

  // a text on a path keeps the path, hidden (the user, 2026-12-19)
  {
    const P = await import("../src/lib/pathText");
    const G = await import("../src/lib/geom");
    const S = await import("../src/lib/store");
    const { runDoc } = await import("../src/lib/runOnly");
    await import("../src/lib/actions");
    const spec = { type: "ellipse", x: 0, y: 0, w: 40, h: 40, radius: 0, sides: 0, inner: 0 } as any;
    const circle = { kind: "vector", id: "c", layerId: "a", name: "Circle", shape: spec, paths: G.shapePaths(spec), groupId: "g" } as any;
    const shape = P.keptShape(circle);
    check(!shape.groupId && shape.shape === spec, "path text: the shape is kept as it was, out of its group");
    const letter = [{ advance: 4, paths: [{ closed: true, pts: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: -5 }] }] }];
    const text = { kind: "vector", id: "t", layerId: "a", name: "T", paths: [{ closed: true, pts: [{ x: 18, y: 0 }, { x: 22, y: 0 }, { x: 22, y: -5 }] }],
      text: { content: "A", font: "Arial", size: 5, bold: false, italic: false, onPath: { guide: P.guideOf(shape), offset: 0, spacing: 1, lift: 2, flip: false, shape } } } as any;
    const of = (d: any) => d.items.find((i: any) => i.id === "t");
    const moved = G.translate(text, 10, 5) as any;
    check(moved.text.onPath.shape.shape.x === 10 && moved.text.onPath.shape.shape.type === "ellipse" && moved.text.onPath.guide.pts[0].x === text.text.onPath.guide.pts[0].x + 10, "path text: moved, its circle goes along and stays a circle");
    const big = G.scaleAbout(text, 0, 0, 2, 2) as any;
    check(big.text.size === 10 && big.text.onPath.lift === 4 && big.text.onPath.shape.shape.w === 80, "path text: resized, its settings and circle follow");

    const doc = { layers: [{ id: "a", name: "A", mode: "line", enabled: true }], items: [text] } as any;
    const path = P.pathItem(text, "p", doc);
    const shown = { ...doc, items: [{ ...text, text: { ...text.text, onPath: { ...text.text.onPath, shape: path, shown: "p" } } }, path] };
    check(P.followPaths(shown, ["p"], () => letter) === shown, "path text: nothing changes until the path does");
    check(runDoc(shown, { selectedOnly: false } as any).items.length === 1, "path text: the path never runs");
    const dragged = { ...shown, items: shown.items.map((i: any) => (i.id === "p" ? G.translate(i, 100, 0) : i)) };
    const followed = P.followPaths(dragged, ["p"], () => letter);
    check(Math.abs(G.itemBox(of(followed)).minX - 118) < 0.5 && followed.items.length === 2, "path text: the text follows the path as it's dragged");
    check(P.followPaths(dragged, ["p"], () => null) === dragged, "path text: it waits for its letters");
    const folded = P.followPaths(followed, [], () => letter);
    check(folded.items.length === 1 && !of(folded).text.onPath.shown && of(folded).text.onPath.shape.shape.x === 100, "path text: select something else and the path is hidden again");
    check(P.followPaths(dragged, ["t"], () => letter).items.length === 1 && G.itemBox(of(P.followPaths(dragged, ["t"], () => letter))).minX > 117, "path text: changed and left at once, it still follows");
    const old = { ...text, text: { ...text.text, onPath: { ...text.text.onPath, shape: undefined } } };
    check(P.pathItem(old, "q", doc).paths[0].pts.length === text.text.onPath.guide.pts.length, "path text: one from before has its line to edit");
    check(P.pathItem(text, "q", { ...doc, layers: [{ ...doc.layers[0], id: "b" }] } as any).layerId === "a", "path text: a layer that's gone gives the text's");

    // symmetric nodes, so all of it can be shaped at once (the user, 2026-12-27)
    const Bz = await import("../src/lib/bezier");
    const even = (n: any) => !!n.in && !!n.out && Math.abs(n.in.x + n.out.x - 2 * n.x) < 1e-6 && Math.abs(n.in.y + n.out.y - 2 * n.y) < 1e-6 && n.sym && n.smooth;
    const easy = P.easyPath(circle);
    check(easy.shape === spec && easy.paths[0].nodes!.every(even) && easy.paths[0].pts === circle.paths[0].pts, "path text: a circle stays a circle, with symmetric nodes");
    const square = { kind: "vector", id: "s", layerId: "a", name: "S", shape: { ...spec, type: "rect" }, paths: G.shapePaths({ ...spec, type: "rect" }) } as any;
    const soft = P.easyPath(square);
    check(!soft.shape && soft.paths[0].nodes!.length === 4 && soft.paths[0].nodes!.every(even), "path text: a square's corners get handles");
    check(P.easyPath(square, false) === square, "path text: a square text already goes round stays square");
    const straight = P.easyPath({ kind: "vector", id: "l", layerId: "a", name: "L", paths: [{ closed: false, pts: [{ x: 0, y: 0 }, { x: 30, y: 0 }] }] } as any).paths[0];
    check(straight.nodes![0].out!.x === 10 && straight.nodes![1].in!.x === 20 && !straight.nodes![0].in && straight.pts.every((q) => q.y === 0), "path text: a line's ends get a handle each, and it's still straight");
    const uneven = Bz.symmetricNodes([{ x: 0, y: 0, out: { x: 5, y: 9 } }, { x: 20, y: 10, in: { x: 14, y: 10 }, out: { x: 22, y: 10 } }, { x: 40, y: 0 }], false);
    check(even(uneven[1]) && uneven[1].out!.x === 24 && uneven[0].out!.y === 9 && !!uneven[2].in, "path text: uneven handles keep their direction");

    // in the app's own design
    S.setState({ doc: shown, selection: ["p"], inGroup: null } as never);
    check(S.getState().doc === shown, "path text: shown while it's selected");
    S.setState({ selection: ["t"] });
    check(S.getState().doc.items.length === 1, "path text: hidden when the text is");
    const A = await import("../src/lib/actions");
    A.editTextPath("t");
    const st = S.getState();
    check(st.tool === "node" && st.doc.items.length === 2 && st.selection[0] === (of(st.doc).text.onPath.shown as string) && (st.doc.items[1] as any).paths[0].nodes.every(even), "Edit Path opens its nodes");
    S.setState({ tool: "select" });
    check(S.getState().doc.items.length === 2, "Esc goes on to moving it whole");
    S.setState({ tool: "node" });
    S.setState({ selection: ["t"] });
    check(S.getState().tool === "select" && S.getState().doc.items.length === 1, "a click on the text puts the path away, and node editing too");
  }

  // each imported picture on an image layer of its own (PiLight#106)
  {
    const S = await import("../src/lib/store");
    const line = S.makeLayer(0);
    S.setState({ doc: { ...S.getState().doc, layers: [line], items: [] }, activeLayerId: line.id });
    const img = (layerId: string, id: string) => ({ kind: "image", id, layerId, name: id, imageId: id, x: 0, y: 0, w: 1, h: 1, brightness: 0, contrast: 0, gamma: 1, invert: false }) as any;
    const a = S.ownImageLayer();
    S.setState({ doc: { ...S.getState().doc, items: [img(a, "a")] } });
    const b = S.ownImageLayer();
    const names = () => S.getState().doc.layers.map((l) => l.name).slice(1).join(", ");
    check(a !== b && S.getState().doc.layers.length === 3 && names() === "Image, Image 2", `a second picture gets its own layer (${names()})`);
    check(S.ownImageLayer() === b && S.getState().doc.layers.length === 3, "an image layer with nothing on it yet is used, not another made");
    check(S.layerFor("image") === a, "with the preference off, the first image layer");
    // "Image" deleted, "Image 2" kept: the next one takes the free name, not a second "Image 2" (issue 125)
    S.setState({ doc: { ...S.getState().doc, layers: S.getState().doc.layers.filter((l) => l.id !== a), items: [img(b, "b")] } });
    S.ownImageLayer();
    check(names() === "Image 2, Image", `a new image layer's name isn't one already used (${names()})`);
  }

  // Print & Cut: the two selected marks, which one is 1, and marks that follow the artwork
  {
    const S = await import("../src/lib/store");
    const G = await import("../src/lib/geom");
    const M = await import("../src/lib/printCut");
    const P = await import("../src/lib/actions/printAndCut");
    const cut = S.makeLayer(0);
    const dot = (id: string, x: number, y: number, groupId?: string) => ({ kind: "vector", id, layerId: cut.id, name: id, groupId, paths: M.markPaths(x, y).slice(2) }) as any;
    const cross = (id: string, x: number, y: number, groupId?: string) => ({ ...dot(id, x, y, groupId), paths: M.markPaths(x, y).slice(0, 2) }) as any;
    const start = (items: any[], selection = items.map((i) => i.id)) => S.setState({ doc: { layers: [cut], items } as any, selection, inGroup: null } as never);
    const at = () => { const m = M.marksOf(S.getState().doc); return m && [m.p1.x, m.p1.y, m.p2.x, m.p2.y].map((v) => Math.round(v)).join(","); };
    start([dot("a", 100, 80), dot("b", 10, 20), dot("c", 50, 50)], ["a", "b"]);
    P.useSelectedAsMarks();
    const d = S.getState().doc, off = d.layers.find((l) => l.name === "Registration marks");
    check(at() === "10,20,100,80", `print and cut: the two selected are the marks, the top one first (${at()})`);
    check(off?.enabled === false && d.items.filter((i) => i.layerId === off.id).map((i) => i.id).join() === "a,b", "print and cut: picked marks go on the layer that isn't burned");
    S.setState({ doc: { ...d, items: d.items.map((i) => G.translate(i, 5, 7)) } });
    check(at() === "15,27,105,87", `print and cut: moved artwork takes its marks along (${at()})`);
    P.alignToPrint({ x: 15, y: 27 }, { x: 105, y: 87 }, false);
    check(at() === "15,27,105,87" && Math.abs(G.itemBox(S.getState().doc.items[2]).minX + 2.1 - 55) < 0.1, "print and cut: a print lying where it's drawn moves nothing");
    P.alignToPrint({ x: 25, y: 27 }, { x: 115, y: 87 }, false);
    check(at() === "25,27,115,87", `print and cut: aligned, the marks are where they were found (${at()})`);
    // the steps: marks, printed, found, aligned
    const on = () => M.stepsDone(S.getState().doc, M.runFor(S.getState().doc, S.getState().printCut)).indexOf(false);
    check(on() === 4, `print and cut: aligned, on to framing (step ${on()})`);
    P.nextPrint();
    check(on() === 2, "print and cut: the next print is on to finding its marks");
    const was = S.getState();
    S.setState({ connected: true, status: { x: 30, y: 40, hasPos: true, state: "Idle" }, machine: { id: "m", motion: "gantry", bedW: 400, bedH: 400, redDot: { on: true, x: 3, y: -2, frame: true }, startFrom: { mode: "absolute" } } } as never);
    P.recordMark(1);
    check(on() === 2 && S.getState().printCut?.m1?.x === 33 && S.getState().printCut?.m1?.y === 38, "print and cut: a mark found with the red dot is where the dot is");
    {
      const F = await import("../src/lib/frame"), m = { ...S.getState().machine, startFrom: { mode: "current", anchor: 6 } } as any;
      const at = (mm: any) => { const p = F.headOnDesign({ x: 30, y: 40, state: "Idle" }, { x: 100, y: 200 }, mm, { progress: null, framing: false, runFrom: null }); return `${p.x},${p.y}`; };
      check(at(m) === "97,202" && at({ ...m, redDot: { ...m.redDot, on: false } }) === "100,200", `red dot: a job from the current position starts under it (${at(m)})`);
      check([{ redDot: { ...m.redDot, frame: false } }, { motion: "galvo" }, { rotary: { enabled: true } }].every((x) => F.aimOffset({ ...m, ...x }).x === 0), "red dot: not when it isn't framed with, on a galvo or a rotary");
    }
    P.recordMark(2);
    check(on() === 3, "print and cut: both found, on to aligning");
    // in a photo: how the marks look, and a click where there's no photo to look closer in
    {
      const own = { ...S.getState().doc.items[0], name: "Registration mark 1" } as any, doc = S.getState().doc;
      const looks = P.markLooks(doc, 1), xs = looks[0].paths.flatMap((p) => p.pts.map((q) => q.x));
      check(looks.map((l) => l.filled).join() === "false,true" && Math.abs(Math.min(...xs) + Math.max(...xs)) < 0.01, "marks in a photo: the user's own, about its middle, as lines or filled");
      const id = doc.regMarks!.ids![0][0];
      check(P.markLooks({ ...doc, items: doc.items.map((i) => (i.id === id ? { ...own, id } : i)) } as any, 1).length === 1, "marks in a photo: PiLight's own are printed as lines");
      S.setState({ markPicking: 1 } as never);
      P.markClicked({ x: 12, y: 34 });
      check(S.getState().printCut?.m1?.x === 12 && S.getState().markPicking === 0, "marks in a photo: the spot clicked, and no other mark left to click");
      S.setState({ markPicking: 2 } as never);
      P.markClicked({ x: 500, y: 34 });
      check(S.getState().printCut?.m2?.x !== 500 && S.getState().markPicking === 0, "marks in a photo: a click off the work area is no mark");
      const C = await import("../src/lib/caps");
      check(C.linkCaps({ connKind: "xtool-v2", machine: null }).noJog && !C.linkCaps({ connKind: "serial", machine: null }).noJog && !C.linkCaps({ connKind: "virtual", machine: null }).noJog, "print and cut: no arrows where the head can't be moved");
    }
    const back = S.getState().doc;
    P.alignToPrint({ x: 40, y: 27 }, { x: 130, y: 87 }, false);
    check(on() === 4, "print and cut: aligned");
    S.setState({ doc: back });
    check(on() === 3, "print and cut: undone, it's to be aligned again");
    S.setState({ connected: was.connected, status: was.status, machine: was.machine });
    S.setState({ doc: { ...S.getState().doc, items: S.getState().doc.items.filter((i) => i.id !== "a") } });
    check(at() === null && on() === 0, "print and cut: a deleted mark isn't one any more");
    // marks at the other two corners, each a circle and a separate cross
    const four = [dot("a", 100, 20), cross("a2", 100, 20), dot("b", 10, 80), cross("b2", 10, 80)];
    start(four);
    P.useSelectedAsMarks();
    check(at() === "100,20,10,80", `print and cut: a cross in a circle is one mark (${at()})`);
    check(M.twoMarks([dot("a", 0, 0, "g"), cross("a2", 9, 0, "g"), dot("b", 90, 0, "h"), cross("b2", 99, 0, "h")])?.map((m) => m.length).join() === "2,2", "print and cut: a group is one mark");
    check(!M.twoMarks([dot("a", 0, 0)]) && !M.twoMarks([dot("a", 0, 0), dot("b", 50, 0), dot("c", 99, 0)]), "print and cut: one or three aren't two marks");
    start([dot("c", 50, 50)]);
    P.addRegistrationMarks();
    const own = S.getState().doc.items.filter((i) => i.name.startsWith("Registration"));
    check(M.twoMarks(own)?.map((m) => m[0].id).join() === S.getState().doc.regMarks?.ids?.map((i) => i[0]).join(), "print and cut: PiLight's own two marks, though grouped, are two");
    P.resetPrintAndCut();
    check(!S.getState().doc.regMarks && S.getState().doc.items.map((i) => i.id).join() === "c" && S.getState().doc.layers.length === 1, "print and cut: Reset takes PiLight's marks and their layer off");
    start([dot("a", 100, 80), dot("b", 10, 20), dot("c", 50, 50)], ["a", "b"]);
    P.useSelectedAsMarks();
    S.setState({ selection: ["a", "c"] });
    P.useSelectedAsMarks();
    check(S.getState().doc.items.map((i) => (i.layerId === cut.id ? "cut" : "mark")).join() === "mark,cut,mark", "print and cut: a mark no longer used goes back to its layer");
    const mach = S.getState().machine;
    S.setState({ machine: { id: "m", startFrom: { mode: "current", anchor: 4, userX: 0, userY: 0, headX: 0, headY: 0 } } } as never);
    P.alignToPrint({ x: 50, y: 50 }, { x: 100, y: 80 }, false);
    check(S.getState().machine?.startFrom.mode === "absolute" && S.getState().machine?.startFrom.anchor === 4, "print and cut: aligning sets Start from to Absolute");
    S.setState({ machine: mach });
    P.resetPrintAndCut();
    check(S.getState().doc.items.every((i) => i.layerId === cut.id) && S.getState().doc.items.length === 3 && !S.getState().doc.regMarks, "print and cut: Reset puts picked marks back on their layers");
    // the cut line: on a temporary layer, the only one that runs, gone when the job is done (the user, 2026-12-22)
    {
      const J = await import("../src/lib/jobLog");
      const { api } = await import("../src/lib/api");
      const real = api.cutLine, asked: any[] = [];
      api.cutLine = (async (items: any[], distance: number) => { asked.push([items.length, distance]); return [M.markPaths(50, 50)[2]]; }) as never;
      const quiet = S.makeLayer(1, { enabled: false }), art = S.makeLayer(2);
      S.setState({ doc: { layers: [cut, quiet, art], items: [dot("a", 100, 80), dot("b", 10, 20), { ...dot("c", 50, 50), layerId: art.id }, dot("d", 60, 50)] } as any, selection: ["a", "b"], printCut: null, series: { kind: "idle" }, activeLayerId: art.id } as never);
      P.useSelectedAsMarks();
      P.alignToPrint({ x: 10, y: 20 }, { x: 100, y: 80 }, false);
      const o = { distance: 2, corners: "round", holes: false } as const;
      const doc = () => S.getState().doc, line = () => M.cutLayer(doc());
      const outputs = () => doc().layers.filter((l) => l.enabled).map((l) => l.id).join();
      const was = outputs();
      check(on() === 4 && M.cutAround(doc(), ["a", "d"]).map((i) => i.id).join() === "d" && M.cutAround(doc(), ["a"]).map((i) => i.id).join() === "c,d", "cut line: round what's selected or everything, never the marks");
      await P.makeCutLine(o, []);
      check(!!line() && line()!.mode === "line" && !!line()!.cut && asked.at(-1).join() === "2,2" && S.getState().activeLayerId === line()!.id, "cut line: on a cut layer of its own");
      check(on() === 5, "cut line: its settings come next");
      P.cutLineSet();
      check(on() === 6, "cut line: on to cutting");
      S.updateLayer(line()!.id, { speed: 7, powerMax: 65 });
      const id = line()!.id;
      await P.makeCutLine({ ...o, distance: 3 }, []);
      check(line()!.id === id && line()!.speed === 7 && doc().items.filter((i) => i.layerId === id).length === 1, "cut line: made again, it takes the old one's place and keeps the settings");
      check(!M.runsOnlyCutLine(doc()), "cut line: an ordinary job isn't the cut");
      const only = M.onlyCutLine(doc());
      check(only.layers.filter((l) => l.enabled).map((l) => l.id).join() === id && M.onlyCutLine(only) === only, "cut line: every other layer is off");
      check(M.withoutCutLine(only).layers.filter((l) => l.enabled).map((l) => l.id).join() === was, "cut line: only the layers that were on come back on");
      const unwatch = P.watchCutLine();
      const run = (how: "done" | "stop") => {
        J.jobStarted({ project: "", machine: "", connection: "", layers: [], estimateS: 1, cutMm: 1 });
        J.jobProgress({ running: true, acked: 0, total: 9, errors: 0, elapsedS: 0 } as never);
        J.jobProgress({ running: false, acked: how === "done" ? 9 : 4, total: 9, errors: 0, elapsedS: 1 } as never);
      };
      run("done");
      check(!!line(), "cut line: another job finishing leaves it");
      S.setState({ doc: only });
      run("stop");
      check(line()?.id === id && outputs() === id, "cut line: a stopped cut can be started again");
      run("done");
      check(line()?.id === id && outputs() === id && !!S.getState().printCut?.cutDone && on() === 6, "cut line: done, everything stays set for the next print");
      await P.nextPrint();
      check(on() === 2 && line()?.id === id && outputs() === id && !S.getState().printCut?.cutDone, "cut line: the next print keeps the line, with the other layers off");
      const kept = S.getState();
      P.finishPrintAndCut();
      check(!line() && outputs() === was && M.stepsDone(doc(), S.getState().printCut!).every(Boolean), "cut line: Next Print pressed by mistake, Finished still ends it");
      S.setState({ doc: kept.doc, printCut: kept.printCut });
      P.alignToPrint({ x: 10, y: 20 }, { x: 100, y: 80 }, false);
      run("done");
      P.finishPrintAndCut();
      check(!line() && !doc().cutLine && outputs() === was && doc().items.map((i) => i.id).join() === "a,b,c,d" && M.stepsDone(doc(), S.getState().printCut!).every(Boolean), "cut line: Finished, its layer is gone and the others are on again");
      check(S.getState().activeLayerId !== id && doc().layers.some((l) => l.id === S.getState().activeLayerId), "cut line: another layer is active then");
      await P.nextPrint();
      check(on() === 2 && line()?.speed === 7 && line()?.powerMax === 65 && asked.at(-1).join() === "2,3", "cut line: a print after Finished has it again, with its settings");
      P.alignToPrint({ x: 10, y: 20 }, { x: 100, y: 80 }, false);
      check(on() === 6, "cut line: the next print goes from aligning to cutting");
      // a jig: the next print lies where the last one did (the user, 2026-12-22)
      const laser = S.getState().machine;
      S.setState({ machine: { id: "m", startFrom: { mode: "absolute" } } } as never);
      P.setJig(true);
      P.alignToPrint({ x: 12, y: 20 }, { x: 102, y: 80 }, false);
      S.setState({ doc: M.onlyCutLine(doc()) });
      run("done");
      check(!!S.getState().printCut?.cutDone, "jig: a cut is done");
      await P.nextPrint();
      check(on() === 6 && !S.getState().printCut?.cutDone && !!line(), "jig: Next Print goes straight to cutting");
      P.finishPrintAndCut();
      await P.nextPrint();
      check(on() === 6 && !!line(), "jig: also after Finished");
      P.setJig(false);
      await P.nextPrint();
      check(on() === 2 && P.lastSpots()?.m1.x === 12, "jig: off, the marks are to be found again; the last positions are kept");
      P.useLastSpots();
      check(on() === 3 && S.getState().printCut?.m2?.x === 102, "jig: the last positions are used, on to aligning");
      S.setState({ machine: laser });
      S.commit(M.onlyCutLine(doc()));
      P.resetPrintAndCut();
      check(!doc().cutLine && doc().items.length === 4 && doc().layers.filter((l) => l.enabled).map((l) => l.id).join() === was, "cut line: Start Over takes it off too");
      unwatch();
      api.cutLine = real;
    }
    check(M.marksOf({ layers: [], items: [], regMarks: { p1: { x: 1, y: 2 }, p2: { x: 3, y: 4 } } } as any)?.p2.y === 4, "print and cut: marks from an older project");
  }

  // a detailed object being dragged (PiLight#165): its outline and box follow it without being worked out again
  {
    const D = await import("../src/lib/drawPath"), B = await import("../src/lib/geom");
    const it = { kind: "vector", id: "v", layerId: "l", name: "v", paths: [{ closed: true, pts: [{ x: 1, y: 2 }, { x: 11, y: 2 }, { x: 6, y: 22 }] }] } as any;
    B.itemBox(it).minX = -99;
    check(B.itemBox(it).minX === 1, "a box asked for is the caller's own to change");
    const a = B.translate(it, 5, -1) as any, b = B.translate(a, 2, 3) as any;
    D.movedFrom(a.paths, it.paths, 5, -1);
    D.movedFrom(b.paths, a.paths, 2, 3);
    const from = D.baseOf(b.paths), box = B.itemBox(b), fresh = B.itemBox({ ...b, paths: structuredClone(b.paths) });
    check(from.base === it.paths && from.dx === 7 && from.dy === 2, "an outline moved twice is the first one, shifted by both");
    check(D.pointCount(b.paths) === 3 && D.pointCount(it.paths) === 3, "vertex count is shared across moved copies");
    check(box.minX === 8 && box.minY === 4 && box.maxX === 18 && box.maxY === 24 && JSON.stringify(box) === JSON.stringify(fresh), "the box moves with the object");
    check(D.baseOf(it.paths).base === it.paths && D.baseOf(it.paths).dx === 0, "an object that wasn't moved is its own");
  }

  // a letter's hole that is an object of its own is filled with the letter, so it stays empty (the user, 2026-12-24)
  {
    const { fillsTogether } = await import("../src/lib/drawPath"), { itemBox } = await import("../src/lib/geom");
    const sq = (id: string, layerId: string, x: number, y: number, w: number, h = w, closed = true) => ({ kind: "vector", id, layerId, name: id, paths: [{ closed, pts: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] }] }) as any;
    const of = (...items: any[]) => { const g = fillsTogether(items, itemBox); return items.map((i) => `${i.id}:${(g.get(i.id) ?? []).map((x: any) => x.id).join("")}`).join(" "); };
    check(of(sq("a", "l", 0, 0, 10), sq("b", "l", 2, 2, 4), sq("c", "l", 50, 0, 5)) === "a:ab b:ab c:", "a hole goes with its letter, a shape by itself doesn't");
    check(of(sq("a", "l", 0, 0, 10), sq("b", "m", 2, 2, 4)) === "a: b:", "not with another layer's");
    check(of(sq("a", "l", 0, 0, 10), sq("b", "l", 2, 2, 4, 4, false)) === "a: b:", "an open line isn't filled");
    check(of(sq("a", "l", 0, 0, 10, 2), sq("b", "l", 1, 8, 10, 2), sq("c", "l", 5, 0, 2, 10)) === "a:abc b:abc c:abc", "a shape joins two that didn't meet");
    check(of(sq("a", "l", 0, 0, 30, 2), sq("b", "l", 1, 20, 30, 2), sq("c", "l", 2, 10, 30, 11), sq("d", "l", 3, 1, 5, 10)) === "a:abcd b:abcd c:abcd d:abcd", "…and what the joined ones meet");
  }

  // centers line up on the first object selected, which stays put (PiLight#183); edges on the whole selection's
  {
    const S = await import("../src/lib/store");
    const A = await import("../src/lib/actions/arrange");
    const G = await import("../src/lib/geom");
    const box = (id: string, x: number, y: number, w: number, group?: string) => ({ kind: "vector", id, layerId: "a", name: id, ...(group ? { groupId: group } : {}), paths: [{ closed: true, pts: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + w }, { x, y: y + w }] }] });
    const layer = { ...S.getState().doc.layers[0], id: "a" };
    const run = (how: string, selection: string[]) => {
      S.setState({ doc: { layers: [layer], items: [box("small", 0, 0, 10), box("big", 100, 50, 40)] } as any, selection, inGroup: null } as never);
      A.align(how);
      return S.getState().doc.items.map((i) => { const b = G.itemBox(i); return `${(b.minX + b.maxX) / 2},${(b.minY + b.maxY) / 2}`; }).join(" ");
    };
    check(run("alignCenter", ["big", "small"]) === "120,70 120,70", `centered on the first one selected (${run("alignCenter", ["big", "small"])})`);
    check(run("alignCenter", ["small", "big"]) === "5,5 5,5", "…whichever that is");
    check(run("alignHCenter", ["big", "small"]) === "120,5 120,70", "across only");
    check(run("alignLeft", ["big", "small"]) === "5,5 20,70", "edges still line up on the outermost");
  }

  // a held arrow: short jogs, never far ahead of the clock (PiLight#178), and where Go to Origin goes
  {
    const { nextChunks, chunkMm, AHEAD_MS } = await import("../src/lib/holdJog");
    check(chunkMm(3000) === 5, "50 mm/s is 5 mm a time");
    let plan = { until: 0, gone: 0 }, sent = 0, far = 0;
    for (let now = 1000; now <= 2000; now += 40) { const r = nextChunks(plan, now, 3000, 400); plan = r.plan; sent += r.n; far = Math.max(far, plan.until - now); }
    check(sent * 5 >= 50 && sent * 5 <= 65, `a second's hold is about 50 mm (${sent * 5})`);
    check(far >= AHEAD_MS && far < AHEAD_MS + 100, `never more than that ahead (${far} ms)`);
    check(nextChunks(plan, 60_000, 3000, 400).n === 3, "after a stall it doesn't catch up");
    check(nextChunks({ until: 0, gone: 398 }, 0, 3000, 400).n === 0, "no further than the bed is long");
    const { originPoint } = await import("../src/lib/actions/laser");
    const at = (o: object) => { const p = originPoint({ bedW: 300, bedH: 200, origin: "frontLeft", startFrom: { mode: "absolute", userX: 7, userY: 9 }, ...o } as never); return `${p.x},${p.y}`; };
    check(at({}) === "0,200" && at({ origin: "rearLeft" }) === "0,0" && at({ origin: "rearRight" }) === "300,0" && at({ origin: "center" }) === "150,100", "the laser's own zero");
    check(at({ startFrom: { mode: "user", userX: 7, userY: 9 } }) === "7,9", "the user's origin while it's in use");
    // none set: the laser's own zero, wherever this one has it (not the design's 0, 0, at the back left)
    const none = { startFrom: { mode: "user", userX: 0, userY: 0 } };
    check(at(none) === "0,200" && at({ ...none, origin: "rearLeft" }) === "0,0" && at({ ...none, origin: "rearRight" }) === "300,0" && at({ ...none, origin: "center" }) === "150,100", "User origin is the laser's own zero until one is set");
    check(at({ startFrom: { ...none.startFrom, userSet: true } }) === "0,0", "one set at the back left stays there");
  }

  // where a click will put a point (PiLight#204)
  {
    const { snapPoint, nearestLine, closesAt } = await import("../src/lib/snap");
    const lines = { x: [{ at: 0, what: "area" }, { at: 50, what: "edge" }, { at: 53, what: "guide" }], y: [{ at: 20, what: "center" }] } as any;
    const whole = (v: number) => Math.round(v);
    const s = snapPoint({ x: 52, y: 90.4 }, lines, 3, whole);
    check(s.at.x === 53 && s.x?.what === "guide" && s.at.y === 90 && !s.y && s.grid, "the nearest line one way, the grid the other");
    const c = snapPoint({ x: 49, y: 21 }, lines, 3, whole);
    check(c.at.x === 50 && c.at.y === 20 && c.x?.what === "edge" && c.y?.what === "center" && !c.grid, "lined up both ways: not the grid's");
    const f = snapPoint({ x: 30.3, y: 90.4 }, lines, 3, null);
    check(f.at.x === 30.3 && f.at.y === 90.4 && !f.grid, "nothing near and no grid: where the mouse is");
    check(nearestLine([10, 49], lines.x, 2)?.d === 1 && nearestLine([10], lines.x, 2) === null, "any of a box's lines");
    {
      // SVG export keeps the curves (2026-12-26)
      const { svgData, svgShape } = await import("../src/lib/svgExport"), { parsePathNodes } = await import("../src/lib/svg"), B = await import("../src/lib/bezier");
      const same = (a: any, b: any) => (!a && !b) || (!!a && !!b && Math.hypot(a.x - b.x, a.y - b.y) < 1e-4);
      const back = (p: any, x0 = 0, y0 = 0) => { const [q] = parsePathNodes(svgData([p], x0, y0)), f = (h: any) => h && { x: h.x + x0, y: h.y + y0 }; return q.closed === p.closed && q.nodes!.length === p.nodes.length && q.nodes!.every((n, i) => same(f(n), p.nodes[i]) && same(f(n.in), p.nodes[i].in) && same(f(n.out), p.nodes[i].out)); };
      const slot = B.withNodes(B.filletNodes([{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 10 }, { x: 0, y: 10 }], 4), true);
      const wave = B.withNodes([{ x: 1, y: 2, out: { x: 3.33333, y: -4 } }, { x: 9, y: 2, in: { x: 7, y: 8 } }, { x: 20, y: 2 }], false);
      check(back(slot, 5, -3) && back(wave), "curves and straight sides come back the same from the exported SVG");
      check((svgData([slot]).match(/C/g) ?? []).length === 4 && !/[ML]\S+ \S+L.*L.*L.*L/.test(svgData([slot])), "a rounded corner is one curve");
      check(svgData([{ closed: true, pts: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 1e-9 }] }], 1, 0) === "M-1 0L4 0L4 0Z", "points without curves stay lines");
      check(svgShape([B.withNodes(B.ellipseNodes(30, 20, 10, 5), true)], "a", 10, 0) === '<ellipse cx="20" cy="20" rx="10" ry="5" a/>', "an ellipse is an ellipse");
      check(svgShape([B.withNodes(B.ellipseNodes(3, 2, 1.5, 1.5), true)], "a").startsWith('<circle cx="3" cy="2" r="1.5"'), "a circle is a circle");
      const turned = B.ellipseNodes(0, 0, 10, 5).map((n) => B.mapNode(n, (p) => ({ x: p.x * 0.8 - p.y * 0.6, y: p.x * 0.6 + p.y * 0.8 })));
      check(svgShape([B.withNodes(turned, true)], "a").startsWith("<path d=\"M8 6C"), "a turned one keeps its curves");
      const bent = B.ellipseNodes(0, 0, 10, 5); bent[1] = { ...bent[1], out: { x: -4, y: 6 } };
      check(svgShape([B.withNodes(bent, true)], "a").startsWith("<path"), "an edited one isn't an ellipse");
      const ring = [B.withNodes(B.ellipseNodes(0, 0, 10, 10), true), B.withNodes(B.ellipseNodes(0, 0, 5, 5), true)];
      check((svgShape(ring, "a").match(/M/g) ?? []).length === 2, "a ring is one shape, so its hole stays a hole");
    }
    // an outline's own points: ends, corners and middles
    const { spotsOf, nearestSpot } = await import("../src/lib/snap");
    const { ellipseNodes, withNodes } = await import("../src/lib/bezier");
    const said = (paths: any[]) => spotsOf(paths).map((q) => `${q.what} ${+q.x.toFixed(2)},${+q.y.toFixed(2)}`).join(" | ");
    const open = [{ closed: false, pts: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 20 }] }];
    check(said(open) === "end 0,0 | mid 5,0 | end 10,0 | mid 10,10 | end 10,20", `an open line's ends, corner and middles (${said(open)})`);
    const box4 = [{ closed: true, pts: [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 8 }, { x: 0, y: 8 }, { x: 0, y: 0 }] }];
    check(spotsOf(box4).length === 8 && spotsOf(box4) === spotsOf(box4), "a box that repeats its first point: four corners, four middles, worked out once");
    const round = [{ closed: true, pts: Array.from({ length: 90 }, (_, i) => ({ x: Math.cos((i * Math.PI) / 45), y: Math.sin((i * Math.PI) / 45) })) }];
    check(spotsOf(round).length === 0, "a curve made of short lines has none of its own");
    const circle = [withNodes(ellipseNodes(0, 0, 10, 10), true)];
    check(spotsOf(circle).filter((q) => q.what === "end").length === 4 && spotsOf(circle).every((q) => Math.abs(Math.hypot(q.x, q.y) - 10) < 0.01), "a circle's quarters and their middles, on the circle");
    const near = nearestSpot({ x: 9.2, y: 0.5 }, [spotsOf(open)], 2);
    check(near?.what === "end" && near.x === 10 && nearestSpot({ x: 5, y: 0.5 }, [spotsOf(open)], 2)?.what === "mid" && !nearestSpot({ x: 5, y: 0.5 }, [spotsOf(open)], 4), "the nearest one; not the middle of a short line");
    const on = snapPoint({ x: 9.2, y: 0.5 }, lines, 3, whole, near);
    check(on.at.x === 10 && on.at.y === 0 && on.x?.what === "end" && !on.grid, "before the lines and the grid");
    const tri = [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }];
    check(closesAt(tri, { x: 1, y: 1 }, 2) === tri[0] && !closesAt(tri, { x: 3, y: 1 }, 2) && !closesAt(tri.slice(0, 2), { x: 0, y: 0 }, 2), "closes near the first point, once there are three");
  }

  // guidelines, and a layer's settings copied to another (PiLight#186)
  {
    const S = await import("../src/lib/store");
    const G = await import("../src/lib/guides");
    const L = await import("../src/lib/layerSettings");
    let d: any = { layers: [], items: [] };
    d = G.placeGuide(d, "x", null, 50);
    check(G.placeGuide(d, "x", null, 50) === d && G.placeGuide(d, "y", null, null) === d, "no second one in the same place, none let go outside");
    d = G.placeGuide(d, "y", null, 20);
    check(JSON.stringify(d.guides) === '[{"axis":"x","at":50},{"axis":"y","at":20}]', "one each way");
    check(G.guideNear(d, { x: 50.5, y: 90 }, 1) === 0 && G.guideNear(d, { x: 52, y: 20.2 }, 3) === 1 && G.guideNear(d, { x: 60, y: 60 }, 1) === null, "the nearest one is grabbed");
    check(G.placeGuide(d, "x", 0, 50) === d && G.placeGuide(d, "x", 0, 70).guides![0].at === 70, "moved, or left as it was");
    const one = G.placeGuide(d, "x", 0, null);
    check(one.guides!.length === 1 && G.placeGuide(one, "y", 0, null).guides === undefined, "dragged off the work area it's gone");
    const a = { x: 100, y: 50 }, z = { x: 500, y: 350 };
    check(G.rulerAt({ x: 80, y: 200 }, a, z) === "x" && G.rulerAt({ x: 300, y: 360 }, a, z) === "y" && !G.rulerAt({ x: 80, y: 360 }, a, z) && !G.rulerAt({ x: 300, y: 200 }, a, z), "the rulers are beside the work area, not its corner");

    const cut = { ...S.makeLayer(0, { id: "a", name: "Cut", color: "#111111", speed: 7, powerMax: 90, passes: 3, mode: "line", cut: true, subs: [{ ...S.makeLayer(1, { id: "s", name: "Sub", mode: "fill", speed: 99 }), runLast: true }] as any }) };
    const fill = S.makeLayer(1, { id: "b", name: "Fill", color: "#222222", mode: "fill", enabled: false, locked: true, laserSource: "diode" });
    const pic = S.makeLayer(2, { id: "c", name: "Photo", mode: "image" });
    const doc: any = { layers: [cut, fill, pic], items: [{ id: "p", kind: "image", layerId: "c" }, { id: "v", kind: "vector", layerId: "b" }] };
    check(!L.canPaste(doc, "b") && L.pasteSettings(doc, "b") === doc, "nothing copied yet");
    L.copySettings(doc.layers, "a");
    const b = L.pasteSettings(doc, "b").layers[1];
    check(b.speed === 7 && b.powerMax === 90 && b.passes === 3 && b.mode === "line" && b.cut && b.laserSource === undefined, "every setting comes along, and what the copied layer doesn't have goes");
    check(b.id === "b" && b.name === "Fill" && b.color === "#222222" && b.enabled === false && b.locked && !b.subs, "it stays its own layer");
    check(!L.canPaste(doc, "c") && L.canPaste({ ...doc, items: [] }, "c"), "pictures keep an Image layer");
    const s = L.pasteSettings(doc, "a~s").layers[0].subs![0] as any;
    check(s.speed === 7 && s.id === "s" && s.runLast && !("color" in s && s.color === "#111111"), "onto a sub-layer, which still runs last");
    L.copySettings(doc.layers, "a~s");
    check(L.pasteSettings(doc, "b").layers[1].speed === 99 && !("runLast" in L.pasteSettings(doc, "b").layers[1]), "and from one");
    L.copySettings(doc.layers, "c");
    check(!L.canPaste(doc, "b") && L.canPaste(doc, "a"), "an Image layer's settings don't go on shapes");
  }

  // the Virtual Laser's materials
  {
    const M = await import("../src/lib/simMaterials");
    const good = { id: "own-1", name: " Ash ", base: "#AABBCC", mark: "#000000", look: "grain", marks: "easily", cuts: true, thickness: 4 };
    const l = M.readOwn([good, good, { ...good, id: "own-2", base: "red", mark: 5, look: "x", marks: "toString", cuts: 1, thickness: -1 }, { ...good, id: "plywood" }, { ...good, id: "own-3", name: " " }, null, 5]);
    check(l.length === 2 && l[0].name === "Ash" && l[0].base === "#AABBCC", "materials are read once each, and only the user's");
    check(l[1].base === "#d8b07c" && l[1].mark === "#2a1608" && l[1].look === "plain" && l[1].marks === "normally" && l[1].cuts === false && l[1].thickness === 3, "what can't be right is put right");
    check(M.readOwn("x").length === 0 && M.readOwn(null).length === 0, "none saved, or a broken list");
    const two = M.simMaterial(l[0]), thick = M.simMaterial({ ...l[0], thickness: 8 }), whole = M.simMaterial({ ...l[0], cuts: false });
    check(thick.cut === 2 * two.cut! && whole.cut === undefined, "a thicker one takes more to cut");
    for (const [k, m] of Object.entries(M.BUILT_IN)) {
      check(/^#[0-9a-f]{6}$/.test(m.base) && /^#[0-9a-f]{6}$/.test(m.mark) && m.e0 > 0 && (m.cut === undefined || m.cut > 4 * m.e0) && m.thickness > 0, `${k} can be drawn`);
      const own = M.likeThis("own-x", m, "Mine"), back = M.simMaterial(own);
      check(M.readOwn([own]).length === 1 && back.base === m.base && !!back.cut === !!m.cut && back.e0 / m.e0 < 2.1 && m.e0 / back.e0 < 2.1, `one made from ${k} is like it`);
    }
    check(M.usualMaterial({ motion: "galvo", kind: "fiber" }) === "stainless" && M.usualMaterial({ motion: "galvo", kind: "co2" }) === "plywood" && M.usualMaterial({ motion: "gantry", kind: "diode" }) === "plywood", "what starts on the bed");
  }

  // Test rotation on the Virtual Laser
  {
    const R = await import("../src/lib/rotarySim");
    const m = (motion: string, kind: string) => ({ motion, rotary: { kind, objectDiameter: 80, rollerDiameter: 40 } }) as any;
    const g = R.testTurn(m("gantry", "roller"), 1000), roll = R.testTurn(m("galvo", "roller"), 0), chuck = R.testTurn(m("galvo", "chuck"), 0);
    const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
    check(near(g.surface, Math.PI * 80) && near(roll.surface, Math.PI * 40) && near(chuck.surface, -Math.PI * 80), "a gantry turns the object once, a galvo its roller or chuck");
    check(R.turnAt(g, 1000) === 0 && near(R.turnAt(g, 2500), g.surface / 2) && near(R.turnAt(g, 4000), g.surface) && near(R.turnAt(g, 5500), g.surface / 2) && R.turnAt(g, 7000) === 0, "out and back");
    check(R.turnAt(null, 5) === 0 && R.turnAt(g, 0) === 0 && R.turnAt(g, 1e9) === 0, "and nothing before or after");
  }

  // Ask PiLight, the prompt line (ask.ts)
  {
    const A = await import("../src/lib/ask");
    const St = await import("../src/lib/store");
    const none = { aiService: "", aiUrl: "", aiModel: "" };
    check(!A.aiReady(none) && !A.aiReady({ ...none, aiService: "claude" }) && !A.aiReady({ aiService: "gone", aiUrl: "https://x.example", aiModel: "m" }), "the line isn't there without a service and a model");
    check(A.aiReady({ ...none, aiService: "claude", aiModel: "m" }) && !A.aiReady({ aiService: "other", aiUrl: " ", aiModel: "m" }) && A.aiUrl({ aiService: "other", aiUrl: " https://x.example/v1 " }) === "https://x.example/v1", "and is once there are both");
    check(A.pickModel(["a", "b"], "b", "a") === "b" && A.pickModel(["a", "b"], "x", "a") === "a" && A.pickModel(["a"], "", "z") === "a" && A.pickModel(["a", "b"], "", "z") === "", "the model to start with");
    const start = St.getState().doc;
    St.commit({ ...start, name: "one" } as any);
    St.commit({ ...start, name: "two" } as any);
    const end = St.getState().doc;
    const one = (d: any) => ({ ...A.pagesNow(St.getState()), docs: new Map(A.pagesNow(St.getState()).docs).set(St.getState().pageId, d) });
    const asked = { running: false, before: one(start), after: one(end), tab: St.getState().tabId } as any;
    check(A.canUndoAsk(asked, St.getState()) && !A.canUndoAsk({ ...asked, tab: "other" }, St.getState()) && !A.canUndoAsk({ ...asked, after: one(start) }, St.getState()), "Undo is there when the request changed something");
    St.joinUndo(start);
    St.undo();
    check(St.getState().doc === start, "what one button of a plugin did is one Undo");
    St.redo();
    check(St.getState().doc === end, "and one Redo");
    check(St.undoTo(start) && St.getState().doc === start && !A.canUndoAsk(asked, St.getState()), "one Undo takes all of it back");
    check(!St.undoTo({ ...start }) && St.getState().doc === start, "and nothing happens when that design is gone");
    St.redo(); St.redo();
    check(St.getState().doc === end, "Redo brings it back");
  }

  // the laser's own acceleration on each axis, for the time estimate (PiLight#234)
  {
    const { controllerChanges, parseDollars } = await import("../src/lib/grblSettings");
    const m = { bedW: 200, bedH: 150, maxRate: 7000, accel: 240, sMax: 1000, homeOnConnect: true } as any;
    const d = parseDollars(["$110=7000.000", "$111=7000.000", "$120=800.000", "$121=240.000"]);
    const { patch, changed } = controllerChanges(m, d);
    check(patch.accel === undefined && patch.axisAccel?.join() === "800,240" && changed.join() === "acceleration X 800, Y 240 mm/s²", `X and Y keep their own acceleration (${changed})`);
    check(!Object.keys(controllerChanges({ ...m, ...patch }, d).patch).length, "and nothing changes the next time");
    const same = parseDollars(["$120=240", "$121=240"]);
    check(!Object.keys(controllerChanges(m, same).patch).length, "one acceleration for both: nothing to add");
    // how fast it frames (PiLight#244)
    const { frameSpeedOf } = await import("../src/lib/frame");
    const at = (controller: string, maxRate: number, frameSpeed?: number) => frameSpeedOf({ controller, maxRate, frameSpeed } as any);
    check([at("grbl", 6000), at("grbl", 1200), at("ruida", 60000), at("topwisdom", 60000)].join() === "50,20,100,50", "frame speeds nobody set are as before");
    check([at("grbl", 6000, 15), at("grbl", 6000, 500), at("ruida", 60000, 30), at("topwisdom", 60000, 400)].join() === "15,100,30,50", "one set by hand counts, up to what the laser may do");
    // a work area typed in Device Settings stays (PiLight#238)
    const big = parseDollars(["$130=240.000", "$131=240.000"]);
    check(controllerChanges(m, big).patch.bedW === 240, "the laser's own work area is taken");
    const mine = controllerChanges({ ...m, bedW: 225, bedH: 225, bedChosen: true }, big);
    check(!("bedW" in mine.patch) && !("bedH" in mine.patch) && !mine.changed.length && /240.*225/.test(mine.kept ?? ""), `one typed by hand stays (${mine.kept})`);
    const back = controllerChanges({ ...m, ...patch }, same);
    check(back.patch.axisAccel?.join() === "240,240" && !back.changed.length, "made the same later: kept without a word");
  }

  // draggable modal dialogs: clamping and safe Escape handling
  {
    const { clampModalOffset, enableDraggableModals } = await import("../src/lib/draggableModals");
    const base = { left: 400, top: 200, width: 400, height: 300 };
    const vp = { w: 1200, h: 800 };
    const mid = clampModalOffset(base, { x: 100.4, y: -50.6 }, vp);
    check(mid.x === 100 && mid.y === -51, "in-bounds modal offset rounds cleanly");
    const farTop = clampModalOffset(base, { x: 0, y: -500 }, vp);
    check(base.top + farTop.y === 8, "modal cannot be dragged above the top margin");
    const farBottom = clampModalOffset(base, { x: 0, y: 1000 }, vp);
    check(base.top + farBottom.y === vp.h - 44, "modal title bar stays reachable above bottom edge");
    const farLeft = clampModalOffset(base, { x: -1000, y: 0 }, vp);
    check(base.left + farLeft.x + base.width === 80, "at least 80 px stays visible on the left edge");
    const farRight = clampModalOffset(base, { x: 2000, y: 0 }, vp);
    check(base.left + farRight.x === vp.w - 80, "at least 80 px stays visible on the right edge");

    // Escape closes only the topmost dialog captured on keydown, never a second one underneath,
    // and skips dialogs marked data-no-esc (Save forms).
    class FakeEl {
      isConnected = true;
      attrs = new Set<string>();
      z = "50";
      modal: FakeEl | null = null;
      btn: FakeBtn | null = null;
      hasAttribute(k: string) { return this.attrs.has(k); }
      querySelector(sel: string) {
        if (sel === ".modal") return this.modal;
        if (sel === "[data-no-esc]") return this.attrs.has("data-no-esc") ? this : null;
        if (sel.includes(".icon-btn")) return this.btn;
        return null;
      }
    }
    class FakeBtn extends FakeEl {
      disabled = false;
      clicks = 0;
      click() { this.clicks++; }
    }
    const backs: FakeEl[] = [];
    const cap: ((e: any) => void)[] = [];
    const bub: ((e: any) => void)[] = [];
    const fakeWin: any = {
      Element: FakeEl,
      HTMLElement: FakeEl,
      HTMLButtonElement: FakeBtn,
      innerWidth: 1200,
      innerHeight: 800,
      getComputedStyle: (el: FakeEl) => ({ zIndex: el.z }),
      document: {
        querySelectorAll: () => backs.filter((b) => b.isConnected),
        addEventListener: () => {},
        removeEventListener: () => {},
      },
      addEventListener: (ev: string, fn: any, capture?: boolean) => { if (ev === "keydown") (capture ? cap : bub).push(fn); },
      removeEventListener: () => {},
    };
    const off = enableDraggableModals(fakeWin);
    const makeDlg = (noEsc = false) => {
      const back = new FakeEl();
      const modal = new FakeEl();
      const btn = new FakeBtn();
      if (noEsc) modal.attrs.add("data-no-esc");
      modal.btn = btn;
      back.modal = modal;
      return { back, modal, btn };
    };
    const fireEsc = (between?: () => void) => {
      const ev = { key: "Escape", defaultPrevented: false, isComposing: false, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, preventDefault() { this.defaultPrevented = true; } };
      cap.forEach((fn) => fn(ev));
      between?.();
      bub.forEach((fn) => fn(ev));
    };
    const bottom = makeDlg();
    const top = makeDlg();
    backs.push(bottom.back, top.back);
    // Top dialog closes itself in React before bubble reaches window -> bottom must NOT close
    fireEsc(() => { top.back.isConnected = false; });
    check(bottom.btn.clicks === 0 && top.btn.clicks === 0, "one Escape never closes a second dialog underneath");
    // Dialog with data-no-esc (Save form) is skipped by global Escape
    const saveDlg = makeDlg(true);
    backs.push(saveDlg.back);
    fireEsc();
    check(saveDlg.btn.clicks === 0 && bottom.btn.clicks === 0, "Escape skips dialogs marked data-no-esc");
    saveDlg.back.isConnected = false;
    // Plain dismissible topmost dialog closes on Escape
    fireEsc();
    check(bottom.btn.clicks === 1, "Escape closes a dismissible topmost dialog");
    off();
  }

  // custom-size material nesting draws the material sheet rectangle(s) on a Tool layer
  {
    const pieceSet = { style: "keep" as const, margin: 2, pageMargin: 2, group: false, into: "piece" as const, pieceW: 120, pieceH: 80, pages: false };
    fits = Infinity;
    reset([sq("a", 0), sq("b", 20)], ["a", "b"]);
    await C.nestSelection(pieceSet);
    const matLayer = getState().doc.layers.find((l) => l.mode === "tool" && l.name === "Material");
    const matItems = getState().doc.items.filter((it) => it.layerId === matLayer?.id);
    check(!!matLayer && matItems.length === 1, "custom-size nesting creates a Material tool layer with one sheet rectangle");
    const mb = itemBox(matItems[0]);
    const ab = boxOf("a"), bb = boxOf("b");
    check(
      Math.abs((mb.maxX - mb.minX) - 120) < 1e-6 &&
      Math.abs((mb.maxY - mb.minY) - 80) < 1e-6 &&
      ab.minX >= mb.minX && ab.maxX <= mb.maxX && bb.minX >= mb.minX && bb.maxX <= mb.maxX,
      "material rectangle matches custom size and contains nested parts",
    );
    S.undo();
    check(!getState().doc.layers.some((l) => l.mode === "tool" && l.name === "Material"), "undo removes custom material rectangle and layer");

    // nesting again: the outline isn't a part, and there is still one of it, in the same place
    S.redo();
    await C.nestSelection({ ...pieceSet, pieceW: 140 });
    const again = getState().doc.items.filter((it) => it.name === "Material");
    check(again.length === 1 && getState().doc.items.length === 3, "nesting again replaces the material outline and doesn't nest it");
    check(Math.abs(itemBox(again[0]).maxX - itemBox(again[0]).minX - 140) < 1e-6 && getState().doc.layers.filter((l) => l.name === "Material").length === 1, "the new outline has the new size, on the same layer");
    // other parts nested by themselves leave the first piece as it is
    S.setState({ doc: { ...getState().doc, items: [...getState().doc.items, sq("c", 700)] }, selection: ["c"] });
    await C.nestSelection(pieceSet);
    check(getState().doc.items.filter((it) => it.name === "Material").length === 2, "a piece with other parts on it stays");

    // multipage custom-size nesting draws a material rectangle on every page
    fits = 2;
    const beforePages = getState().pages.length;
    const home = getState().pageId;
    reset(["a", "b", "c", "d"].map((id, i) => sq(id, i * 10)), ["a", "b", "c", "d"]);
    await C.nestSelection({ ...pieceSet, pages: true });
    const at = S.allPages().findIndex((p) => p.id === home);
    const mp = S.allPages().slice(at, at + 2);
    check(getState().pages.length === beforePages + 1, "multipage custom-size nesting adds needed pages");
    const rectsPerPage = mp.map((p) => {
      const ml = p.doc.layers.find((l) => l.mode === "tool" && l.name === "Material");
      return p.doc.items.filter((it) => it.layerId === ml?.id);
    });
    check(
      rectsPerPage.every((rs) => rs.length === 1 && Math.abs((itemBox(rs[0]).maxX - itemBox(rs[0]).minX) - 120) < 1e-6 && Math.abs((itemBox(rs[0]).maxY - itemBox(rs[0]).minY) - 80) < 1e-6),
      "multipage custom-size nesting draws one custom-size rectangle on each page",
    );
    S.undo();
    fits = Infinity;
  }

  // arrow-key nudge distances in Preferences
  {
    const { DEFAULT_PREFS, nudgeDistance, sanitizePrefs } = await import("../src/lib/prefs");
    const mod = (over: Partial<{ shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = {}) => ({
      shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...over,
    });
    check(
      nudgeDistance(DEFAULT_PREFS, mod()) === 1 &&
      nudgeDistance(DEFAULT_PREFS, mod({ ctrlKey: true })) === 0.1 &&
      nudgeDistance(DEFAULT_PREFS, mod({ metaKey: true })) === 0.1 &&
      nudgeDistance(DEFAULT_PREFS, mod({ altKey: true })) === 0.1 &&
      nudgeDistance(DEFAULT_PREFS, mod({ shiftKey: true })) === 10,
      "nudgeDistance: defaults for plain, Ctrl/Cmd/Alt, and Shift",
    );
    const custom = { nudgeStep: 2.5, nudgeCtrlStep: 0.25, nudgeShiftStep: 25 };
    check(
      nudgeDistance(custom, mod()) === 2.5 &&
      nudgeDistance(custom, mod({ ctrlKey: true })) === 0.25 &&
      nudgeDistance(custom, mod({ shiftKey: true })) === 25,
      "nudgeDistance: uses configured preference values",
    );
    check(nudgeDistance(DEFAULT_PREFS, mod(), "in") === 2.54 && nudgeDistance(DEFAULT_PREFS, mod({ shiftKey: true }), "in") === 25.4 && nudgeDistance(custom, mod(), "in") === 2.5, "nudgeDistance: 0.1 in when working in inches, unless set");
    const bad = sanitizePrefs({ nudgeStep: 0, nudgeCtrlStep: -5, nudgeShiftStep: 9999 });
    check(
      bad.nudgeStep === DEFAULT_PREFS.nudgeStep &&
      bad.nudgeCtrlStep === DEFAULT_PREFS.nudgeCtrlStep &&
      bad.nudgeShiftStep === 500,
      "sanitizePrefs: falls back on non-positive nudge steps and clamps large values",
    );
  }

  // arithmetic expressions and relative shorthand in numeric inputs
  {
    const { evalNumericExpr } = await import("../src/lib/numericExpr");
    check(evalNumericExpr("30", 10) === 30, "numericExpr: plain number");
    check(evalNumericExpr("+30", 30, { allowNegative: false }) === 60, "numericExpr: +30 relative to 30 = 60");
    check(evalNumericExpr("+ 30", -10, { allowNegative: true }) === 20, "numericExpr: +30 relative on signed field");
    check(evalNumericExpr("-10", 30, { allowNegative: false }) === 20, "numericExpr: -10 relative on non-negative field");
    check(evalNumericExpr("-10", 30, { allowNegative: true }) === -10, "numericExpr: -10 stays literal on signed field");
    check(evalNumericExpr("+-10", 30, { allowNegative: true }) === 20, "numericExpr: +-10 subtracts relative on signed field");
    check(evalNumericExpr("*2", 30) === 60 && evalNumericExpr("/4", 100) === 25, "numericExpr: * and / relative shorthand");
    check(evalNumericExpr("30+30", 30) === 60 && evalNumericExpr("10+20*3", 0) === 70 && evalNumericExpr("(10+20)*3", 0) === 90, "numericExpr: operator precedence and parentheses");
    check(evalNumericExpr("30×2", 0) === 60 && evalNumericExpr("30÷2", 0) === 15 && evalNumericExpr("30−5", 0) === 25, "numericExpr: unicode operators");
    check(evalNumericExpr("10 mm", 0) === 10 && evalNumericExpr("50%", 0) === 50 && evalNumericExpr("600 mm/s", 0) === 600 && evalNumericExpr("1,5", 0) === 1.5 && evalNumericExpr("+1,5 mm", 1) === 2.5, "numericExpr: units and a decimal comma");
    check(evalNumericExpr("10/0", 30) === null && evalNumericExpr("30+", 30) === null && evalNumericExpr("abc", 30) === null && evalNumericExpr("10 20", 30) === null, "numericExpr: rejects invalid expressions and div-by-zero");
  }

  // Undo / Redo includes selection & deselection changes without marking the document dirty
  {
    const St = await import("../src/lib/store");
    const box = (id: string) => ({ kind: "vector", id, layerId: "L1", name: id, paths: [{ closed: true, pts: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] }] }) as any;
    St.resetHistory();
    St.setState({ doc: { ...St.getState().doc, layers, items: [box("s1"), box("s2"), box("s3")] }, selection: [], dirty: false });
    St.selectItems(["s1"]);
    St.selectItems(["s1", "s2"]);
    St.selectItems(["s1", "s2", "s3"]);
    St.selectItems([]); // accidental deselect
    check(!St.getState().dirty, "selection changes alone do not mark project dirty");
    St.undo();
    check(St.getState().selection.join() === "s1,s2,s3", "Undo restores accidentally deselected items");
    St.undo();
    check(St.getState().selection.join() === "s1,s2", "Undo steps back through incremental selections");
    St.redo();
    check(St.getState().selection.join() === "s1,s2,s3", "Redo reapplies selection");
    St.selectItems(["s3", "s2", "s1"]); // same set in different order → no duplicate undo step
    St.undo();
    check(St.getState().selection.join() === "s1,s2", "same selection in another order does not add a duplicate step");
    // Combined with a document edit: Undo restores both doc and selection
    const beforeDoc = St.getState().doc;
    St.commit({ ...beforeDoc, items: beforeDoc.items.filter((i) => i.id !== "s2") }, { selection: [] });
    check(St.getState().doc.items.length === 2 && St.getState().selection.length === 0, "edit commits new doc and selection");
    St.undo();
    check(St.getState().doc === beforeDoc && St.getState().selection.join() === "s1,s2", "Undo restores both previous doc and previous selection");
    St.redo();
    check(St.getState().doc.items.length === 2 && St.getState().selection.length === 0, "Redo restores both edited doc and post-edit selection");
  }

  // selection steps never cost an edit: not its Redo, not its place in the history, and an assistant's undo skips them
  {
    const St = await import("../src/lib/store");
    const box = (id: string) => ({ kind: "vector", id, layerId: "L1", name: id, paths: [{ closed: true, pts: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] }] }) as any;
    St.resetHistory();
    St.setState({ doc: { ...St.getState().doc, layers, items: [box("s1"), box("s2")] }, selection: [], dirty: false });
    const d0 = St.getState().doc;
    St.commit({ ...d0, items: [box("s1")] });
    const d1 = St.getState().doc;
    St.undo();
    St.selectItems(["s2"]);
    St.redo();
    check(St.getState().doc === d1, "a click after Undo leaves Redo there");
    St.selectItems(["s1"]);
    St.selectItems([]);
    St.stepEdit("undo");
    check(St.getState().doc === d0, "an assistant's undo takes back the last edit, past selection changes");
    St.stepEdit("redo");
    check(St.getState().doc === d1, "and its redo brings it back");
    for (let i = 0; i < 300; i++) St.selectItems(i % 2 ? [] : ["s1"]);
    St.stepEdit("undo");
    check(St.getState().doc === d0, "300 clicks don't push an edit out of the history");
    const end = St.holdHistory();
    St.commit({ ...d0, items: [] });
    St.undo();
    check(St.getState().doc === d0, "Undo right after a wheel step takes that step back");
    end();
    St.redo();
    check(St.getState().doc.items.length === 0, "and Redo works after it");
    St.resetHistory();
  }

  // resizable modal dialogs: edge/corner detection and anchored resize clamping
  {
    const { detectResizeEdges, computeResizedRect, edgeCursor } = await import("../src/lib/resizableModals");
    const r = { left: 100, top: 100, right: 500, bottom: 400 };
    check(detectResizeEdges(r, 300, 250) === null, "modal resize: center is not a resize edge");
    check(detectResizeEdges(r, 500, 250) === "e" && detectResizeEdges(r, 100, 250) === "w", "modal resize: detects east and west edges");
    check(detectResizeEdges(r, 300, 100) === "n" && detectResizeEdges(r, 300, 400) === "s", "modal resize: detects north and south edges");
    check(detectResizeEdges(r, 496, 396) === "se" && detectResizeEdges(r, 102, 102) === "nw", "modal resize: detects corners");
    check(edgeCursor("se") === "nwse-resize" && edgeCursor("ne") === "nesw-resize" && edgeCursor("e") === "ew-resize" && edgeCursor("n") === "ns-resize", "modal resize: maps edges to cursors");
    const se = computeResizedRect({ w: 400, h: 300, shiftX: 0, shiftY: 0 }, "se", 100, 80, { w: 1200, h: 800 });
    check(se.w === 500 && se.h === 380 && se.shiftX === 50 && se.shiftY === 40, "modal resize: SE grows right/down keeping top-left pinned");
    const nw = computeResizedRect({ w: 400, h: 300, shiftX: 0, shiftY: 0 }, "nw", -60, -40, { w: 1200, h: 800 });
    check(nw.w === 460 && nw.h === 340 && nw.shiftX === -30 && nw.shiftY === -20, "modal resize: NW grows left/up keeping bottom-right pinned");
    const minClamped = computeResizedRect({ w: 400, h: 300, shiftX: 0, shiftY: 0 }, "se", -500, -500, { w: 1200, h: 800 });
    check(minClamped.w === 260 && minClamped.h === 180, "modal resize: enforces minimum dialog size");
    const maxClamped = computeResizedRect({ w: 400, h: 300, shiftX: 0, shiftY: 0 }, "se", 2000, 2000, { w: 1000, h: 700 });
    check(maxClamped.w === 984 && maxClamped.h === 684, "modal resize: clamps to viewport bounds");
  }

  // a picture's crop follows its shape until it's kept (PiLight#229)
  {
    const G = await import("../src/lib/geom"), K = await import("../src/lib/mask");
    const pic: any = { kind: "image", id: "pic", layerId: "L1", name: "p", imageId: "i", x: 0, y: 0, w: 100, h: 80, brightness: 0, contrast: 0, gamma: 1, invert: false };
    const im = (id = "pic") => getState().doc.items.find((i) => i.id === id) as any;
    const at = (id = "pic") => im(id).mask?.[0].pts[0].x;
    const move = (set: string[], dx: number) => S.commit({ ...getState().doc, items: getState().doc.items.map((i) => (set.includes(i.id) ? G.translate(i, dx, 0) : i)) });
    // as PiLight 1.4 masked it
    const start = () => { reset([{ ...pic, mask: K.closedOf(sq("a", 10).paths), maskBy: ["a"] }, sq("a", 10)], ["a"]); };
    start();
    check(im().maskBy?.join() === "a" && at() === 10 && getState().selection.join() === "a", "a design from 1.4");
    move(["a"], 7);
    check(at() === 17, "the crop follows the shape");
    S.undo();
    check(at() === 10, "and comes back with Undo");
    move(["pic"], 5);
    check(at() === 10 && im().x === 5, "moving the picture leaves the crop at the shape");
    move(["pic", "a"], 5);
    check(at() === 15 && im().x === 10, "both together");
    const still = getState().doc;
    S.preview({ ...still, items: still.items.map((i) => (i.id === "a" ? G.translate(i, 3, 0) : i)) });
    check(at() === 18, "live while dragging");
    S.preview(still);
    check(K.cropMoves(still.items, ["a"]) && K.cropMoves(still.items, ["pic"]) && !K.cropMoves(still.items, ["pic", "a"]), "only one of them moving is a live drag");
    // copies: with the shape it's a crop of its own; without, it goes with the picture
    S.commit({ ...still, items: [...still.items, { ...G.translate(im(), 200, 0), id: "pic2" } as any, { ...G.translate(still.items.find((i) => i.id === "a")!, 200, 0), id: "a2" } as any] });
    check(im("pic2").maskBy?.join() === "a2" && im().maskBy.join() === "a", "a copy of both follows the copied shape");
    S.commit({ ...getState().doc, items: [...getState().doc.items, { ...G.translate(im(), 0, 0), id: "pic3" } as any] });
    check(!im("pic3").maskBy && at("pic3") === 15, "a copy of the picture alone keeps its crop");
    start();
    S.setState({ selection: ["a"] });
    C.keepCrop();
    check(ids().join() === "pic" && !im().maskBy && im().cutBy.shapes[0].id === "a" && at() === 10 && getState().selection.join() === "pic", "Apply Mask takes the shape along");
    move(["pic"], 5);
    check(at() === 15, "a kept crop goes with the picture");
    start();
    S.commit({ ...getState().doc, items: getState().doc.items.filter((i) => i.id !== "a") });
    check(!im().maskBy && at() === 10, "deleting the shape keeps the crop");
    start();
    C.removeMask(["pic"]);
    check(!im().mask && !im().maskBy && ids().length === 2, "Remove Mask");
    // Make Mask, Apply Mask, Edit Mask
    const cache = (await import("../src/lib/actions/importing")).imageCache, el: any = { complete: true, naturalWidth: 200, naturalHeight: 160 };
    cache.set("i", { el, dataUrl: "data:image/png;base64,AA" } as any);
    const box2 = (id: string, x: number, y: number, w: number, h: number): any => ({ ...sq(id, 0), paths: [{ closed: true, pts: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] }] });
    const mk = (id: string, x: number, w = 20, shade = 0): any => ({ ...box2(id, x, 10, w, 20), maskShade: shade });
    const on = (items: any[], shift?: any) => [...K.masksOn(items, shift)].map(([p, ms]) => `${p}:${ms.map((m) => m.id).join("+")}`).join();
    const pic9 = { ...pic, id: "pic9", x: 90 };
    check(on([pic, mk("a", 10)]) === "pic:a" && on([mk("a", 10), pic]) === "pic:a" && on([pic, box2("a", 10, 10, 20, 20)]) === "" && on([pic, mk("a", 300)]) === "", "a mask goes with the picture it lies on, a shape doesn't");
    check(on([pic, pic9, mk("a", 85)]) === "pic9:a" && on([pic, pic9, mk("a", 75)]) === "pic:a" && on([pic, { ...pic, id: "pic9" }, mk("a", 10)]) === "pic9:a", "the picture it covers most of, the top one of two");
    check(on([pic, mk("a", 300)], (id: string) => (id === "a" ? [-280, 0] : [0, 0])) === "pic:a" && on([{ ...pic, mask: K.closedOf(sq("a", 10).paths) }, mk("a", 10)]) === "", "while it's dragged; not on one that's cut already");
    check([K.shadeOf(mk("a", 0, 1, -3)), K.shadeOf(mk("a", 0, 1, 7)), K.shadeOf(mk("a", 0, 1, NaN)), K.shadeOf(mk("a", 0, 1, 0.4))].join() === "0,1,0,0.4", "shades stay between white and black");
    reset([pic, sq("a", 10), { ...sq("line", 20), paths: [{ ...sq("line", 20).paths[0], closed: false }] }], ["a", "line"]);
    C.makeMask();
    const a0 = () => getState().doc.items.find((i) => i.id === "a") as any;
    check(a0().maskShade === 0 && (getState().doc.items[2] as any).maskShade === undefined && getState().selection.join() === "a", "Make Mask takes closed shapes");
    {
      const R = await import("../src/lib/runOnly"), run = R.runDoc(getState().doc, getState() as any);
      check(run.items.map((i) => i.id).join() === "pic,line", "a mask is never engraved");
      const w = (o: any = {}) => K.maskWaits({ ...getState(), ...o });
      check(w() && !w({ selectedOnly: true }) && w({ selectedOnly: true, selection: ["pic"] }) && !w({ doc: { ...getState().doc, items: [pic, sq("a", 10)] } }), "said before a job when it isn't applied");
    }
    C.removeMask(["a"]);
    check(!("maskShade" in a0()), "Remove Mask makes it a shape again");
    S.undo();
    // the shape is an engraver's box inside the picture; no page here to cut it with, so a stand-in canvas
    const drew: any[] = [], had = (globalThis as any).document;
    const g2: any = new Proxy({}, { get: (o, k) => (k in o ? o[k as any] : (...v: any[]) => { drew.push([k, o.globalAlpha, o.fillStyle, ...v]); }), set: (o, k, v) => ((o[k as any] = v), true) });
    (globalThis as any).document = { ...had, createElement: () => ({ getContext: () => g2, toDataURL: () => "data:nothing" }) };
    reset([pic, { ...a0(), maskShade: 0.4 }], ["pic"]);
    check(C.canApplyMask(), "applied from the picture or the mask");
    await C.applyMask();
    (globalThis as any).document = had;
    check(drew.some((d) => d[0] === "fill" && d[1] === 0.4 && d[2] === "#fff"), "a gray mask fades the picture");
    check(!im().maskBy && at() === 10 && getState().selection.join() === "pic" && ids().join() === "pic" && im().cutBy.shapes[0].maskShade === 0.4, "Apply Mask cuts the picture; the mask leaves");
    check(C.canEditMask(im()), "and can be edited");
    C.editMask("pic");
    check(ids().join() === "pic,a" && a0().maskShade === 0.4 && getState().selection.join() === "a" && !im().mask, "Edit Mask brings it back as it was, selected");
    S.undo();
    {
      const masked = getState().doc, a = () => getState().doc.items.find((i) => i.id === "a") as any, x = (i: any) => i.paths[0].pts[0].x, was = sq("a", 10);
      C.removeMask(["pic"]);
      check(ids().join() === "pic,a" && !im().mask && !im().cutBy && !("maskShade" in a()) && JSON.stringify(a().paths) === JSON.stringify(was.paths), "Remove Mask puts the shape back");
      S.commit(masked); move(["pic"], 7); C.removeMask(["pic"]);
      check(x(a()) === x(was) + 7, "where the picture is now");
      S.commit({ ...masked, items: masked.items.map((i) => G.rotateAbout(G.scaleAbout(i, 0, 0, 2, 2), 0, 0, 90)) }); C.removeMask(["pic"]);
      const p = a().paths[0].pts[0], q = was.paths[0].pts[0];
      check(Math.hypot(p.x + 2 * q.y, p.y - 2 * q.x) < 1e-6, "turned and sized with it");
      S.commit({ ...masked, items: [...masked.items, { ...masked.items[0], id: "pic2" } as any] }); C.removeMask(["pic", "pic2"]);
      check(ids().length === 4 && new Set(ids()).size === 4, "a copy has a shape of its own");
      S.commit({ ...masked, items: masked.items.map((i: any) => ({ ...i, cutBy: { shapes: "x" } })) }); C.removeMask(["pic"]);
      check(ids().join() === "pic" && !im().mask, "a broken record brings nothing");
      S.commit(masked);
    }
    // applied, the picture is cut down to whole pixels round its crop, and what's left doesn't move
    const near = (a: any, b: any) => Math.hypot(a.x - b.x, a.y - b.y) < 1e-6;
    const box = (x0: number, y0: number, x1: number, y1: number) => [{ closed: true, pts: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] }];
    const part = K.neededPart({ ...pic, mask: box(10, 20, 35.5, 40) }, 200, 160)!;
    check([part.x, part.y, part.w, part.h].join() === "20,40,51,40" && part.place.x === 10 && part.place.y === 20 && Math.abs(part.place.w - 25.5) < 1e-9 && Math.abs(part.place.h - 20) < 1e-9, "Apply Mask: the part it needs");
    check(K.neededPart({ ...pic, mask: box(10, 20, 10.3, 20.3) }, 100, 80)!.w === 1, "at least a pixel");
    check(K.neededPart({ ...pic, mask: box(-5, -5, 105, 85) }, 200, 160) === null && K.neededPart({ ...pic, mask: box(200, 0, 210, 10) }, 200, 160) === null && K.neededPart(pic, 200, 160) === null, "all of it, none of it, no crop");
    // Remove Mask after Apply Mask: the whole picture is back where it would be now, also turned, mirrored, moved, sized and cropped twice
    {
      const near4 = (p: any, q: any) => G.imageCorners(p).every((c: any, i: number) => near(c, G.imageCorners(q)[i]));
      const cut = (it: any, m: any, id: string, W: number, H: number) => { const { mask: _m, made: _d, ...r } = it, p = K.neededPart({ ...it, mask: m }, W, H)!; return { it: { ...r, mask: m, imageId: id, ...p.place, whole: K.wholeOf(it, p, W, H) }, p }; };
      const plugin: any = { plugin: "p", command: "c", values: {}, from: "old" };
      for (const more of [{}, { rotation: 30, skew: 0.2 }, { flipX: true, rotation: -100 }, { flipY: true, flipX: true, skew: -0.1 }] as any[]) {
        const it: any = { ...pic, ...more, made: plugin }, W = 200, H = 160;
        const one = cut(it, box(20, 20, 60, 50), "cut1", W, H), two = cut(one.it, box(30, 25, 45, 40), "cut2", one.p.w, one.p.h);
        for (const c of [one.it, two.it]) {
          const back = K.unmasked(c, () => true), moved = K.unmasked(G.translate(c, 7, -3) as any, () => true);
          check(back.imageId === it.imageId && !back.mask && !back.whole && back.made === plugin && near4(back, it) && near4(moved, G.translate(it, 7, -3)), "Remove Mask brings the whole picture back " + JSON.stringify(more));
        }
        const big = { ...one.it, w: one.it.w * 2, h: one.it.h * 2 }, all = K.unmasked(big, () => true);
        check(Math.abs(all.w - it.w * 2) < 1e-9 && Math.abs(all.h - it.h * 2) < 1e-9, "at the size it has now");
      }
      const c = cut(pic, box(20, 20, 60, 50), "cut1", 200, 160).it, lost = K.unmasked(c, () => false);
      check(lost.imageId === "cut1" && !lost.mask && near4(lost, c), "the whole one's file is gone: only the crop goes");
    }
    check(K.neededPart({ ...pic, mask: box(-5, 10, 50, 85) }, 200, 160)!.w === 100, "a crop past the picture's edge");
    for (const how of [{ rotation: 30 }, { flipX: true }, { flipY: true, rotation: -75 }, { skew: 0.4, rotation: 20, flipX: true }]) {
      const turned = { ...pic, ...how, mask: box(40, 30, 60, 50) }, r = K.neededPart(turned, 200, 160)!;
      const cut = { ...turned, ...r.place }, all = G.imageCorners(turned), some = G.imageCorners(cut);
      const spot = (c: any[], u: number, v: number) => ({ x: c[0].x + u * (c[1].x - c[0].x) + v * (c[3].x - c[0].x), y: c[0].y + u * (c[1].y - c[0].y) + v * (c[3].y - c[0].y) });
      check(near(some[0], spot(all, r.x / 200, r.y / 160)) && near(some[2], spot(all, (r.x + r.w) / 200, (r.y + r.h) / 160)), `every pixel stays where it was: ${JSON.stringify(how)}`);
    }
  }

  // ---- holding tabs placed by hand (PiLight#166)
  {
    const H = await import("../src/lib/holdTabs"), G = await import("../src/lib/geom"), L = S.makeLayer(0, { name: "Cut", mode: "line" });
    const sq = (id: string, x: number, w: number, layerId = L.id) => ({ kind: "vector", id, name: id, layerId, paths: [{ closed: true, pts: [{ x, y: x }, { x: x + w, y: x }, { x: x + w, y: x + w }, { x, y: x + w }] }] }) as any;
    const doc = (l: any, ...items: any[]) => ({ ...getState().doc, layers: [{ ...L, ...l }], items });
    const near = (a: { x: number; y: number }, x: number, y: number) => Math.hypot(a.x - x, a.y - y) < 1e-6;
    let d = doc({ tabs: true, tabCount: 4, tabSize: 1, tabsSkipInner: true }, sq("o", 10, 40), sq("i", 20, 10));
    const auto = H.tabsOf(d, d.items[0]);
    check(!auto.own && auto.at.length === 4 && near(auto.at[0], 30, 10) && near(auto.at[2], 30, 50), "the automatic ones, as the engine spreads them");
    check(!H.tabsOf(d, d.items[1]).at.length, "none on a hole");
    d = H.withTabs(d, "o", [...auto.at.slice(1), { x: 12, y: 10 }]);
    check(H.tabsOf(d, d.items[0]).own && d.layers[0].tabCount === 4 && H.byHand(d, L.id) === 1, "changed by hand, they're its own");
    check(!H.byHand(H.automatic(d, L.id), L.id), "and back");
    const off = H.withTabs(doc({ tabs: false }, sq("o", 10, 40), sq("p", 90, 20)), "o", [{ x: 30, y: 10 }]);
    check(off.layers[0].tabs && off.layers[0].tabCount === 0 && !H.tabsOf(off, off.items[1]).at.length, "the first one switches the layer's on, for that shape only");
    const it = off.items[0] as any;
    check(near((G.translate(it, 5, 6) as any).tabs[0], 35, 16) && near((G.rotateAbout(it, 30, 30, 90) as any).tabs[0], 50, 30) && near((G.scaleAbout(it, 10, 10, 2, 1) as any).tabs[0], 50, 10), "they move, turn and scale with the shape");
    const o = H.onOutline(it, { x: 55, y: 22 })!;
    check(near(o.at, 50, 22) && Math.abs(o.s - 52) < 1e-9, "the nearest place on the outline");
    const c = H.stretch(it.paths[0].pts, 0, 4);
    check(near(c[0], 10, 12) && near(c[c.length - 1], 12, 10), "a tab at the first corner goes round it");
    const fill = { ...L, mode: "fill" as const, tabs: false, subs: [{ ...S.makeLayer(1, { mode: "line" }), id: "s1" } as any] };
    const sub = H.withTabs({ ...off, layers: [fill], items: [sq("o", 10, 40)] } as any, "o", [{ x: 30, y: 10 }]);
    check(!sub.layers[0].tabs && !!sub.layers[0].subs![0].tabs, "on a Fill layer they're its Line sub-layer's");
    // open lines also get automatic and manual holding tabs (even with tabsSkipInner on)
    const openGrid = { kind: "vector", id: "g", name: "g", layerId: L.id, paths: [{ closed: false, pts: [{ x: 10, y: 20 }, { x: 110, y: 20 }] }] } as any;
    const dOpen = doc({ tabs: true, tabCount: 4, tabSize: 1, tabsSkipInner: true }, sq("outer", 0, 120), openGrid);
    const openAuto = H.tabsOf(dOpen, openGrid);
    check(!openAuto.own && openAuto.at.length === 4 && near(openAuto.at[0], 22.5, 20) && near(openAuto.at[3], 97.5, 20), "open lines get evenly spaced automatic holding tabs");
    const openHit = H.onOutline(openGrid, { x: 50, y: 21 })!;
    check(!!openHit && !openHit.path.closed && near(openHit.at, 50, 20) && Math.abs(openHit.s - 40) < 1e-6, "onOutline finds open lines");
    const openStretch = H.stretch(openGrid.paths[0].pts, 40, 4, false);
    check(near(openStretch[0], 48, 20) && near(openStretch[openStretch.length - 1], 52, 20), "stretch clamps cleanly along open lines");
  }

  // ---- holding tabs visibility preference & shortcut
  {
    const P = await import("../src/lib/prefs");
    const K = await import("../src/lib/shortcuts");
    check(P.DEFAULT_PREFS.showHoldingTabs === true, "showHoldingTabs defaults to true");
    check(P.sanitizePrefs({ showHoldingTabs: false }).showHoldingTabs === false, "showHoldingTabs persists false");
    check(typeof K.EXTRA_COMMANDS["view.holdingTabs"] === "string", "view.holdingTabs shortcut command registered");
  }

  // ---- Show/Hide Fill Color, theme fill opacity, and open-path fill hiding
  {
    const D = await import("../src/lib/drawPath");
    const P = await import("../src/lib/prefs");
    const K = await import("../src/lib/shortcuts");
    check(P.DEFAULT_PREFS.showFillColor === true, "showFillColor defaults to true");
    check(P.sanitizePrefs({ showFillColor: false }).showFillColor === false, "showFillColor persists false");
    check(typeof K.EXTRA_COMMANDS["view.fillColor"] === "string", "view.fillColor shortcut registered");
    D.setFillOpacity(0.5);
    D.setFillHidden(false);
    check(Math.abs(D.effectiveFillOpacity() - 0.5) < 1e-6 && D.fillCss("#ff0000") === "#ff000080", "fillCss applies theme fillOpacity");
    D.setFillHidden(true);
    check(D.effectiveFillOpacity() === 0 && D.fillCss("#ff0000") === "transparent", "setFillHidden forces 0 effective opacity");
    D.setFillHidden(false);
    D.setFillOpacity(undefined);
    check(D.hasClosed([{ closed: true, pts: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }] }]) && !D.hasClosed([{ closed: false, pts: [{ x: 0, y: 0 }, { x: 1, y: 0 }] }]), "hasClosed distinguishes closed vs open shapes");
  }

  // Paste in Place (Ctrl+Shift+V): restores exact original coordinates after Cut or Copy + offset Paste
  {
    const St = await import("../src/lib/store");
    const { copySelection, cutSelection, pasteClipboard, pasteInPlace } = await import("../src/lib/actions/arrange");
    const orig = {
      kind: "vector" as const,
      id: "pip-1",
      layerId: "L1",
      name: "Box",
      paths: [{ closed: true, pts: [{ x: 42, y: 73 }, { x: 62, y: 73 }, { x: 62, y: 93 }, { x: 42, y: 93 }] }],
    };
    St.setState({ doc: { ...St.getState().doc, layers, items: [orig] }, selection: ["pip-1"] });
    cutSelection();
    check(St.getState().doc.items.length === 0, "pasteInPlace: cut removes original item");
    pasteInPlace();
    const afterCut = St.getState().doc.items[0] as any;
    check(
      St.getState().doc.items.length === 1 &&
      afterCut.id !== "pip-1" &&
      afterCut.paths[0].pts[0].x === 42 &&
      afterCut.paths[0].pts[0].y === 73,
      "pasteInPlace: restores cut object at exact original coordinates (42, 73)",
    );
    St.setState({ selection: [afterCut.id] });
    copySelection();
    pasteClipboard({ x: 200, y: 200 });
    pasteInPlace();
    const last = St.getState().doc.items[St.getState().doc.items.length - 1] as any;
    check(last.paths[0].pts[0].x === 42 && last.paths[0].pts[0].y === 73, "pasteInPlace: keeps exact original coordinates even after an offset Paste");
  }

  // ---- Cut Shapes, Remove Overlapping Lines, and Break into Segments
  {
    const { canCutShapes, cutOpenPaths, cutShapesInDoc } = await import("../src/lib/cutShapes");
    const { removeOverlappingInDoc } = await import("../src/lib/removeOverlaps");
    const { breakIntoSegments, explodePathToSegments } = await import("../src/lib/actions/shapes");
    const { commandList } = await import("../src/lib/shortcuts");
    const cutLayer = { ...layers[0], id: "LCUT", mode: "line" as const, cut: true };
    const lineLayer = { ...layers[0], id: "LLINE", mode: "line" as const, cut: false };
    const fillLayer = { ...layers[0], id: "LFILL", mode: "fill" as const };
    const testLayers = [cutLayer, lineLayer, fillLayer];
    const rectPts = (x0: number, y0: number, x1: number, y1: number) => [
      { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
    ];
    const mkVec = (id: string, layerId: string, pts: { x: number; y: number }[], closed = true) => ({
      kind: "vector" as const, id, layerId, name: id, paths: [{ pts, closed }],
    });

    // Cut Shapes on Cut/Line target -> open halves, cutter removed
    const targetCut = mkVec("t1", "LCUT", rectPts(0, 0, 100, 100), true);
    const cutter = mkVec("c1", "LLINE", rectPts(50, -10, 120, 110), true);
    const res1 = await cutShapesInDoc({ layers: testLayers, items: [targetCut, cutter] } as any, ["t1", "c1"]);
    check(canCutShapes({ layers: testLayers, items: [targetCut, cutter] } as any, ["t1", "c1"]), "cutShapes: enabled for closed Line/Cut cutter");
    check(!("error" in res1) && res1.pieces === 2 && !res1.doc.items.some((i: any) => i.id === "c1"), "cutShapes: splits Cut target into 2 open halves and removes cutter");
    const openCut = cutOpenPaths([{ pts: [{ x: 0, y: 50 }, { x: 100, y: 50 }], closed: false }], [{ pts: rectPts(30, 0, 70, 100), closed: true }]);
    check(openCut.crossed && openCut.inside.length === 1 && openCut.outside.length === 2, "cutShapes: splits open line crossing cutter");
    const targetFill = mkVec("f1", "LFILL", rectPts(0, 0, 100, 100), true);
    const mockBool = async (_items: any, op: "union" | "subtract" | "intersect" | "exclude") =>
      op === "intersect" ? [{ pts: rectPts(50, 0, 100, 100), closed: true }] : op === "subtract" ? [{ pts: rectPts(0, 0, 50, 100), closed: true }] : [];
    const resFill = await cutShapesInDoc({ layers: testLayers, items: [targetFill, cutter] } as any, ["f1", "c1"], mockBool);
    check(!("error" in resFill) && resFill.pieces === 2 && resFill.doc.items.every((it: any) => it.paths.every((p: any) => p.closed)), "cutShapes: keeps Fill targets closed");

    // Remove Overlapping Lines (partial & full overlaps + Fill protection)
    const rAdj = removeOverlappingInDoc({ layers: testLayers, items: [mkVec("a", "LCUT", rectPts(0, 0, 50, 50)), mkVec("b", "LCUT", rectPts(50, 0, 100, 50))] } as any, ["a", "b"], 0.05);
    check(!("error" in rAdj) && Math.abs(rAdj.report.overlapMm - 50) < 0.05 && rAdj.report.segmentsRemoved >= 1, "removeOverlaps: removes shared wall between adjacent boxes");
    const rPart = removeOverlappingInDoc({ layers: testLayers, items: [mkVec("a", "LCUT", rectPts(0, 0, 50, 100)), mkVec("b", "LCUT", rectPts(50, 25, 100, 75))] } as any, ["a", "b"], 0.05);
    check(!("error" in rPart) && Math.abs(rPart.report.overlapMm - 50) < 0.05, "removeOverlaps: trims partial collinear overlap");
    check("error" in removeOverlappingInDoc({ layers: testLayers, items: [mkVec("f1", "LFILL", rectPts(0, 0, 50, 50)), mkVec("f2", "LFILL", rectPts(50, 0, 100, 50))] } as any, ["f1", "f2"], 0.05), "removeOverlaps: protects Fill layers");

    // a rounded end of many short lines stays whole, whatever the tolerance
    const round = (n: number) => mkVec("r", "LCUT", [{ x: 50, y: 0 }, ...Array.from({ length: n + 1 }, (_, i) => { const a = -Math.PI / 2 + (Math.PI * i) / n; return { x: 100 + 25 * Math.cos(a), y: 25 + 25 * Math.sin(a) }; }), { x: 50, y: 50 }]);
    for (const [n, tol] of [[200, 0.05], [200, 1], [200, 2], [4000, 0.05]]) {
      const r = removeOverlappingInDoc({ layers: testLayers, items: [mkVec("a", "LCUT", rectPts(0, 0, 50, 50)), round(n)] } as any, ["a", "r"], tol) as any;
      const ps = r.doc.items.find((i: any) => i.id === "r").paths;
      const length = ps.flatMap((p: any) => p.pts.slice(1).map((q: any, i: number) => Math.hypot(q.x - p.pts[i].x, q.y - p.pts[i].y))).reduce((a: number, b: number) => a + b, 0);
      check(ps.length === 1 && Math.abs(length - 100 - Math.PI * 25) < 0.1, `removeOverlaps: keeps a rounded end of ${n} lines at ${tol} mm`);
    }

    // Break into Segments (rectangle -> 4 open segments; curves preserve handles)
    setState({ doc: { ...getState().doc, layers, items: [mkVec("brk", "L1", rectPts(0, 0, 20, 10), true)] }, selection: ["brk"] });
    breakIntoSegments();
    check(getState().doc.items.length === 4 && getState().doc.items.every((it: any) => it.paths.length === 1 && !it.paths[0].closed && it.paths[0].pts.length === 2), "breakIntoSegments: explodes closed rectangle into 4 segments");
    const curved = explodePathToSegments({
      closed: false,
      pts: [{ x: 0, y: 0 }, { x: 10, y: 5 }, { x: 20, y: 0 }],
      nodes: [{ x: 0, y: 0, out: { x: 4, y: 6 } }, { x: 10, y: 5, in: { x: 6, y: 6 }, out: { x: 14, y: 4 } }, { x: 20, y: 0, in: { x: 16, y: -2 } }],
    });
    check(curved.length === 2 && curved[0].nodes?.length === 2 && !!curved[0].nodes[0].out && !!curved[0].nodes[1].in, "breakIntoSegments: preserves Bézier handles");
    const cmds = commandList([]);
    check(cmds.some((c) => c.id === "tools.cutShapes") && cmds.some((c) => c.id === "tools.removeOverlaps") && cmds.some((c) => c.id === "arrange.breakSegments"), "Cut Shapes, Remove Overlaps & Break into Segments listed in Customize Shortcuts");
    check(cmds.some((c) => c.id === "view.headMarker"), "Show/Hide Laser Head Position listed in Customize Shortcuts");

    // Per-color layer defaults (Make Default / Clear)
    const { extractLayerDefault, saveColorDefault, getColorDefault, clearColorDefault } = await import("../src/lib/layerColorDefaults");
    const sampleLayer = S.makeLayer(0, { id: "LDEF", name: "Acrylic Cut", color: "#E53935", mode: "line", speed: 18, powerMax: 65, hidden: true, locked: true });
    const extracted = extractLayerDefault(sampleLayer);
    check(extracted.speed === 18 && extracted.powerMax === 65 && !("id" in extracted) && !("name" in extracted) && !("hidden" in extracted) && !("locked" in extracted), "extractLayerDefault keeps cut/engrave settings and excludes id/name/flags");
    saveColorDefault(sampleLayer);
    check(getColorDefault("#e53935")?.speed === 18 && getColorDefault("#E53935")?.powerMax === 65, "saveColorDefault normalizes hex color keys");
    clearColorDefault("#e53935");
    check(getColorDefault("#e53935") === undefined, "clearColorDefault removes saved default");

    // a new picture layer starts with what the laser can do
    const { pictureDither } = await import("../src/lib/layerMode"), was = getState().machine;
    const laser = (kind: string, controller = "grbl", fixedPower = false) => ({ kind, controller, fixedPower }) as any;
    check([laser("diode"), laser("mopa", "xtool"), laser("fiber", "bjjcz"), laser("uv", "bsl")].every((l) => pictureDither(l) === "grayscale"), "grayscale on lasers that change power as they go");
    check([null, laser("co2"), laser("co2", "xtool"), laser("diode", "ruida"), laser("uv", "bsl", true), laser("blade")].every((l) => pictureDither(l) === "jarvis"), "dots on the rest");
    for (const [kind, want] of [["diode", "grayscale"], ["co2", "jarvis"]]) for (const add of [() => S.layerFor("image"), S.ownImageLayer]) {
      setState({ machine: laser(kind), doc: { ...getState().doc, layers: [S.makeLayer(0, { id: "L0", mode: "line" })], items: [] }, activeLayerId: "L0" });
      const id = add();
      check(getState().doc.layers.find((l) => l.id === id)?.dither === want, `a new picture layer on a ${kind} laser: ${want}`);
    }
    setState({ machine: was });

    // Node Optimizer before-preview helper
    const { buildBeforePreview } = await import("../src/ui/NodeOptimizeCompare");
    const beforeDoc = { layers: [S.makeLayer(0, { id: "L1", mode: "line" })], items: [mkVec("v1", "L1", rectPts(10, 20, 60, 50), true)] } as any;
    const bp = buildBeforePreview(beforeDoc, ["v1"], false);
    check(!!bp && Math.abs(bp.width - 50) < 0.01 && Math.abs(bp.height - 30) < 0.01 && bp.nodeCount === 4 && bp.pathCount === 1 && bp.pathD.startsWith("M0 0"), "buildBeforePreview shifts selected vector paths to (0,0) and counts nodes");

    // showHeadMarker preference
    const { sanitizePrefs } = await import("../src/lib/prefs");
    check(sanitizePrefs({}).showHeadMarker === true && sanitizePrefs({ showHeadMarker: false }).showHeadMarker === false, "showHeadMarker preference defaults true and persists boolean");
  }

  // ---- Selection, duplicate in place & last-directory persistence
  {
    const { selectBySize } = await import("../src/lib/selectBySize");
    const D = await import("../src/lib/lastDir");
    const P = await import("../src/lib/prefs");
    const A = await import("../src/lib/actions/arrange");
    const G = await import("../src/lib/geom");
    const M = await import("../src/lib/actions/menu");

    const rect = (id: string, x: number, y: number, w: number, h: number) => ({
      kind: "vector", id, name: id, layerId: "L1",
      paths: [{ closed: true, pts: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] }],
    }) as any;
    const small = rect("sm", 0, 0, 10, 10), big = rect("bg", 30, 0, 60, 40);
    check(selectBySize([[small], [big]], { op: "ge", by: "both", w: 50, h: 30 }).ids.join() === "bg", "selectBySize filters >= both dimensions");
    check(selectBySize([[small], [big]], { op: "le", by: "either", w: 20, h: 20 }).ids.join() === "sm", "selectBySize filters <= either dimension");

    reset([small, big], ["sm"]);
    M.handleMenu("tools.invertSelection");
    check(getState().selection.join() === "bg", "tools.invertSelection swaps selected and unselected items");

    D.resetLastDir();
    D.rememberDir("/home/user/jobs/logo.svg");
    check(D.getLastDir() === "/home/user/jobs" && D.defaultSavePath("out.pilight") === "/home/user/jobs/out.pilight", "lastDir remembers last directory for open/save dialogs");
    D.resetLastDir();

    const prev = P.getPrefs();
    P.setPrefs({ ...prev, duplicateInPlace: true });
    reset([small], ["sm"]);
    A.duplicateSelection();
    const c0 = getState().doc.items.find((i) => i.id !== "sm")!;
    check(G.itemBox(c0).minX === 0 && G.itemBox(c0).minY === 0, "duplicateSelection duplicates in place when duplicateInPlace is enabled");
    P.setPrefs({ ...prev, duplicateInPlace: false });
    reset([small], ["sm"]);
    A.duplicateSelection();
    const c5 = getState().doc.items.find((i) => i.id !== "sm")!;
    check(G.itemBox(c5).minX === 5 && G.itemBox(c5).minY === 5, "duplicateSelection offsets by 5 mm when duplicateInPlace is disabled");
    P.setPrefs(prev);
  }

  // ---- Grid array options and cut order
  {
    const mkVec = (id: string, layerId: string, pts: { x: number; y: number }[], closed = true) => ({ kind: "vector", id, name: id, layerId, paths: [{ closed, pts }] }) as any;
    // Grid Array options: direction, mirror, shift-by-half, and auto-increment values
    const tri = mkVec("tri", "L1", [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }], true);
    const leftUp = A.gridCopies([tri], 2, 2, 5, 5, { dirX: -1, dirY: -1 });
    check(leftUp.length === 3 && unionBox([leftUp[0]])!.minX === -15 && unionBox([leftUp[1]])!.minY === -15, "gridCopies supports negative X/Y directions");
    const shifted = A.gridCopies([tri], 2, 2, 5, 5, { shiftHalf: "row" });
    check(Math.abs(unionBox([shifted[1]])!.minX - 7.5) < 1e-6, "gridCopies shiftHalf='row' offsets odd rows by half step");
    const mirrored = A.gridCopies([tri], 2, 1, 5, 0, { mirrorX: true });
    const mPts = (mirrored[0] as any).paths[0].pts;
    check(Math.abs(mPts[0].x - 25) < 1e-6 && Math.abs(mPts[1].x - 15) < 1e-6, "gridCopies mirrorX flips alternate columns horizontally");
    const V = await import("../src/lib/variableText"), vars = { ...V.defaultVars(), serial: 1, csv: { name: "", headers: ["Who"], rows: [["a"], ["b"], ["c"]] } };
    check(A.incrementArrayValue("A-001", 2, 1) === "A-003" && A.incrementArrayValue("Box 9 left", 1, 1) === "Box 10 left" && A.incrementArrayValue("none", 1, 1) === "none", "incrementArrayValue increments zero-padded plain numbered text");
    const tag = A.incrementArrayValue("Tag {n:3} {csv:Who} {date}", 3, 2);
    check(tag === "Tag {n+6:3} {csv+6:Who} {date}" && V.expand("{n+6:3}", vars) === "007" && V.expand("{n+6:3}", { ...vars, serial: 2 }) === "008", "an array's tokens count on, also in the next job");
    check(V.countOn("{n+6}", -6) === "{n}" && V.countOn("{n}", -2) === "{n-2}" && V.expand("{csv+1:Who}", vars) === "b" && V.expand("{n:4}", vars) === "0001", "and back; without an offset as before");

    // Cut Optimization defaults & summary
    const { normalizeOptimize, optimizeSummary } = await import("../src/lib/optimize");
    check(!normalizeOptimize({}).sharedOnce && normalizeOptimize({}).sharedWithin === 0.025 && normalizeOptimize({ sharedOnce: true, sharedWithin: 9 }).sharedWithin === 0.5
      && optimizeSummary({ sharedOnce: true }) === "By layer · shared lines once", "cut shared lines once: off, 0.025 mm, and named on the button");
    const optGroup = normalizeOptimize({ order: "group", innerFirst: false, reduceTravel: true });
    check(optGroup.order === "group" && !optGroup.innerFirst && optGroup.reduceTravel && optimizeSummary(optGroup) === "By group · inner shapes not first", "normalizeOptimize and optimizeSummary format settings cleanly");
  }

  // 3D slices and "Rotate scan every pass" start from a scan angle that turns something (the user, 2026-12-30)
  {
    const { chooseDither, turnPasses } = await import("../src/lib/layerMode");
    const is = (got: object, want: object, what: string) => check(JSON.stringify(got) === JSON.stringify(want), `${what} (${JSON.stringify(got)})`);
    is(chooseDither({ scanAngle: 0 }, "slices"), { dither: "slices", scanAngle: 15 }, "3D slices start at 15°");
    is(chooseDither({ scanAngle: 40 }, "slices"), { dither: "slices" }, "but keep an angle that was set");
    is(chooseDither({ scanAngle: 0 }, "jarvis"), { dither: "jarvis" }, "other image modes change no angle");
    is(turnPasses({ scanAngle: 0 }, true), { scanAngle: 15, angleStep: 15 }, "turning each pass from 0° turns by 15°");
    is(turnPasses({ scanAngle: 30 }, true), { scanAngle: 30, angleStep: 30 }, "from 30° by 30°");
    is(turnPasses({ scanAngle: 30 }, false), { angleStep: 0 }, "and off leaves the angle");
  }

  // Undo and the active layer (PiLight#289): a layer taken away again gives way to the one active before it
  {
    const S = await import("../src/lib/store"), { subKey } = await import("../src/lib/subLayers");
    const mk = (n: number, id: string) => S.makeLayer(n, { id });
    const shape = (id: string, layerId: string): any => ({ kind: "vector", id, layerId, name: id, paths: [{ closed: true, pts: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }] }] });
    S.setState({ doc: { items: [], layers: [mk(0, "one"), mk(1, "A")] } as any, activeLayerId: "A", selection: [], inGroup: null });
    S.resetHistory();
    const add = (layer: any) => S.commit({ ...getState().doc, layers: [...getState().doc.layers, layer] }, { activeLayerId: layer.id });
    const draw = (id: string) => S.commit({ ...getState().doc, items: [...getState().doc.items, shape(id, getState().activeLayerId)] });
    const active = () => getState().activeLayerId;
    add(mk(2, "B")); draw("s");
    S.undo(); check(active() === "B", "undoing a shape leaves the active layer");
    S.undo(); check(active() === "A", `undoing a new layer makes the one before it active again (${active()})`);
    S.redo(); check(active() === "B", "and redo the new one");
    S.undo(); draw("t");
    check((getState().doc.items.at(-1) as any).layerId === "A", "the next shape goes on it");
    S.setState({ activeLayerId: "one" });
    S.undo(); check(active() === "one", "a layer picked since stays, when undo changes no layers");
    S.addSubLayer("A"); const sub = active();
    S.undo(); check(active() === "one" && sub.startsWith("A"), "the same for a new sub-layer");
    S.redo(); check(active() === sub && sub === subKey("A", getState().doc.layers[1].subs![0].id), "and its redo");
  }

  console.log(failed ? `${failed} of ${checks} edit checks failed.` : `All ${checks} edit checks passed.`);
  process.exit(failed ? 1 : 0);
})();
