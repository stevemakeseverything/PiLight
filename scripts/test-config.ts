// Checks the settings file (src/lib/configFile.ts, actions/config.ts; PiLight#264): everything goes from one computer to
// another and back, and nothing that belongs to one computer does. Tauri's calls are stood in for. Run with `npm run test-config`.
let disk: Record<string, string> = {}, pics: Record<string, string> = {}, themes: Record<string, string> = {}, icons: Record<string, Record<string, string>> = {};
let store: Record<string, string> = {}, restarts = 0, failOn = "", out = "";
let zipped: { settings: string; libraries: Record<string, string> } = { settings: "", libraries: {} };
const invoke = async (cmd: string, a: any) => {
  if (failOn && (a?.name === failOn || cmd === failOn)) throw "disk full";
  if (cmd === "plugin:dialog|save") return /\.zip$/.test(a.options.defaultPath) ? "/x.zip" : "/x.piconfig";
  if (cmd === "backup_write") zipped = { settings: a.settings, libraries: Object.fromEntries(a.libraries.map((id: string) => [id, disk[`artlib-${id}.json`]])) };
  if (cmd === "backup_settings") { if (a.path === "/photos.zip") throw "settings.piconfig: specified file not found in archive"; return zipped.settings; }
  if (cmd === "backup_libraries") for (const [old, id] of a.ids) disk[`artlib-${id}.json`] = zipped.libraries[old];
  if (cmd === "plugin:dialog|message") return a.buttons?.OkCancelCustom?.[0] ?? "Yes";
  if (cmd === "plugin:app|version") return "1.4.1";
  if (cmd === "write_text_file") out = a.contents;
  if (cmd === "read_text_file") return out;
  if (cmd === "library_load") return disk["materials.json"] ?? "";
  if (cmd === "library_save") disk["materials.json"] = a.json;
  if (cmd === "appdata_load") return disk[a.name] ?? "";
  if (cmd === "appdata_save") disk[a.name] = a.json;
  if (cmd === "material_photo_save") pics[a.id] = a.b64;
  if (cmd === "material_photo_delete") delete pics[a.id];
  if (cmd === "material_photo_load") { if (!pics[a.id]) throw "gone"; return pics[a.id]; }
  if (cmd === "themes_list") return Object.entries(themes);
  if (cmd === "themes_save") themes[a.file] = a.json;
  if (cmd === "icon_sets_list") return Object.keys(icons);
  if (cmd === "icon_set_read") return Object.entries(icons[a.name]);
  if (cmd === "icon_set_write") (icons[a.name] ??= {})[a.id] = a.svg;
  if (cmd === "restart_app") restarts++;
  return null;
};
const localStorage = {
  getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = String(v); }, removeItem: (k: string) => { delete store[k]; },
  key: (i: number) => Object.keys(store)[i] ?? null, get length() { return Object.keys(store).length; },
};
Object.assign(globalThis, {
  localStorage,
  window: Object.assign(globalThis, {
    localStorage,
    __TAURI_INTERNALS__: { invoke, transformCallback: () => 1, metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } } },
  }),
});
let failed = 0, checks = 0;
const check = (ok: unknown, what: string) => { checks++; if (!ok) { failed++; console.error(`✗ ${what}`); } };
const wrong = (f: () => unknown) => { try { f(); return ""; } catch (e) { return (e as Error).message; } };

