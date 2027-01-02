// Opening files: pictures (cached, turned gray) and vector imports placed on the work area.
import { t } from "../i18n";
import { workArea } from "../workArea";
import { fmtSizeU } from "../units";
import { getPrefs } from "../prefs";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { scaleAbout, translate, unionBox } from "../geom";
import { parseSvg, pictureFrame, type SvgElement, type SvgPicture } from "../svg";
import { layersForColors, MAX_LAYERS } from "../importColors";
import { splitKey } from "../subLayers";
import { addItems, getState, layerFor, makeLayer, newId, ownImageLayer, setState, toast } from "../store";
import type { ImageItem, Item, Pt, VectorItem } from "../types";
import { importLightBurn } from "./lightburn";
import { openLaserBackup } from "./backup";
import { openSettingsFile } from "./config";
import { getLastDir, rememberDir } from "../lastDir";

// ---------------------------------------------------------------- images

/** Display cache: imageId → data URL + decoded element. */
export const imageCache = new Map<string, { dataUrl: string; el: HTMLImageElement }>();

/** Load a picture for display. Color pictures are shown (and saved) in gray, the way they engrave,
 *  unless Preferences ▸ Workspace ▸ "Convert color images to grayscale" is off. */
export async function cacheImage(id: string, dataUrl: string) {
  const url = getPrefs().grayImports ? await toGray(dataUrl) : dataUrl;
  const el = new Image();
  el.src = url;
  imageCache.set(id, { dataUrl: url, el });
  el.onload = () => setState({}); // trigger redraw
}

/** The picture in gray, using the same brightness weights as the engraving (raster.rs decode_gray).
 *  Already-gray pictures, and ones the browser can't draw, come back unchanged. */
function toGray(dataUrl: string): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onerror = () => resolve(dataUrl);
    img.onload = () => {
      try {
        const c = document.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const ctx = c.getContext("2d", { willReadFrequently: true })!;
        ctx.drawImage(img, 0, 0);
        const data = ctx.getImageData(0, 0, c.width, c.height);
        const d = data.data;
        let color = false;
        for (let i = 0; i < d.length; i += 4) {
          const r = d[i], g = d[i + 1], b = d[i + 2];
          if (r !== g || g !== b) {
            color = true;
            const y = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
            d[i] = d[i + 1] = d[i + 2] = y;
          }
        }
        if (!color) return resolve(dataUrl);
        ctx.putImageData(data, 0, 0);
        // photos stay JPEG (smaller projects); anything that may be transparent stays PNG
        resolve(/^data:image\/jpe?g/i.test(dataUrl) ? c.toDataURL("image/jpeg", 0.92) : c.toDataURL("image/png"));
      } catch {
        resolve(dataUrl);
      }
    };
    img.src = dataUrl;
  });
}

