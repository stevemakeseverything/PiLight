// Starting without plugins: once, when the user asks for it (Help ▸ Start Without Plugins), or because PiLight froze or
// crashed right after the plugins started last time. Kept apart from host.ts, which the closing code can't import.
import { invoke } from "@tauri-apps/api/core";

const FILE = "plugins-start.json";
const keep = (v: object) => invoke("appdata_save", { name: FILE, json: JSON.stringify(v) }).catch(() => {});
/** the plugins started a moment ago, and it isn't sure yet that all is well */
let trying = false;
/** this long without a crash or the user forcing PiLight to quit is long enough */
export const WELL_MS = 10_000;

/** Why the plugins stay off this time: "asked", "trouble", or null (they start) */
export async function whyWithout(): Promise<"asked" | "trouble" | null> {
  try {
    const v = JSON.parse(await invoke<string>("appdata_load", { name: FILE }));
    if (v.skip === true) { await keep({}); return "asked"; }
    // left as it is: they stay off until the user turns them on
    if (v.trying === true) return "trouble";
  } catch { /* nothing kept */ }
  return null;
}
/** The next start is without plugins. */
export const skipNextTime = () => { trying = false; return keep({ skip: true }); };
/** The plugins are about to start. Only a window that shows can tell: a hidden one's timers stand still (screen locked). */
export async function tryPlugins() {
  if (document.hidden) return;
  trying = true;
  document.addEventListener("visibilitychange", () => void pluginsFine(), { once: true });
  setTimeout(() => void pluginsFine(), WELL_MS);
  await keep({ trying: true });
}
/** They run, or PiLight is being closed the ordinary way. */
export async function pluginsFine() {
  if (!trying) return;
  trying = false;
  await keep({});
}
