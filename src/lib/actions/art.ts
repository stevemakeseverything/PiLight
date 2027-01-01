// The art library: saved artwork to insert again.
import { t } from "../i18n";
import { workArea } from "../workArea";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { translate, unionBox } from "../geom";
import { commit, getState, makeLayer, newId, setState, toast } from "../store";
import { categoryFor, filed, moveCategory, normalize, placeEntry, type ArtEntry } from "../artLibrary";
import { libraries, libraryEntries, newLibraryId, removeLibrary, renameLibrary, storeLibrary, type ArtLib } from "../artStore";
import { parseLbart, unpackLbart } from "../lbart";
import { parseLbrn } from "../lbrn";
import { lightBurnPieces } from "./lightburn";
import { withGroups } from "./arrange";
import { takeOut } from "../groups";
import { cacheImage, imageCache } from "./importing";
import { picturesOf } from "../plugins/made";

// ---------------------------------------------------------------- art library

let artCache: ArtEntry[] | null = null;
/** artlib.json is there but can't be read: nothing is saved over it */
let artDamaged = false;
const artListeners = new Set<() => void>();
export function onArt(f: () => void) {
  artListeners.add(f);
  return () => void artListeners.delete(f);
}
export async function artEntries(): Promise<ArtEntry[]> {
  if (artCache) return artCache;
  try {
    const raw = await invoke<string>("appdata_load", { name: "artlib.json" });
    const v = raw.trim() ? JSON.parse(raw) : { entries: [] };
    if (!Array.isArray(v.entries)) throw new Error("no entries");
    artDamaged = false;
    return (artCache = v.entries);
  } catch {
    // not kept: the next look reads the file again
    artDamaged = true;
    return [];
  }
}
/** Save the library; false (and the user is told) when it couldn't be. */
async function storeArt(entries: ArtEntry[]): Promise<boolean> {
  try {
    if (artDamaged) throw new Error(t("artlib.json can't be read, so nothing is saved over it. Move it out of PiLight's data folder first."));
    const json = JSON.stringify({ version: 1, entries });
    const before = artCache;
    artCache = entries;
    artListeners.forEach((f) => f());
    try {
      await invoke("appdata_save", { name: "artlib.json", json });
    } catch (e) {
      artCache = before;
      artListeners.forEach((f) => f());
      throw e;
    }
    return true;
  } catch (e) {
    toast(t("Couldn't save the art library: {e}", { e: String(e instanceof Error ? e.message : e) }), "error");
    return false;
  }
}

/** Save the selection (whole groups) to the art library under `name`, in a category if one is given. */
export async function saveSelectionToArt(name: string, category = "") {
  const st = getState();
  const ids = withGroups(st.selection, st.doc.items);
  const items = st.doc.items.filter((i) => ids.includes(i.id)).map((i) => takeOut(i));
  const box = unionBox(items);
  if (!items.length || !box) return toast(t("Select what to save first."), "error");
  const { items: atOrigin, width, height } = normalize(items, box, translate);
  const layers = st.doc.layers.filter((l) => items.some((i) => i.layerId === l.id));
  const images: Record<string, string> = {};
  for (const id of items.flatMap(picturesOf)) { const c = imageCache.get(id); if (c) images[id] = c.dataUrl; }
  const entry: ArtEntry = { id: `a${Date.now().toString(36)}`, name: name.trim() || "Untitled", items: atOrigin, layers, images, width, height, savedAt: Date.now() };
  const all = await artEntries();
  if (!(await storeArt([filed(entry, categoryFor(all, category)), ...all]))) return;
  toast(t("Saved “{name}” to the art library.", { name: String(entry.name) }));
}

/** Drop an entry into the design, centered on the work area (or at its top-left if it's bigger). */
export async function insertArt(saved: ArtEntry) {
  let e = saved;
  if (saved.lightburn) {
    try {
      e = { ...saved, ...(await artOf(await unpackLbart(bytesIn(saved.lightburn.xml))))! };
    } catch (err) {
      return toast(t("Could not import {v}: {v2}", { v: saved.name, v2: String(err instanceof Error ? err.message : err) }), "error");
    }
  }
  const st = getState();
  const m = st.machine;
  const x = m ? Math.max(0, (workArea(m).w - e.width) / 2) : 10, y = m ? Math.max(0, (workArea(m).h - e.height) / 2) : 10;
  for (const [id, url] of Object.entries(e.images)) {
    if (!imageCache.has(id)) {
      await api.importImage(url, id);
      await cacheImage(id, url);
    }
  }
  const { items, layers } = placeEntry(e, st.doc.layers, x, y, translate, newId, makeLayer);
  commit({ ...st.doc, layers, items: [...st.doc.items, ...items] }, { selection: items.map((i) => i.id) });
}

