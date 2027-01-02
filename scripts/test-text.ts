// Checks the AI's add_text and edit_text tools, horizontal and vertical: what they store in the text's settings,
// and where each letter is drawn (vertical text: upright letters down columns, left to right, or right to left for
// Chinese, Japanese or Korean; alignment = top / middle / bottom). Tauri's calls and the drawing canvas are stood in
// for: the canvas records each fillText, and tracing a picture gives back its frame. Run with `npm run test-text`.
type Drawn = { ch: string; x: number; y: number; align: string };
let drawn: Drawn[] = [];
const PNG = "iVBORw0KGgo=";
const read: string[] = [];
const fontPx = (font: string) => Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 10);
let canvases: { font: string; width: number; height: number }[] = [];
function fakeCanvas() {
  const ctx: any = {
    font: "10px sans-serif",
    textAlign: "start",
    textBaseline: "alphabetic",
    fillStyle: "#000",
    fillRect() {},
    measureText(t: string) { return { width: Array.from(t).length * fontPx(ctx.font) * 0.6 }; },
    fillText(t: string, x: number, y: number) {
      if (ctx.fillStyle !== "#000") return;
      // a whole line is drawn at once when there's no letter spacing: split it as measureText would
      let at = x;
      for (const ch of Array.from(t)) { drawn.push({ ch, x: at, y, align: ctx.textAlign }); at += fontPx(ctx.font) * 0.6; }
    },
  };
  const c = { width: 0, height: 0, getContext: () => ctx, toDataURL: () => { canvases.push({ font: ctx.font, width: c.width, height: c.height }); return "data:image/png;base64,"; } };
  return c;
}
let fail = false;
const invoke = async (cmd: string, a: any) => {
  if (cmd === "trace_png" && fail) throw new Error("no room");
  if (cmd === "trace_png") return [{ closed: true, pts: [{ x: a.x, y: a.y }, { x: a.x + a.w, y: a.y }, { x: a.x + a.w, y: a.y + a.h }, { x: a.x, y: a.y + a.h }] }];
  if (cmd === "fit_curves") return a.paths;
  if (cmd === "read_file_b64") { read.push(a.path); return PNG; }
  if (cmd === "import_image") return { id: "img1", w: 400, h: 200 };
  return null;
};
Object.assign(globalThis, {
  // pictures never load here: they're kept as they came
  Image: class { onerror?: () => void; set src(_: string) { setTimeout(() => this.onerror?.()); } },
  document: { createElement: () => fakeCanvas() },
  window: Object.assign(globalThis, {
    addEventListener: () => {},
    __TAURI_INTERNALS__: { invoke, transformCallback: () => 1, metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } } },
  }),
});

let failed = 0;
let checks = 0;
function check(ok: unknown, what: string) {
  checks++;
  if (!ok) { failed++; console.error(`✗ ${what}`); }
}
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;

