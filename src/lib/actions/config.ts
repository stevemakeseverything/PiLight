// Preferences ▸ All settings: every setting to one file, and from one (configFile.ts says what's in it; the window that
// asks: ImportSettings.tsx). PiLight restarts to use imported ones, so nothing still open can write the old ones back.
import { invoke } from "@tauri-apps/api/core";
import { ask, open, save } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { forgetLibraries, libraries, newLibraryId, setLibraries } from "../artStore";
import { CONFIG_EXT, FILES, PARTS, configName, makeConfig, readConfig, writesFor, type ConfigFile, type Part } from "../configFile";
import { t } from "../i18n";
import { libraryJson, loadLibrary } from "../library";
import { forgetPhotos, packPhotos, unpackPhotos } from "../materialPhotos";
import type { Prefs } from "../prefs";
import { setState, toast } from "../store";
import type { Units } from "../units";
import { requestRestart } from "./project";

const FILTER = [{ name: "PiLight settings", extensions: [CONFIG_EXT] }];
/** The settings an import replaced, kept so it can be undone */
const BEFORE = "settings-before-import.json";
const words = (e: unknown) => (e instanceof Error ? e.message : String(e));
const storageKeys = () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!);

/** From the Preferences window: what's picked there, saved or not, and the plugins installed. */
export interface Shown { prefs: Prefs; units: Units; plugins: ConfigFile["plugins"] }

/** Everything as it is now. */
async function collect(shown?: Shown): Promise<ConfigFile> {
  const kept: Record<string, string> = Object.fromEntries(storageKeys().map((k) => [k, localStorage.getItem(k) ?? ""]));
  if (shown) Object.assign(kept, { "pilight.prefs": JSON.stringify(shown.prefs), "pilight.units": shown.units });
  const files: Record<string, unknown> = {};
  for (const name of PARTS.flatMap((p) => FILES[p])) {
    const raw = await invoke<string>("appdata_load", { name });
    if (raw.trim()) files[name] = JSON.parse(raw);
  }
  const icons = await Promise.all((await invoke<string[]>("icon_sets_list")).map(async (name): Promise<[string, [string, string][]]> => [name, await invoke("icon_set_read", { name })]));
  return makeConfig({
    saved: new Date().toISOString(),
    app: await import("@tauri-apps/api/app").then((a) => a.getVersion()).catch(() => ""),
    kept, files, icons,
    themes: await invoke("themes_list"),
    materials: await packPhotos((await loadLibrary()).entries),
    plugins: shown?.plugins ?? [],
  });
}

/** The settings in a backup's ZIP. Any ZIP can be dropped on the window, and most aren't one. */
const settingsIn = (path: string) => invoke<string>("backup_settings", { path }).catch((e) => {
  throw String(e).startsWith("Could not open") ? e : new Error(t("That ZIP file isn't a PiLight backup."));
});
const isZip = (path: string) => /\.zip$/i.test(path);

/** Puts a backup's art libraries in place of what's listed here. The files here are left, so that undoing the import
 *  finds them; those copied in get new names so that none of them is written over. */
async function importLibraries(c: ConfigFile) {
  if (!c.libraries) return; // made before libraries had files of their own: those here stay
  let list = c.libraries;
  if (c.from && list.length) {
    if (!isZip(c.from)) throw new Error(t("The art libraries are only in the backup's ZIP file. Import that instead."));
    const renamed = list.map((l) => ({ ...l, id: newLibraryId() }));
    await invoke("backup_libraries", { path: c.from, ids: list.map((l, i) => [l.id, renamed[i].id]) });
    list = renamed;
  }
  await setLibraries(list);
  forgetLibraries();
}

/** Saves every setting to a file the user picks. */
export async function exportSettings(shown: Shown) {
  try {
    const now = new Date();
    const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    // with imported art libraries it's one ZIP holding the settings and them
    const libs = await libraries();
    const name = configName(day);
    const path = await save({
      title: t("Export settings"), defaultPath: libs.length ? name.replace(/\.piconfig$/, ".zip") : name,
      filters: libs.length ? [{ name: t("PiLight backup"), extensions: ["zip"] }] : FILTER,
    });
    if (!path) return;
    const all = await collect(shown);
    if (libs.length) {
      await invoke("backup_write", { path, settings: JSON.stringify({ ...all, libraries: libs }), libraries: libs.map((l) => l.id) });
    } else await api.writeText(path, JSON.stringify(all, null, 1));
    toast(t("Settings exported. On another computer, drop the file on the PiLight window."));
  } catch (e) {
    toast(t("Couldn't export the settings: {e}", { e: words(e) }), "error");
  }
}

/** Opens a settings file (asking for it when no path is given) and shows what's in it; nothing changes until the user says. */
export async function openSettingsFile(given?: string) {
  try {
    const path = given ?? (await open({ multiple: false, title: t("Import Settings"), filters: [{ name: "PiLight settings", extensions: [CONFIG_EXT, "zip"] }] }));
    if (!path || Array.isArray(path)) return;
    setState({ importSettings: { ...readConfig(isZip(path) ? await settingsIn(path) : await api.readText(path)), from: path }, prefsOpen: false });
  } catch (e) {
    toast(words(e), "error");
  }
}

/** Puts these parts in place of what's here and restarts, once jobs and unsaved work are settled. */
export async function importSettings(c: ConfigFile, parts: Part[]) {
  try {
    await requestRestart(async () => {
      // the list of art libraries only: their files stay where they are
      const before = { ...(await collect()), libraries: await libraries() };
      await invoke("appdata_save", { name: BEFORE, json: JSON.stringify(before) });
      const w = writesFor(c, parts, { keys: storageKeys(), prefs: localStorage.getItem("pilight.prefs") });
      // first: a missing library file stops the import before anything else is changed
      if (parts.includes("art")) await importLibraries(c);
      if (parts.includes("materials")) {
        const saves: Promise<unknown>[] = [];
        const entries = unpackPhotos(c.materials, () => {}, saves);
        await Promise.all(saves);
        await invoke("library_save", { json: libraryJson({ version: 1, entries }) });
        forgetPhotos(before.materials.flatMap((e) => e.photos ?? []), entries);
      }
      for (const [name, json] of w.files) await invoke("appdata_save", { name, json });
      if (parts.includes("prefs")) {
        for (const [file, json] of c.themes) await invoke("themes_save", { file, json });
        for (const [name, icons] of c.icons) for (const [id, svg] of icons) await invoke("icon_set_write", { name, id, svg });
      }
      for (const [k, v] of w.keys) if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v);
      // the web view writes its storage to disk a moment later
      await new Promise((r) => setTimeout(r, 1500));
    });
  } catch (e) {
    toast(t("Couldn't import all the settings: {e}", { e: words(e) }), "error");
  }
}

const loadBefore = () => invoke<string>("appdata_load", { name: BEFORE });
export const canUndoImport = () => loadBefore().then((s) => !!s.trim()).catch(() => false);

/** Back to the settings from before the last import (which are kept in turn, so this can be undone too). */
export async function undoImport() {
  try {
    const c = readConfig(await loadBefore());
    const when = isNaN(Date.parse(c.saved)) ? "" : new Date(c.saved).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    const go = await ask(t("PiLight goes back to its settings from before the last import ({when}) and restarts. What you've changed since then is replaced.", { when }), {
      title: t("Undo Last Import…"), kind: "warning", okLabel: t("Undo and restart"), cancelLabel: t("Cancel"),
    });
    if (go) await importSettings(c, [...PARTS]);
  } catch (e) {
    toast(words(e), "error");
  }
}