export async function deleteArt(id: string) {
  await storeArt((await artEntries()).filter((e) => e.id !== id));
}

export async function renameArt(id: string, name: string) {
  await storeArt((await artEntries()).map((e) => (e.id === id ? { ...e, name: name.trim() || e.name } : e)));
}

/** File a design under a category; empty takes it out of its category. */
export async function setArtCategory(id: string, category: string) {
  const all = await artEntries();
  const to = categoryFor(all, category);
  await storeArt(all.map((e) => (e.id === id ? filed(e, to) : e)));
}

/** Rename a category (onto another one: they merge), or drop it with an empty name; its designs stay in the library. */
export async function renameArtCategory(from: string, to: string) {
  await storeArt(moveCategory(await artEntries(), from, to));
}

// ---------------------------------------------------------------- imported libraries, each in a file of its own

const sameName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;
const changed = () => artListeners.forEach((f) => f());

/** The imported libraries; none (and the user is told) when their list can't be read. */
export async function artLibs(): Promise<ArtLib[]> {
  try {
    return await libraries();
  } catch (e) {
    toast(t("Couldn't read the art libraries: {e}", { e: String(e instanceof Error ? e.message : e) }), "error");
    return [];
  }
}

/** The designs of the imported libraries called `name`, each with its library. */
export async function libraryArt(name: string): Promise<{ entry: ArtEntry; lib: string }[]> {
  const out: { entry: ArtEntry; lib: string }[] = [];
  for (const l of await artLibs()) {
    if (!sameName(l.name, name)) continue;
    try {
      out.push(...(await libraryEntries(l.id)).map((entry) => ({ entry, lib: l.id })));
    } catch (e) {
      toast(t("Couldn't read the art libraries: {e}", { e: String(e instanceof Error ? e.message : e) }), "error");
    }
  }
  return out;
}

async function editLibrary(id: string, to: (entries: ArtEntry[]) => ArtEntry[]) {
  try {
    const lib = (await libraries()).find((l) => l.id === id);
    if (!lib) return;
    await storeLibrary(lib, to(await libraryEntries(id)));
    changed();
  } catch (e) {
    toast(t("Couldn't save the art library: {e}", { e: String(e instanceof Error ? e.message : e) }), "error");
  }
}
export const deleteLibraryArt = (lib: string, id: string) => editLibrary(lib, (l) => l.filter((e) => e.id !== id));
export const renameLibraryArt = (lib: string, id: string, name: string) =>
  editLibrary(lib, (l) => l.map((e) => (e.id === id && name.trim() ? { ...e, name: name.trim(), source: e.source ?? e.name } : e)));

/** Rename a library or category as the window shows it: saved designs and imported ones of that name. */
export async function renameShelf(from: string, to: string) {
  await renameArtCategory(from, to);
  for (const l of await artLibs()) if (sameName(l.name, from)) await renameLibrary(l.id, to.trim().replace(/\s+/g, " "));
  changed();
}

/** Remove it: imported designs are deleted with their file, saved ones stay in no category. */
export async function removeShelf(name: string) {
  await renameArtCategory(name, "");
  for (const l of await artLibs()) if (sameName(l.name, name)) await removeLibrary(l.id);
  changed();
}