(async () => {
  const S = await import("../src/lib/store");
  const { runTool } = await import("../src/lib/mcp");
  const item = (id: string) => S.getState().doc.items.find((i) => i.id === id) as any;
  const add = async (a: Record<string, unknown>) => {
    drawn = [];
    const r = (await runTool("add_text", { x: 10, y: 10, size: 10, ...a })) as { id: string };
    return { id: r.id, drawn: drawn.slice() };
  };
  const at = (d: Drawn[], ch: string) => d.find((g) => g.ch === ch)!;

  // horizontal (the default): no orientation stored, letters along a line
  {
    const { id, drawn: d } = await add({ text: "AB" });
    check(item(id).text.orientation === undefined, "horizontal text stores no orientation");
    check(near(at(d, "A").y, at(d, "B").y) && at(d, "B").x > at(d, "A").x, "horizontal letters go left to right on one line");
  }

  // vertical: stored, letters upright one under the other, lines as columns left to right
  {
    const { id, drawn: d } = await add({ text: "AB\nCDE", orientation: "vertical" });
    check(item(id).text.orientation === "vertical", "add_text stores orientation vertical");
    check(d.length === 5 && d.every((g) => g.align === "center"), "vertical text draws each letter on its own, centered in its column");
    check(near(at(d, "A").x, at(d, "B").x) && at(d, "B").y > at(d, "A").y, "vertical letters go down a column");
    check(at(d, "C").x > at(d, "A").x, "vertical columns go left to right");
    check(near(at(d, "A").y, at(d, "C").y), "vertical text aligned left starts its columns at the top");
  }

  // vertical alignment: center = middle, right = bottom
  {
    const mid = (await add({ text: "AB\nCDE", orientation: "vertical", align: "center" })).drawn;
    const bot = (await add({ text: "AB\nCDE", orientation: "vertical", align: "right" })).drawn;
    const step = at(mid, "D").y - at(mid, "C").y;
    check(near(at(mid, "A").y - at(mid, "C").y, step / 2), "align center puts a shorter column in the middle");
    check(near(at(bot, "B").y, at(bot, "E").y), "align right puts a shorter column at the bottom");
  }

  // Chinese: columns right to left
  {
    const { drawn: d } = await add({ text: "开门\n营业中", orientation: "vertical" });
    check(at(d, "开").x > at(d, "营").x, "Chinese vertical text runs its columns right to left");
    check(near(at(d, "开").y, at(d, "营").y), "Chinese columns start at the top too");
  }

  // how finely it's drawn: small text as finely as large, a big block of small text only as much as the canvas holds
  {
    const { densityFor, textToPaths } = await import("../src/lib/actions/text");
    const small = { size: 3, font: "Arial", bold: false, italic: false };
    const width = async (content: string, size = 3) => {
      canvases = [];
      await textToPaths({ ...small, size, content } as any, 0, 0);
      return canvases[canvases.length - 1];
    };
    const one = await width("AB");
    check(near(fontPx(one.font), 450), "3 mm text is drawn at 150 px per mm");
    check(near(fontPx((await width("AB", 50)).font), 1200), "50 mm text is drawn 1200 px high");
    const block = await width(Array(14).fill("M".repeat(55)).join("\n"));
    check(block.width * block.height <= 16e6 && block.width <= 16000 && fontPx(block.font) >= 120, "a block of 3 mm text fits the canvas, no coarser than it was");
    check(densityFor(3, 150, 60000, 40000) === 40 && densityFor(100, 12, 40000, 9000) === 12, "never coarser than text was before");
    const guide = { closed: false, pts: [{ x: 0, y: 0 }, { x: 500, y: 0 }] };
    const tall = async (size: number) => {
      const p = await textToPaths({ ...small, size, content: "A", onPath: { guide, offset: 0, spacing: 0, lift: 0, flip: false } } as any, 0, 0);
      const ys = p.flatMap((q) => q.pts.map((t) => t.y));
      return Math.max(...ys) - Math.min(...ys);
    };
    const [t10, t20] = [await tall(10), await tall(20)];
    check(t20 > t10 * 1.8, `text on a path changes size (${t10} → ${t20})`);
  }

  // a paragraph: only the line that changed is drawn again, and words are never lost (PiLight#226)
  {
    const A = await import("../src/lib/actions/text");
    const { id } = await add({ text: "One line\nTwo lines\nThree lines" });
    canvases = [];
    await A.patchText(id, { content: "One line\nTwo lines\nThree lines more" });
    check(canvases.length === 1, `one line drawn again (${canvases.length})`);
    check(item(id).text.content.endsWith("lines more"), "the new words are in the design");
    // finished, then opened again before it's drawn: the new words, not the old
    const first = A.patchText(id, { content: "Alpha\nBeta" });
    check(A.newestWords(id, item(id).text.content) === "Alpha\nBeta", "a text opened while it's being drawn has the new words");
    const second = A.patchText(id, { content: "Alpha\nBeta\nGamma" });
    await A.textsDrawn();
    check(item(id).text.content === "Alpha\nBeta\nGamma", "the last edit wins, and waiting for texts waits for it");
    await Promise.all([first, second]);
    // moved while it's drawn: stays where it was put
    const x = Math.min(...item(id).paths.flatMap((p: any) => p.pts.map((q: any) => q.x)));
    const going = A.patchText(id, { content: "Delta\nEpsilon" });
    const { updateItems } = await import("../src/lib/store");
    updateItems([id], (o: any) => ({ ...o, paths: o.paths.map((p: any) => ({ ...p, pts: p.pts.map((q: any) => ({ x: q.x + 30, y: q.y })) })) }));
    await going;
    check(near(Math.min(...item(id).paths.flatMap((p: any) => p.pts.map((q: any) => q.x))), x + 30), "a text moved while it's drawn stays there");
    // can't be drawn: said, and the words are kept for the next try
    fail = true;
    await A.patchText(id, { content: "Zeta" });
    fail = false;
    check(item(id).text.content === "Delta\nEpsilon" && A.newestWords(id, "") === "Zeta", "words that can't be drawn are kept");
  }

  // no wider than asked: long names come out smaller, short ones keep their size, all level (PiLight#296)
  {
    const A = await import("../src/lib/actions/text");
    const G = await import("../src/lib/geom");
    const { setVars, refreshVariableText } = await import("../src/lib/actions/production");
    const csv = { name: "a.csv", headers: ["Name"], rows: [["Al"], ["Bartholomew Montgomery"], ["Al"]] };
    await setVars({ csv, row: 0 });
    const { id } = await add({ text: "{csv:Name}", size: 10 });
    await A.patchText(id, { align: "center" });
    const box = () => { const b = G.itemBox(item(id)); return { w: b.maxX - b.minX, h: b.maxY - b.minY, x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 }; };
    const row = async (r: number) => { await setVars({ row: r }); await refreshVariableText(); return box(); };
    const same = (a: any, b: any) => ["w", "h", "x", "y"].every((k) => Math.abs(a[k] - b[k]) < 1e-6);
    const free = await row(1);
    const short = await row(0);
    await A.patchText(id, { maxWidth: 40 });
    check(short.w < 40 && free.w > 40 && same(box(), short), `shrink to fit: a short name stays as it was (${short.w})`);
    const long = await row(1);
    check(near(long.w, 40) && near(long.h / free.h, 40 / free.w), `shrink to fit: a long one is as wide as allowed, and lower by as much (${long.w})`);
    check(near(long.x, short.x) && near(long.y, short.y), "shrink to fit: about the same middle");
    check(same(await row(2), short) && item(id).text.size === 10, "shrink to fit: the next short one is full size again");
    // resized, stretched and turned: the limit goes along
    const S2 = await import("../src/lib/store");
    const change = (f: (o: any) => any) => S2.updateItems([id], f);
    await row(1);
    change((o) => G.scaleAbout(o, 0, 0, 2, 2));
    check(near(item(id).text.maxWidth, 80) && near((await row(1)).w, 80), "shrink to fit: twice as large, twice as wide");
    change((o) => G.scaleAbout(o, 0, 0, 1.5, 1));
    const wide = box();
    check(near(item(id).text.maxWidth, 120) && same(await row(1), wide), `shrink to fit: stretched sideways (${item(id).text.maxWidth})`);
    change((o) => G.rotateAbout(o, 0, 0, 90));
    const turned = box();
    check(near(turned.h, 120) && same(await row(1), turned), "shrink to fit: turned");
    await A.patchText(id, { maxWidth: undefined });
    check(box().h > 120, "shrink to fit: turned off, it's full size");
    await setVars({ csv: null, row: 0 });
  }

  // something that isn't "vertical" stays horizontal
  {
    const { id } = await add({ text: "AB", orientation: "sideways" });
    check(item(id).text.orientation === undefined, "an unknown orientation is left out");
  }

  // choosing a font: the text shows in it, and nothing changes until it's picked (PiLight#175)
  {
    const A = await import("../src/lib/actions/text");
    const { id } = await add({ text: "Hi", font: "Arial" });
    const was = item(id);
    await A.tryFont(id, "Georgia");
    check(item(id).text.font === "Georgia", "trying a font shows the text in it");
    await Promise.all([A.tryFont(id, "Verdana"), A.tryFont(id, "Courier New")]);
    check(item(id).text.font === "Courier New", "running past fonts ends on the last one");
    await Promise.all([A.tryFont(id, "Verdana"), A.tryFont(id, null)]);
    check(item(id) === was, "closing the list puts the text back, also with one on its way");
    await A.tryFont(id, "Georgia");
    void A.tryFont(id, null);
    await A.patchText(id, { font: "Georgia" });
    check(item(id).text.font === "Georgia", "picking it changes the text");
    S.undo();
    check(item(id).text.font === "Arial", "…as one undo step");
    S.redo();
  }

  // edit_text switches it either way
  {
    const { id } = await add({ text: "AB" });
    await runTool("edit_text", { id, orientation: "vertical" });
    check(item(id).text.orientation === "vertical", "edit_text turns a text vertical");
    await runTool("edit_text", { id, orientation: "horizontal" });
    check(item(id).text.orientation === undefined, "edit_text turns it back to horizontal");
    await runTool("edit_text", { id, size: 12 });
    check(item(id).text.orientation === undefined && item(id).text.size === 12, "edit_text without orientation leaves it alone");
  }

  // pictures: placed and sized as asked, only on image layers, only from a full path on this computer
  {
    const before = S.getState().doc.items.length;
    const r = (await runTool("add_picture", { path: "/tmp/a b.png", x: 5, y: 7, width: 40 })) as { id: string; layer_id: string };
    const p = item(r.id);
    check(read.join() === "/tmp/a b.png" && p.kind === "image" && p.name === "a b.png", "add_picture reads the file");
    check(near(p.x, 5) && near(p.y, 7) && near(p.w, 40) && near(p.h, 20), "add_picture places it and keeps its proportions");
    check(S.getState().doc.layers.find((l) => l.id === r.layer_id)?.mode === "image", "add_picture uses an image layer");
    const q = item(((await runTool("add_picture", { data: "data:image/png;base64," + PNG, x: 50, y: 60, anchor: "center", width: 30, height: 30 })) as { id: string }).id);
    check(near(q.x, 35) && near(q.y, 45) && near(q.w, 30) && near(q.h, 30) && read.length === 1, "add_picture takes data, centered, both sizes");
    check(S.getState().doc.items.length === before + 2, "one object each");
    const line = S.getState().doc.layers.find((l) => l.mode !== "image")!;
    const bad: [Record<string, unknown>, string][] = [
      [{}, "nothing given"], [{ path: "/a.png", data: PNG }, "both given"], [{ path: "a.png" }, "not a full path"], [{ path: "/etc/passwd" }, "not a picture"],
      [{ path: "\\\\server\\share\\a.png" }, "a network path"], [{ path: "//server/share/a.png" }, "a network path with slashes"], [{ data: "aGVsbG8=" }, "data that isn't a picture"],
      [{ path: "/a.png", layer_id: line.id }, "a layer that isn't for pictures"], [{ path: "/a.png", width: 0 }, "no width"],
    ];
    for (const [args, what] of bad) check(await runTool("add_picture", args).then(() => false, () => true), `add_picture refuses ${what}`);
    check(read.length === 1 && S.getState().doc.items.length === before + 2, "what's refused isn't read or added");
  }

  // pages: listed in order, shown by id or name, and Ask PiLight's Undo takes back what was done on each (PiLight#336)
  {
    const { pagesNow, undoPages } = await import("../src/lib/ask");
    const over = async () => (await runTool("get_overview", {})) as { pages: { id: string; name: string; objects: number; showing?: boolean }[]; layers: unknown[]; objects: number };
    const first = S.getState().pageId, mine = S.getState().doc.items[0].id;
    S.addPage("Lid", { layers: structuredClone(S.getState().doc.layers), items: [] });
    S.addPage("Base", { layers: structuredClone(S.getState().doc.layers), items: [] });
    const lid = S.getState().pages[1].id;
    await runTool("show_page", { page: first });
    const o = await over();
    check(o.pages.map((p) => p.name).join() === `${S.getState().pages[0].name},Lid,Base` && o.pages.map((p) => !!p.showing).join() === "true,false,false" && o.pages[0].objects === o.objects && o.objects > 0 && o.pages[1].objects === 0, "get_overview lists the pages, in order");
    const was = pagesNow(S.getState());
    const shape = { type: "rect", x: 1, y: 2, width: 3, height: 4 };
    await runTool("add_shape", shape);
    const r = (await runTool("show_page", { page: "Lid" })) as { id: string; objects: number; layers: unknown[] };
    check(r.id === lid && r.objects === 0 && r.layers.length > 0 && S.getState().pageId === lid, "show_page takes a name");
    await runTool("add_shape", shape); await runTool("add_shape", shape);
    check(((await runTool("list_items", {})) as { count: number }).count === 2 && (await over()).pages.map((p) => p.objects).join() === `${o.objects + 1},2,0`, "the tools then work on that page");
    const said = await runTool("delete_items", { ids: [mine] }).then(() => "", (e) => String(e.message));
    check(said.includes(first) && said.includes("show_page"), `an object on another page: says where (${said})`);
    const wrong = await runTool("show_page", { page: "Nope" }).then(() => "", (e) => String(e.message));
    check(wrong.includes("Lid") && S.getState().pageId === lid, "a page that isn't there: says which are");
    S.setState({ materialTestOpen: true });
    check(await runTool("show_page", { page: first }).then(() => false, () => true) && S.getState().pageId === lid, "not while a test window has its own page");
    S.setState({ materialTestOpen: false });
    check(undoPages(was) && S.getState().pageId === first && [...pagesNow(S.getState()).docs].every(([id, d]) => was.docs.get(id) === d), "Undo takes back every page, and shows the first again");
    check(!undoPages(was), "and there's nothing more to take back");
    // a change on one page that added another: taken away with it
    S.commitWithPages({ ...S.getState().doc, items: [] }, [{ name: "More", doc: { layers: [], items: [] } }]);
    await runTool("show_page", { page: "More" });
    await runTool("show_page", { page: lid });
    await runTool("add_shape", shape);
    check(S.getState().pages.length === 4 && undoPages(was) && S.getState().pages.length === 3 && S.getState().doc === was.docs.get(first), "and the pages it added go too");
    for (const p of S.getState().pages.slice(1)) S.removePage(p.id);
  }

  // the tool list offers it on both tools
  {
    const tools = (await import("../src/lib/mcpTools.json")).default as { name: string; inputSchema: { properties: Record<string, { enum?: string[] }> } }[];
    for (const n of ["add_text", "edit_text"]) {
      const o = tools.find((t) => t.name === n)?.inputSchema.properties.orientation;
      check(o && o.enum?.join() === "horizontal,vertical", `${n} lists orientation horizontal / vertical`);
    }
  }

  // the font list draws what's in view and loads typefaces in turn, so hundreds don't freeze the window (issue 127)
  {
    const { FONT_ROW, rowsInView, scrollToRow, loadInTurn } = await import("../src/lib/fontList");
    check(rowsInView(0, 300, 700).join() === "0,15" && rowsInView(350 * FONT_ROW, 300, 700).join() === "346,365", "font list: only the rows in view, and a few more");
    check(rowsInView(699 * FONT_ROW, 300, 700)[1] === 700 && rowsInView(9e5, 300, 3).join() === "3,3" && rowsInView(0, 300, 0).join() === "0,0", "font list: its end, and an empty one");
    check(scrollToRow(20, 0, 300) === 21 * FONT_ROW - 300 && scrollToRow(2, 500, 300) === 2 * FONT_ROW && scrollToRow(3, 0, 300) === 0, "font list: the arrow keys keep the row in view");
    let clock = 0;
    const queue: (() => void)[] = [], loaded: string[] = [], batches: number[] = [];
    const opts = { now: () => clock, later: (f: () => void) => { queue.push(f); return () => void queue.splice(queue.indexOf(f), 1); } };
    const slow = (f: string) => { clock += 4; loaded.push(f); };
    const names = Array.from({ length: 10 }, (_, k) => `f${k}`);
    loadInTurn(names, slow, (b) => batches.push(b.length), opts);
    check(loaded.length === 0, "font list: nothing is loaded before the names show");
    while (queue.length) queue.shift()!();
    check(batches.join() === "3,3,3,1" && loaded.join() === names.join(), `font list: a few at a time, then a pause (${batches})`);
    batches.length = 0;
    loadInTurn(names.slice(0, 3), () => { clock += 500; }, (b) => batches.push(b.length), opts);
    while (queue.length) queue.shift()!();
    check(batches.join() === "1,1,1", "font list: a slow font is a batch of its own");
    batches.length = 0;
    const stop = loadInTurn(names, slow, (b) => batches.push(b.length), opts);
    queue.shift()!(); stop();
    check(batches.length === 1 && queue.length === 0, "font list: scrolling on or closing it stops the rest");
  }

  if (failed) { console.error(`${failed} of ${checks} text checks failed.`); process.exit(1); }
  console.log(`All ${checks} text checks passed.`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
