import { t } from "./i18n";
import { findLayer, isSubKey, patchSub } from "./subLayers";
import { entryPatch, materialOnAll, withThickness, type JobMaterial } from "./jobMaterial";
import { commit, getState, setState, toast } from "./store";
import { entryId, entryLabel, entryLabelText, isFavorite, loadLibrary, mergeLightBurn, normalizeEntry, saveLibrary, settingsOf, thicknessLabel, type MaterialEntry } from "./library";
import { forgetPhotos, type MaterialPhoto } from "./materialPhotos";
import type { Layer } from "./types";

let loaded = false;

export async function initLibrary() {
  try {
    const library = await loadLibrary();
    loaded = true;
    setState({ library });
  } catch (e) {
    // never overwrite a library we couldn't read
    toast(t("Could not read the material library: {e}. Changes won't be saved until this is fixed.", { e: String(e) }), "error");
  }
}

function setEntries(entries: MaterialEntry[]) {
  const library = { version: 1 as const, entries };
  setState({ library });
  if (loaded) saveLibrary(library, (e) => toast(e, "error"));
}

export const libraryEntries = () => getState().library.entries;

/** Add entries; ones from older files or shares (free-text operation) are brought up to date on the way in. */
export function addEntries(list: (Omit<MaterialEntry, "name"> & { name?: string })[]) {
  setEntries([...libraryEntries(), ...list.map(normalizeEntry)]);
}

/** A LightBurn import: matching settings already in the library are updated, the rest added. */
export function mergeLightBurnEntries(list: (Omit<MaterialEntry, "name"> & { name?: string })[]) {
  const r = mergeLightBurn(libraryEntries(), list.map(normalizeEntry));
  setEntries(r.entries);
  if (Object.keys(r.replaced).length) {
    const doc = getState().doc;
    const relink = (m?: { entryId: string; label: string }) => {
      const to = m && r.replaced[m.entryId];
      if (!to) return m;
      const e = r.entries.find((x) => x.id === to);
      return e ? { entryId: e.id, label: entryLabel(e) } : undefined;
    };
    if (doc.layers.some((l) => (l.material && r.replaced[l.material.entryId]) || l.subs?.some((s) => s.material && r.replaced[s.material.entryId])))
      commit({
        ...doc,
        layers: doc.layers.map((l) => ({
          ...l,
          material: relink(l.material),
          ...(l.subs ? { subs: l.subs.map((s) => ({ ...s, material: relink(s.material) })) } : {}),
        })),
      });
  }
  return r;
}

export function updateEntry(id: string, patch: Partial<MaterialEntry>) {
  const now = new Date().toISOString();
  setEntries(libraryEntries().map((e) => (e.id === id ? { ...e, ...patch, updated: now } : e)));
}

// photos don't count as an edit of the setting
const patchPhotos = (id: string, f: (l: MaterialPhoto[]) => MaterialPhoto[]) =>
  setEntries(libraryEntries().map((e) => (e.id === id ? { ...e, photos: f(e.photos ?? []) } : e)));
export const addPhotos = (id: string, list: MaterialPhoto[]) => patchPhotos(id, (l) => [...l, ...list]);
export const updatePhoto = (id: string, photo: string, patch: Pick<MaterialPhoto, "note">) => patchPhotos(id, (l) => l.map((p) => (p.id === photo ? { ...p, ...patch } : p)));
export function deletePhoto(id: string, photo: string) {
  const gone = libraryEntries().find((e) => e.id === id)?.photos?.filter((p) => p.id === photo);
  patchPhotos(id, (l) => l.filter((p) => p.id !== photo));
  if (loaded) forgetPhotos(gone, libraryEntries());
}

/** Star / unstar an entry for the selected machine (doesn't count as an edit). */
export function toggleFavorite(id: string) {
  const m = getState().machine;
  if (!m) return toast(t("Pick a machine first: favorites are kept per laser."), "error");
  setEntries(
    libraryEntries().map((e) => {
      if (e.id !== id) return e;
      const set = new Set(e.favoriteFor ?? []);
      if (isFavorite(e, m.id)) set.delete(m.id);
      else set.add(m.id);
      return { ...e, favoriteFor: [...set] };
    }),
  );
}

/** What each delete took, the last one at the end, until the library is closed: the list before it, and the layers' links to it. */
let deleted: { before: MaterialEntry[]; gone: MaterialEntry[]; links: Map<string, NonNullable<Layer["material"]>> }[] = [];

/** Every layer and sub-layer of the open design, its material link changed. */
const relinked = (layers: Layer[], f: (l: { id: string; material?: Layer["material"] }) => Layer["material"]) =>
  layers.map((l) => ({ ...l, material: f(l), ...(l.subs ? { subs: l.subs.map((s) => ({ ...s, material: f(s) })) } : {}) }));

/** Delete these settings. `undoDelete` brings them back until `forgetDeleted`, which deletes their photos too. */
export function deleteEntries(ids: string[]) {
  const set = new Set(ids), before = libraryEntries(), gone = before.filter((e) => set.has(e.id));
  if (!gone.length) return;
  setEntries(before.filter((e) => !set.has(e.id)));
  // unlink layers that pointed at them
  const { doc } = getState(), links = new Map<string, NonNullable<Layer["material"]>>();
  const layers = relinked(doc.layers, (l) => {
    if (!l.material || !set.has(l.material.entryId)) return l.material;
    links.set(l.id, l.material);
    return undefined;
  });
  if (links.size) commit({ ...doc, layers });
  deleted.push({ before, gone, links });
}