const bytesIn = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
function base64(b: Uint8Array) {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

/** A LightBurn design's objects, moved to the origin; null when there's nothing PiLight can place. */
async function artOf(xml: string) {
  const { items, layers, images } = await lightBurnPieces(parseLbrn(xml));
  const box = unionBox(items);
  return items.length && box ? { ...normalize(items, box, translate), layers, images } : null;
}

/** The designs of one .lbart file, ready to file under `category`. */
async function readLbart(path: string) {
  const lib = await parseLbart(bytesIn(await api.readB64(path)));
  const entries: ArtEntry[] = [];
  let skipped = 0;
  for (const piece of lib) {
    const art = await artOf(piece.xml);
    if (!art) { skipped++; continue; }
    entries.push({ id: `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`, name: piece.name, items: [], layers: [], images: {}, width: art.width, height: art.height, savedAt: Date.now(), lightburn: { xml: base64(piece.packed), png: base64(piece.png) } });
  }
  return { entries, skipped };
}

/** An import is running: how far it is. */
export let artImport: { done: number; total: number } | null = null;
const importStep = (v: typeof artImport) => { artImport = v; artListeners.forEach((f) => f()); };

/** LightBurn art libraries (.lbart): each becomes a library of the same name, in a file of its own, saved as soon as
 *  it's read so that only one is held at a time. Importing a file again updates a design of that name in it. */
export async function importLbartFiles(paths: string[]) {
  if (artImport) return toast(t("An art library import is already running."), "error");
  const failed: string[] = [];
  let skipped = 0, added = 0, updated = 0, files = 0, last = "";
  try {
    for (const [n, path] of paths.entries()) {
      importStep({ done: n, total: paths.length });
      const file = path.split(/[\\/]/).pop() || path;
      const name = file.replace(/\.lbart$/i, "").trim() || file;
      try {
        const got = await readLbart(path);
        skipped += got.skipped;
        if (!got.entries.length) continue;
        const counts = await addToLibrary(name, got.entries);
        added += counts.added;
        updated += counts.updated;
        files++;
        last = name;
      } catch (e) {
        failed.push(t("Could not import {v}: {v2}", { v: String(file), v2: String(e instanceof Error ? e.message : e) }));
      }
    }
    const notes = failed.slice(0, 3);
    if (failed.length > 3) notes.push(t("and {n} more that failed", { n: failed.length - 3 }));
    if (!files) return toast(notes.join(" · ") || t("No artwork found in that file."), "error");
    setState({ artLibraryOpen: true });
    const from = paths.length === 1 ? paths[0].split(/[\\/]/).pop()! : files === 1 ? last : t("{n} files", { n: files });
    const done = t("Imported {added} design{s} from {name}, updated {updated}.", { added: String(added), s: added === 1 ? "" : "s", name: from, updated: String(updated) }) + (skipped ? " " + t("({skipped} skipped)", { skipped: String(skipped) }) : "");
    toast([done, ...notes].join(" · "), failed.length ? "error" : "info");
  } finally {
    importStep(null);
  }
}

/** Put designs into the imported library called `name`, making it if there's none. Designs an earlier PiLight imported
 *  from this file into artlib.json move there too: written to their new place first, then taken out of the old one. */
async function addToLibrary(name: string, incoming: ArtEntry[]) {
  const into = (await libraries()).find((l) => sameName(l.name, name));
  const earlier = (await artEntries()).filter((e) => e.lightburn && sameName(e.category ?? "", name));
  const entries = [...(into ? await libraryEntries(into.id) : []), ...earlier.map((e) => filed(e, undefined))];
  const at = new Map(entries.map((e, i) => [e.source ?? e.name, i]));
  let added = 0, updated = 0;
  for (const entry of incoming) {
    const i = at.get(entry.name);
    if (i === undefined) {
      at.set(entry.name, entries.length);
      entries.push(entry);
      added++;
    } else {
      // a name given to it here stays
      const { id, savedAt, name: own, source } = entries[i];
      entries[i] = { ...entry, id, savedAt, ...(source ? { name: own, source } : {}) };
      updated++;
    }
  }
  await storeLibrary({ id: into?.id ?? newLibraryId(), name: into?.name ?? name }, entries);
  if (earlier.length) {
    const moved = new Set(earlier.map((e) => e.id));
    await storeArt((await artEntries()).filter((e) => !moved.has(e.id)));
  }
  changed();
  return { added, updated };
}

export const importLbart = (path: string) => importLbartFiles([path]);

const lbartFilter = () => [{ name: t("LightBurn art library"), extensions: ["lbart"] }];

/** Pick a LightBurn art library and add its designs to the art library. */
export async function importLbartDialog() {
  const path = await open({ filters: lbartFilter() });
  if (!path || Array.isArray(path)) return;
  await importLbart(path);
}

/** Pick a folder and add every LightBurn art library in it and the folders inside it. */
export async function importLbartFolder() {
  const dir = await open({ directory: true });
  if (!dir || Array.isArray(dir)) return;
  try {
    const paths = await invoke<string[]>("lbart_files", { dir });
    if (!paths.length) return toast(t("There are no art libraries (.lbart) in that folder."), "error");
    await importLbartFiles(paths);
  } catch (e) {
    toast(String(e), "error");
  }
}