/** A picture file's type, by its name (undefined: not a picture PiLight reads). */
export const pictureType = (name: string): string | undefined => {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return ({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", bmp: "image/bmp", gif: "image/gif", tif: "image/tiff", tiff: "image/tiff", webp: "image/webp" } as Record<string, string>)[ext];
};

// ---------------------------------------------------------------- import

/** Files plugins take, such as 3D models (plugins/host.ts puts it in, so this file doesn't need the sandbox) */
let inPlugin: { open(path: string): Promise<boolean>; extensions(): string[] } | null = null;
export const setPluginFiles = (x: typeof inPlugin) => { inPlugin = x; };

export async function importFile(path: string) {
  rememberDir(path);
  const name = path.split(/[\\/]/).pop() || path;
  const ext = name.split(".").pop()?.toLowerCase();
  try {
    if (ext === "lbrn" || ext === "lbrn2") return await importLightBurn(path);
    if (ext === "lbart") return await import("./art").then((a) => a.importLbart(path));
    // a laser device file dropped on the window installs it, after checking it and showing what it adds
    if (ext === "pidev") return await import("../pidev/installed").then((d) => d.importLaserDevice(path));
    // a laser backup: shows what's in it and asks before changing anything
    if (ext === "pilaser") return await openLaserBackup(path);
    // every setting, from another computer: the same
    if (ext === "piconfig" || ext === "zip") return await openSettingsFile(path);
    if (ext === "svg") {
      const text = await api.readText(path);
      const r = parseSvg(text);
      const pics = await svgPictures(name, r.pictures);
      const n = r.elements.length + pics.length, skipped = r.skipped + r.pictures.length - pics.length;
      if (!n) return toast(t("No drawable shapes found in that SVG."), "error");
      const note = placeSvg(name, r.elements, pics);
      const say = (text: string) => (note ? toast(`${text} · ${note}`, "info", NOTE_MS) : toast(text));
      if (skipped) say(t("Imported {name}. {skipped} text/image element(s) skipped — convert text to paths first.", { name: String(name), skipped: String(skipped) }));
      else say(n > 1 ? t("Imported {name}: {n} shapes, grouped", { name, n }) : t("Imported {name}", { name: String(name) }));
      return;
    }
    if (ext === "pdf" || ext === "ai") {
      const count = await api.pdfPageCount(path).catch(() => 1);
      if (count > 1) {
        setState({ pdfPicker: { path, name, count } });
        return;
      }
    }
    if (ext === "dxf" || ext === "pdf" || ext === "ai") {
      placeVector(name, await withPictures(name, [{ label: "", r: await api.importVector(path) }]));
      return;
    }
    const mime = pictureType(name);
    if (!mime && (await inPlugin?.open(path))) return;
    if (!mime) return toast(t("Can't import .{ext} files (supported: SVG, DXF, PDF, AI, LightBurn projects, art libraries and bitmaps).", { ext: String(ext) }), "error");
    const { item, px, scale } = await pictureItem(name, await api.readB64(path), mime);
    addItems([item]);
    const said = t("Imported {name} ({w}×{h} px)", { name: String(name), w: String(px.w), h: String(px.h) });
    if (scale < 1) toast(`${said} · ${scaledNote(scale)}`, "info", NOTE_MS);
    else toast(said);
  } catch (e) {
    toast(String(e), "error");
  }
}

/** How much an import this size is scaled by: 1, or less to bring one larger than the work area down to it, proportions kept
 *  (the user, 2026-12-23). Preferences ▸ Workspace ▸ "Shrink large imports to fit the work area" turns it off. */
export function fitScale(w: number, h: number): number {
  if (!getPrefs().fitImports) return 1;
  const bed = workArea(getState().machine);
  const k = Math.min(bed.w / w, bed.h / h); // (a line has no height: Infinity, so the other side counts)
  return k < 1 - 1e-6 ? k : 1;
}

/** Said after an import that was scaled down. */
const scaledNote = (k: number) => t("Scaled to {n}% to fit the work area", { n: String(Number((k * 100).toPrecision(k < 0.1 ? 2 : 3))) });

/** A picture (base64 of its file) as an object in the middle of the work area, at its usual size or scaled down to fit; not in the design yet. */
export async function pictureItem(name: string, b64: string, mime: string, layerId?: string): Promise<{ item: ImageItem; px: { w: number; h: number }; scale: number }> {
  const { w: bedW, h: bedH } = workArea(getState().machine);
  const info = await api.importImage(b64);
  await cacheImage(info.id, `data:${mime};base64,${b64}`);
  // sized at the Preferences resolution (254 dpi = 0.1 mm per pixel), and no larger than the work area
  const mmPerPx = 25.4 / getPrefs().imageDpi;
  let w = info.w * mmPerPx, h = info.h * mmPerPx;
  const k = fitScale(w, h);
  w *= k; h *= k;
  const item: ImageItem = {
    kind: "image", id: newId(), layerId: layerId ?? (getPrefs().imageOwnLayer ? ownImageLayer() : layerFor("image")), name, imageId: info.id,
    x: (bedW - w) / 2, y: (bedH - h) / 2, w, h, brightness: 0, contrast: 0, gamma: 1, invert: false,
    // Preferences ▸ Workspace ▸ Imported images: its own center anchor, else the default (addItems)
    ...(getPrefs().centerAnchorOnImport ? { anchor: [0.5, 0.5] as [number, number] } : {}),
  };
  return { item, px: info, scale: k };
}

/** The pictures inside an SVG or a PDF page as objects, where the drawing has them, all on one image layer (`layerId`, if there's
 *  one already). One that can't be read is left out. */
async function svgPictures(name: string, pictures: SvgPicture[], layerId = ""): Promise<ImageItem[]> {
  const out: ImageItem[] = [];
  const known = new Map<string, Awaited<ReturnType<typeof api.importImage>> | null>(); // one drawn several times is kept once
  for (const p of pictures) {
    let info = known.get(p.b64);
    if (info === undefined) {
      info = await api.importImage(p.b64).catch(() => null);
      known.set(p.b64, info);
      if (info?.w && info.h) await cacheImage(info.id, `data:${p.mime};base64,${p.b64}`);
    }
    if (!info || !info.w || !info.h) continue;
    layerId ||= getPrefs().imageOwnLayer ? ownImageLayer() : layerFor("image");
    const { crop, rotation, skew, flipY, ...box } = pictureFrame(p, info.w, info.h);
    out.push({
      kind: "image", id: newId(), layerId, name: p.name ? `${name} · ${p.name}` : name, imageId: info.id, ...box,
      brightness: 0, contrast: 0, gamma: 1, invert: false,
      ...(Math.abs(rotation) > 1e-6 ? { rotation } : {}), ...(skew ? { skew } : {}), ...(flipY ? { flipY } : {}), ...(p.clip?.length ? { mask: p.clip } : crop ? { mask: [{ closed: true, pts: crop }] } : {}),
      ...(getPrefs().centerAnchorOnImport ? { anchor: [0.5, 0.5] as [number, number] } : {}),
    });
  }
  return out;
}

/** The layers for an imported drawing's colors, and the layer for a shape of one of them (none: the one being worked on). */
function colorLayers(colors: (string | undefined)[]) {
  const plain = colors.every(Boolean) ? "" : layerFor("line"); // may add a layer, so before the rest
  const { doc, activeLayerId } = getState();
  const has = new Set(doc.items.map((i) => i.layerId));
  const r = layersForColors(doc.layers, colors, splitKey(activeLayerId)[0], (id) => !has.has(id), makeLayer);
  return { layers: r.layers, merged: r.merged, layerOf: (c?: string) => (c ? r.layerOf(c) : plain) };
}

/** Said after an import that had more colors than it gets layers for; "" otherwise. */
const mergedNote = (n: number) => (n ? t("Colors beyond {max} layers joined the closest one: {n}", { max: MAX_LAYERS, n }) : "");
/** How long a message about it stays, ms (longer than usual: there's more to read). */
const NOTE_MS = 8000;

/** Add an SVG's elements and pictures: an object each, all in one group (the user, 2026-12-18), so one Ungroup, or Enter Group, gets
 *  to them. The file's own groups aren't kept: they'd be in the way of that. Returns what else there is to say about it, or "". */
export function placeSvg(name: string, elements: SvgElement[], pictures: ImageItem[] = [], at: Pt | null = null): string {
  const { w: bedW, h: bedH } = workArea(getState().machine);
  const { layers, layerOf, merged } = colorLayers(elements.map((e) => e.color));
  const group = elements.length + pictures.length > 1 ? { groupId: newId("g") } : {};
  let items: Item[] = elements.map((e): VectorItem => ({ kind: "vector", id: newId(), layerId: layerOf(e.color), name: elements.length > 1 && e.name ? `${name} · ${e.name}` : name, paths: e.paths, ...group }));
  items.push(...pictures.map((p) => ({ ...p, ...group })));
  let b = unionBox(items);
  if (!b) return "";
  const k = fitScale(b.maxX - b.minX, b.maxY - b.minY);
  if (k < 1) {
    items = items.map((it) => scaleAbout(it, 0, 0, k, k));
    b = unionBox(items)!;
  }
  // keep SVG placement if it fits, otherwise center it
  const fits = b.minX >= 0 && b.minY >= 0 && b.maxX <= bedW && b.maxY <= bedH;
  if (at) addItems(centeredAt(items, at), layers);
  else addItems(fits ? items : items.map((it) => translate(it, bedW / 2 - (b.minX + b.maxX) / 2, bedH / 2 - (b.minY + b.maxY) / 2)), layers);
  return [k < 1 ? scaledNote(k) : "", mergedNote(merged)].filter(Boolean).join(" · ");
}

const centeredAt = (items: Item[], at: Pt): Item[] => {
  const b = unionBox(items);
  return b ? items.map((it) => translate(it, at.x - (b.minX + b.maxX) / 2, at.y - (b.minY + b.maxY) / 2)) : items;
};

/** Paste what another app copied: the first of its formats that has something in it, with its middle at the pointer, or in
 *  the middle of the work area. False when none has. */
export async function pasteArt(art: { kind: "svg" | "pdf" | "png" | "txt"; path: string }[], at: Pt | null): Promise<boolean> {
  const name = t("Pasted drawing");
  let why = "";
  try {
    for (const { kind, path } of art) {
      try {
        if (kind === "svg") {
          const r = parseSvg(await api.readText(path));
          const pics = await svgPictures(name, r.pictures);
          if (!r.elements.length && !pics.length) continue;
          const note = placeSvg(name, r.elements, pics, at);
          const left = r.skipped + r.pictures.length - pics.length;
          const said = [left ? t("{n} text or image objects left out: convert text to outlines before copying", { n: left }) : "", note].filter(Boolean).join(" · ");
          if (said) toast(said, "info", NOTE_MS);
        } else if (kind === "pdf") {
          const r = await api.importVector(path);
          if (!r.groups.some((g) => g[1].length) && !r.images?.length) continue;
          placeVector(name, await withPictures(name, [{ label: "", r }]), at);
        } else if (kind === "png") {
          const { item, scale } = await pictureItem(t("Pasted image"), await api.readB64(path), "image/png");
          addItems(at ? centeredAt([item], at) : [item]);
          if (scale < 1) toast(scaledNote(scale), "info", NOTE_MS);
        } else {
          continue; // plain text is handled by paste() in arrange.ts
        }
        return true;
      } catch (e) { why = String(e); }
    }
  } finally {
    api.clipboardDone().catch(() => {});
  }
  if (why) console.warn("paste:", why);
  return false;
}

export type VectorImport = Awaited<ReturnType<typeof api.importVector>>;

/** A page or drawing to place: what's in it, and its images as objects (see `withPictures`). */
export interface VectorPart { label: string; r: VectorImport; images?: ImageItem[] }

/** The parts with their images (PDF and AI pages have them, PiLight#300) ready for `placeVector`, all on one image layer. */
export async function withPictures(name: string, parts: VectorPart[]): Promise<VectorPart[]> {
  const out: VectorPart[] = [];
  let layerId = "";
  for (const p of parts) {
    const pics = (p.r.images ?? []).map((i): SvgPicture => ({ name: p.label, ...p.r.pictures![i.picture], box: { x: 0, y: 0, w: 1, h: 1 }, fit: "none", m: i.m, clip: i.clip }));
    const images = await svgPictures(name, pics, layerId);
    layerId ||= images[0]?.layerId ?? "";
    out.push({ ...p, images });
  }
  return out;
}

/**
 * Add imported vector artwork, with its images behind the lines. Several parts (PDF pages) are laid out left to
 * right with a gap; the whole set is centered on the bed when it fits. Each color goes on a layer of its own.
 * Larger than the work area, it's scaled down to fit; pages all by the same, so that the largest fits on its own.
 */
export function placeVector(name: string, parts: VectorPart[], at: Pt | null = null) {
  const m = getState().machine;
  const { w: bedW, h: bedH } = workArea(m);
  const gap = 10;
  const k = Math.min(...parts.map((p) => fitScale(p.r.widthMm, p.r.heightMm)));
  const totalW = parts.reduce((w, p) => w + p.r.widthMm * k, 0) + gap * (parts.length - 1);
  const totalH = Math.max(...parts.map((p) => p.r.heightMm * k));
  let x = Math.max(0, (bedW - totalW) / 2);
  const y0 = Math.max(0, (bedH - totalH) / 2);
  const all: Item[] = [];
  const { layers, layerOf, merged } = colorLayers(parts.flatMap((p) => p.r.groups.map((g) => g[2] ?? undefined)));
  // (a CAD layer or page is a group for each of its colors)
  const names = (r: VectorImport) => new Set(r.groups.map((g) => g[0])).size;
  for (const { label, r, images = [] } of parts) {
    const place = <T extends Item>(it: T) => all.push(translate(k < 1 ? scaleAbout(it, 0, 0, k, k) : it, x, y0));
    const gid = r.groups.length + images.length > 1 || parts.length > 1 ? newId("g") : undefined;
    for (const im of images) place({ ...im, ...(gid ? { groupId: gid } : {}) });
    for (const [group, paths, color] of r.groups) {
      const parts2 = [name, label, names(r) > 1 ? group : ""].filter(Boolean);
      const it: VectorItem = { kind: "vector", id: newId(), layerId: layerOf(color ?? undefined), name: parts2.join(" · "), paths, ...(gid ? { groupId: gid } : {}) };
      place(it);
    }
    x += r.widthMm * k + gap;
  }
  if (!all.length) return toast(t("No drawable shapes found in that file."), "error");
  addItems(at ? centeredAt(all, at) : all, layers);
  const used = Math.max(names(parts[0].r), new Set(all.map((i) => i.layerId)).size);
  const big = totalW > bedW + 1e-6 || totalH > bedH + 1e-6;
  const warnings = [...new Set(parts.flatMap((p) => p.r.warnings).filter((w) => !w.startsWith("Imported page")))];
  const notes = [
    parts.length > 1 ? t("{length} pages side by side, each grouped", { length: String(parts.length) }) : fmtSizeU(totalW, totalH, getState().units, getState().units === "in" ? 2 : 1),
    parts.length === 1 && used > 1 ? t("{v} layers, grouped", { v: String(used) }) : "",
    k < 1 ? scaledNote(k) : "",
    mergedNote(merged),
    ...warnings,
    big ? t("It's larger than the work area — scale it down or check the units.") : "",
  ].filter(Boolean);
  toast(t("Imported {name}: {v}", { name: String(name), v: String(notes.join(" · ")) }), big ? "error" : "info", merged || k < 1 ? NOTE_MS : undefined);
}

export async function importDialog() {
  const more = inPlugin?.extensions() ?? [];
  const r = await open({
    multiple: true,
    defaultPath: getLastDir(getState().projectPath),
    filters: [
      { name: "Images", extensions: ["svg", "dxf", "pdf", "ai", "lbrn2", "lbrn", "lbart", "png", "jpg", "jpeg", "bmp", "gif", "tif", "tiff", "webp", ...more] },
      { name: "LightBurn Project", extensions: ["lbrn2", "lbrn"] },
      { name: "LightBurn art library", extensions: ["lbart"] },
    ],
  });
  if (!r) return;
  for (const p of Array.isArray(r) ? r : [r]) await importFile(p);
}
