// The art library: saved artwork to insert again.
import { t } from "../i18n";
import { workArea } from "../workArea";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { translate, unionBox } from "../geom";
import { commit, getState, makeLayer, newId, setState, toast } from "../store";
import { categoryFor, filed, moveCategory, normalize, placeEntry, type ArtEntry } from "../artLibrary";
import { parseLbart, unpackLbart } from "../lbart";
import { parseLbrn } from "../lbrn";
import { lightBurnPieces } from "./lightburn";
import { withGroups } from "./arrange";
import { takeOut } from "../groups";
import { cacheImage, imageCache } from "./importing";
import { picturesOf } from "../plugins/made";

// ---------------------------------------------------------------- art library

let artCache: ArtEntry[] | null = null;
const artListeners = new Set<() => void>();
export function onArt(f: () => void) {
  artListeners.add(f);
  return () => void artListeners.delete(f);
}
export async function artEntries(): Promise<ArtEntry[]> {
  if (artCache) return artCache;
  try {
    const raw = await invoke<string>("appdata_load", { name: "artlib.json" });
    const v = raw.trim() ? JSON.parse(raw) : {};
    artCache = Array.isArray(v.entries) ? v.entries : [];
  } catch {
    artCache = [];
  }
  return artCache!;
}
async function storeArt(entries: ArtEntry[]) {
  artCache = entries;
  artListeners.forEach((f) => f());
  await invoke("appdata_save", { name: "artlib.json", json: JSON.stringify({ version: 1, entries }) }).catch((e) => toast(t("Couldn't save the art library: {e}", { e: String(e) }), "error"));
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
  await storeArt([filed(entry, categoryFor(all, category)), ...all]);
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

/** A LightBurn art library (.lbart): each design goes into PiLight's art library, filed under the file's name.
 *  Importing the same file again updates a design of that name in that category. */
export async function importLbart(path: string) {
  const name = path.split(/[\\/]/).pop() || path;
  const category = name.replace(/\.lbart$/i, "") || name;
  try {
    const lib = await parseLbart(bytesIn(await api.readB64(path)));
    if (!lib.length) return toast(t("No artwork found in that file."), "error");
    const all = [...(await artEntries())];
    let added = 0, updated = 0, skipped = 0;
    for (const piece of lib) {
      const art = await artOf(piece.xml);
      if (!art) { skipped++; continue; }
      const entry: ArtEntry = { id: `a${Date.now().toString(36)}${added + updated}`, name: piece.name, items: [], layers: [], images: {}, width: art.width, height: art.height, savedAt: Date.now(), lightburn: { xml: base64(piece.packed), png: base64(piece.png) } };
      const filedEntry = filed(entry, categoryFor(all, category));
      const i = all.findIndex((e) => e.name === filedEntry.name && e.category === filedEntry.category);
      if (i >= 0) {
        all[i] = { ...filedEntry, id: all[i].id, savedAt: all[i].savedAt };
        updated++;
      } else {
        all.unshift(filedEntry);
        added++;
      }
    }
    if (!added && !updated) return toast(t("No artwork found in that file."), "error");
    await storeArt(all);
    setState({ artLibraryOpen: true });
    toast(t("Imported {added} design{s} from {name}, updated {updated}.", { added: String(added), s: added === 1 ? "" : "s", name, updated: String(updated) }) + (skipped ? " " + t("({skipped} skipped)", { skipped: String(skipped) }) : ""));
  } catch (e) {
    toast(t("Could not import {v}: {v2}", { v: String(name), v2: String(e instanceof Error ? e.message : e) }), "error");
  }
}

/** Pick a LightBurn art library and add its designs to the art library. */
export async function importLbartDialog() {
  const path = await open({ filters: [{ name: t("LightBurn art library"), extensions: ["lbart"] }] });
  if (!path || Array.isArray(path)) return;
  await importLbart(path);
}