(async () => {
  const C = await import("../src/lib/configFile");
  const A = await import("../src/lib/actions/config");
  const { getState } = await import("../src/lib/store");
  const laser = (id: string) => ({ id, name: id, controller: "grbl", motion: "gantry", bedW: 400, bedH: 400, rotary: {} });
  const mat = (id: string, more = {}) => ({ id, name: id, material: "Birch", thickness: 3, operation: "Cut", settings: { mode: "line", speed: 10, powerMax: 50 }, ...more });

  // the computer it's made on
  store = {
    "pilight.prefs": JSON.stringify({ theme: "custom:mine.json", customKeys: { a: "K" }, aiService: "x", aiKeyFor: "https://a", mcpEnabled: true, mcpAllowMotion: true }),
    "pilight.units": "in", "pilight.dock": "{\"d\":1}", "pilight.burnScales.lens.A": "[1,2]", "pilight.scaled.A": "1", "pilight.simMaterials": "[]",
    "pilight.recent": "[\"/private\"]", "pilight.seenWelcome": "1", "pilight.modalSizes": "{}", "other": "x",
  };
  disk = {
    "machines.json": JSON.stringify({ overrides: {}, custom: [laser("A"), laser("B")], mine: ["A", "B"], last: "B" }),
    "camera.json": JSON.stringify({ calibs: { A: { h: [1] } }, device: "cam" }), "artlib.json": JSON.stringify({ version: 1, entries: [{ id: "art" }] }),
    "materials.json": JSON.stringify({ version: 1, entries: [mat("m1", { machineId: "A", favoriteFor: ["A"], photos: [{ id: "p1", note: "good", taken: "" }] })] }),
    "github-token": "SECRET1", "mcp-token": "SECRET2", "registry.json": "{\"k\":\"SECRET3\"}", "xtool-pairing.json": "{\"k\":\"SECRET4\"}", "jobs.json": "{\"k\":\"SECRET5\"}",
  };
  pics = { p1: "/9j/photo" };
  themes = { "mine.json": "{\"name\":\"Mine\"}" };
  icons = { Set: { "file.save": "<svg/>" } };
  await A.exportSettings({ prefs: JSON.parse(store["pilight.prefs"]), units: "in", plugins: [{ id: "a.b", name: "Jigsaw" }] });
  const file = out;
  const c = C.readConfig(file);
  check(!/SECRET|private|https:\/\/a/.test(file), "no tokens, pairing, history, recent files or AI key address in it");
  check(Object.keys(c.kept).sort().join() === "pilight.burnScales.lens.A,pilight.dock,pilight.prefs,pilight.scaled.A,pilight.simMaterials,pilight.units", `what's kept: ${Object.keys(c.kept)}`);
  check(C.PARTS.map((p) => C.countIn(c, p)).join() === "1,2,1,1", "what it says it holds");
  check(c.materials[0].photos![0].data === "/9j/photo" && c.app === "1.4.1", "photos and the version are in it");
  check(c.plugins[0].name === "Jigsaw", "and the names of the plugins");
  check(C.configName("2026-12-29") === "PiLight settings 2026-12-29.piconfig", "its name");
  await A.exportSettings({ prefs: { theme: "moss" } as any, units: "mm", plugins: [] });
  check(JSON.parse(C.readConfig(out).kept["pilight.prefs"]).theme === "moss" && C.readConfig(out).kept["pilight.units"] === "mm", "what's picked in the open Preferences goes in");

  // another computer, with things of its own
  const other = () => {
    store = { "pilight.prefs": JSON.stringify({ theme: "pilight", aiKeyFor: "https://b", mcpEnabled: false }), "pilight.units": "mm", "pilight.toolbars": "T", "pilight.scaled.Z": "1", "pilight.recent": "[\"/mine\"]" };
    disk = { "machines.json": JSON.stringify({ overrides: {}, custom: [laser("Z")], mine: ["Z"] }), "macros.json": "{\"macros\":[]}", "materials.json": JSON.stringify({ version: 1, entries: [mat("z1", { photos: [{ id: "pz", note: "", taken: "" }] })] }), "registry.json": "MINE" };
    pics = { pz: "/9j/z" }; themes = { "his.json": "{}" }; icons = {}; restarts = 0;
  };
  const tick = () => new Promise((r) => setTimeout(r, 20));
  other();
  out = file;
  await A.openSettingsFile("/x.piconfig");
  check(getState().importSettings?.materials.length === 1 && restarts === 0 && !disk["settings-before-import.json"], "opening it only shows it");
  await A.importSettings(c, [...C.PARTS]);
  await tick();
  const prefs = JSON.parse(store["pilight.prefs"]);
  check(restarts === 1 && store["pilight.units"] === "in" && prefs.theme === "custom:mine.json" && prefs.customKeys.a === "K", "preferences and units come over");
  check(prefs.aiKeyFor === "https://b" && prefs.mcpEnabled === false && prefs.mcpAllowMotion === undefined, "a file never lets AI assistants in, or says which address a key is for");
  check(!("pilight.toolbars" in store) && !("pilight.scaled.Z" in store) && store["pilight.recent"] === "[\"/mine\"]", "what the file doesn't have goes; recent files stay");
  check(JSON.parse(disk["machines.json"]).mine.join() === "A,B" && disk["macros.json"] === "" && disk["registry.json"] === "MINE", "devices come over, the plugin list's key stays");
  const e = JSON.parse(disk["materials.json"]).entries;
  check(e.length === 1 && e[0].machineId === "A" && e[0].favoriteFor[0] === "A" && pics[e[0].photos[0].id] === "/9j/photo" && !pics.pz && !e[0].photos[0].data, "the library with its photos; the old photos are gone");
  check(themes["mine.json"] && themes["his.json"] && icons.Set["file.save"], "themes and icons are added to the ones here");

  // and back
  await A.undoImport();
  await tick();
  const back = JSON.parse(disk["materials.json"]).entries;
  check(restarts === 2 && store["pilight.toolbars"] === "T" && store["pilight.scaled.Z"] === "1" && !("pilight.scaled.A" in store) && store["pilight.units"] === "mm", "undo: preferences back");
  check(JSON.parse(disk["machines.json"]).mine.join() === "Z" && disk["macros.json"] === "{\"macros\":[]}" && disk["artlib.json"] === "", "undo: devices and art back");
  check(back[0].id === "z1" && pics[back[0].photos[0].id] === "/9j/z", "undo: the library and its photo back");

  // only a part
  other();
  await A.importSettings(c, ["materials"]);
  check(store["pilight.units"] === "mm" && JSON.parse(disk["machines.json"]).mine.join() === "Z" && JSON.parse(disk["materials.json"]).entries[0].id === "m1", "only the part that was picked");

  // trouble: nothing is replaced unless what's here was kept first
  other();
  failOn = "settings-before-import.json";
  // (the tabs are saved on the way to every restart)
  const now = () => JSON.stringify([store, { ...disk, "autosave.pilight": 0, "plugins-start.json": 0 }, pics]), was = now();
  await A.importSettings(c, [...C.PARTS]);
  check(restarts === 0 && now() === was, "can't keep the old settings: nothing changes");
  failOn = "material_photo_save";
  await A.importSettings(c, ["materials"]);
  check(restarts === 0 && JSON.parse(disk["materials.json"]).entries[0].id === "z1" && pics.pz, "a photo that can't be stored: the old library stays");
  failOn = "";

  // files that aren't right
  check(/can't be read/.test(wrong(() => C.readConfig("{"))) && /isn't a PiLight/.test(wrong(() => C.readConfig("{\"a\":1}"))) && /isn't a PiLight/.test(wrong(() => C.readConfig("null"))), "damaged and other files");
  check(/newer PiLight/.test(wrong(() => C.readConfig("{\"pilightConfig\":2}"))), "from a newer PiLight");
  const odd = C.readConfig(JSON.stringify({
    pilightConfig: 1, kept: { "pilight.recent": "x", "evil": "x", "pilight.units": 3, "pilight.scaled.": "1" }, themes: [["a.txt", "x"], ["b.json", 4], "c"], icons: [["s", [["i", "<svg/>"], 4]], 5],
    files: { "registry.json": {}, "../machines.json": {}, "devices.json": {}, "machines.json": { custom: [laser("ok"), { id: "no" }, null], overrides: { a: 1 } }, "artlib.json": { entries: 3 } },
    materials: [{ id: "x" }, null, mat("fine")], plugins: [{ id: "p", name: "P", more: 1 }, 7],
  }));
  check(!Object.keys(odd.kept).length && Object.keys(odd.files).join() === "machines.json" && !odd.themes.length && odd.icons[0][1].length === 1, "names it doesn't know are left out");
  check((odd.files["machines.json"] as any).custom.length === 1 && odd.materials.length === 1 && JSON.stringify(odd.plugins) === "[{\"id\":\"p\",\"name\":\"P\"}]", "lasers, materials and plugins that can't be right are left out");
  check(C.PARTS.every((p) => !C.countIn(C.readConfig("{\"pilightConfig\":1}"), p)), "an empty one holds nothing");

  // imported art libraries: the backup is a ZIP holding the settings and them
  const S = await import("../src/lib/artStore");
  const index = () => JSON.parse(disk["artlib-index.json"]).libraries as { id: string; name: string }[];
  S.forgetLibraries();
  disk["artlib-index.json"] = JSON.stringify({ version: 1, libraries: [{ id: "lbaaa", name: "Signs", count: 2 }] });
  disk["artlib-lbaaa.json"] = JSON.stringify({ version: 1, entries: [{ id: "s1" }, { id: "s2" }] });
  await A.exportSettings({ prefs: {} as any, units: "mm", plugins: [] });
  const zc = C.readConfig(zipped.settings);
  check(Object.keys(zipped.libraries).join() === "lbaaa" && zc.libraries?.[0].name === "Signs" && C.countIn(zc, "art") >= 2, "the libraries go into the backup");
  S.forgetLibraries();
  disk["artlib-index.json"] = JSON.stringify({ version: 1, libraries: [{ id: "lbmine", name: "Mine", count: 1 }] });
  disk["artlib-lbmine.json"] = JSON.stringify({ version: 1, entries: [{ id: "m" }] });
  (await import("../src/lib/store")).setState({ importSettings: null, toast: null });
  await A.openSettingsFile("/photos.zip");
  check(!getState().importSettings && /PiLight backup/.test(getState().toast?.text ?? ""), "another ZIP dropped on the window: said so, nothing opened");
  await A.openSettingsFile("/x.zip");
  await A.importSettings(getState().importSettings!, ["art"]);
  await tick();
  check(index().length === 1 && index()[0].name === "Signs" && index()[0].id !== "lbaaa" && disk[`artlib-${index()[0].id}.json`] === zipped.libraries.lbaaa, "they come back under new names");
  await A.undoImport();
  await tick();
  check(index()[0].id === "lbmine" && !!disk["artlib-lbmine.json"], "undo: the libraries that were here");
  await A.importSettings(C.readConfig("{\"pilightConfig\":1}"), ["art"]);
  check(index()[0].id === "lbmine", "a settings file from before libraries leaves them");

  console.log(failed ? `${failed} of ${checks} checks failed` : `${checks} checks passed`);
  process.exit(failed ? 1 : 0);
})();