/** Bring back what the last delete took. True if there's one before it to undo too. */
export function undoDelete(): boolean {
  const last = deleted.pop();
  if (!last) return false;
  const { before, gone, links } = last;
  const back = new Set(gone.map((e) => e.id)), now = new Map(libraryEntries().map((e) => [e.id, e])), had = new Set(before.map((e) => e.id));
  // where they were, among what's there now
  setEntries([...before.filter((e) => back.has(e.id) || now.has(e.id)).map((e) => now.get(e.id) ?? e), ...[...now.values()].filter((e) => !had.has(e.id))]);
  const { doc } = getState();
  let any = false;
  const layers = relinked(doc.layers, (l) => {
    const link = l.material ?? links.get(l.id);
    any ||= link !== l.material;
    return link;
  });
  if (any) commit({ ...doc, layers });
  return deleted.length > 0;
}

/** The deletes can't be undone any more: their photos go too. */
export function forgetDeleted() {
  // (a library that couldn't be read isn't saved either: its photos stay)
  if (loaded) forgetPhotos(deleted.flatMap((d) => d.gone).flatMap((e) => e.photos ?? []), libraryEntries());
  deleted = [];
}

export function duplicateEntry(id: string) {
  const e = libraryEntries().find((x) => x.id === id);
  if (!e) return;
  const now = new Date().toISOString();
  // without the photos: they show what the original did
  addEntries([{ ...e, id: entryId(), name: e.name ? `${e.name} (copy)` : "Copy", tested: false, favoriteFor: [], photos: undefined, created: now, updated: now }]);
}

/** Copy an entry's settings onto a layer (and remember the link). */
export function applyEntry(layerId: string, e: MaterialEntry) {
  const doc = getState().doc;
  const m = getState().machine;
  const isStarter = e.id.startsWith("starter-");
  const patch = entryPatch(e);
  commit({
    ...doc,
    layers: isSubKey(layerId) ? patchSub(doc.layers, layerId, patch) : doc.layers.map((l) => (l.id === layerId ? { ...l, ...patch } : l)),
  });
  if (!isStarter && e.machineId && m && e.machineId !== m.id)
    toast(t("Applied “{v}” — note it was tuned on {machineName}, not this machine.", { v: String(entryLabelText(e)), machineName: String(e.machineName) }));
}

export const materialLabel = (m: JobMaterial, units: "mm" | "in" = "mm") => `${m.name}${m.thickness != null ? ` · ${thicknessLabel(m.thickness, units)}` : ""}`;

/** Pick the design's material: every layer gets its setting for that type of layer, in one Undo step (jobMaterial.ts). None takes
 *  the choice off and leaves the layers as they are. `first`: use this setting for the layers it fits. */
export function setJobMaterial(pick: JobMaterial | undefined, first?: string) {
  const { doc, library, machine, units } = getState();
  if (!pick) return commit({ ...doc, material: undefined });
  const { mat, several } = withThickness(pick, doc.material, library.entries, machine);
  const r = materialOnAll(doc.layers, mat, library.entries, machine, first);
  commit({ ...doc, layers: r.layers, material: { name: mat.name, thickness: mat.thickness } });
  const material = materialLabel(mat, units);
  toast(r.missing.length && several ? t("“{material}” has settings for several thicknesses: pick yours in the list above the layers to set the rest.", { material }) : r.missing.length ? t("“{material}” has no setting that fits these layers, so they keep their own: {layers}.", { material, layers: r.missing.join(", ") }) : t("Set every layer for “{material}”.", { material }));
}

/** Save a layer's current settings as a new library entry. */
export function saveLayerAsEntry(layerId: string, meta: { material: string; thickness: number | null; name: string; notes: string }) {
  const l = findLayer(getState().doc.layers, layerId);
  const m = getState().machine;
  if (!l) return;
  const now = new Date().toISOString();
  const e: MaterialEntry = {
    id: entryId(),
    ...meta,
    ...(l.mode === "line" ? { cut: !!l.cut } : {}),
    // saved from a layer the user worked out (the Tested switch is gone, 2026-12-08; the setup checklist still counts these)
    tested: true,
    machineId: m?.id ?? "",
    machineName: m?.name ?? "",
    settings: settingsOf(l, m),
    // not a favorite until its star is clicked (the user, 2026-12-07; it used to be starred straight away)
    favoriteFor: [],
    source: "user",
    created: now,
    updated: now,
  };
  addEntries([e]);
  const doc = getState().doc;
  const link = { material: { entryId: e.id, label: entryLabel(e) } };
  commit({ ...doc, layers: isSubKey(layerId) ? patchSub(doc.layers, layerId, link) : doc.layers.map((x) => (x.id === layerId ? { ...x, ...link } : x)) });
  toast(t("Saved “{v}” to the material library.", { v: String(entryLabelText(e)) }));
}

/** "No setting" on a layer's row: fill the gap with the layer's settings, saved under the design's material (the user, 2026-12-30). */
export function saveForJobMaterial(layerId: string) {
  const { doc } = getState(), l = findLayer(doc.layers, layerId), mat = doc.material;
  if (l && mat) saveLayerAsEntry(layerId, { material: mat.name, thickness: l.mode === "line" ? mat.thickness : null, name: "", notes: "" });
}

/** Overwrite an entry with a layer's (tweaked) settings. */
export function updateEntryFromLayer(entryId: string, layerId: string) {
  const l = findLayer(getState().doc.layers, layerId);
  if (!l) return;
  updateEntry(entryId, { settings: settingsOf(l, getState().machine), cut: l.mode === "line" ? !!l.cut : undefined });
  toast(t("Library entry updated with this layer's settings."));
}
