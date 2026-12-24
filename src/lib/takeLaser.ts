// One laser connects in one tab only (the user, 2026-12-07). Pressing Connect in another tab brings the connection
// there, instead of refusing it: projects open in tabs of their own with the same laser, so the tab that has it is
// easily missed (PiLight#187).
import { api } from "./api";
import { t } from "./i18n";
import { designName } from "./projectName";
import { getState, inTab, setState, tabState, type ConnKind } from "./store";
import type { Machine } from "./types";

/** What of a tab's state is about its connection, and goes with it to another tab. */
const CONNECTION = ["connected", "connKind", "address", "status", "session", "laserModel", "simSpeed"] as const;

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The tab in the back connected to this laser: the same one on the list, or anything at the same port or address
 *  (as Rust's `in_use`). */
function tabWith(kind: ConnKind, address: string, m: Machine): string | undefined {
  const front = getState().tabId;
  return getState().tabs.find((id) => {
    const ts = id === front ? undefined : tabState(id);
    return !!ts?.connected && (ts.machine?.id === m.id || (kind !== "virtual" && ts.connKind === kind && sameAddress(ts.address, address)));
  });
}

/** Take the laser from the tab that has it. True: its connection is now this tab's, as it was (nothing restarts, so
 *  the laser keeps its position). False: connect as usual; if another tab had it another way (a simulation, say), that
 *  connection has ended. Throws, saying which tab, while a job or a series is running there. */
export async function takeLaser(kind: ConnKind, address: string, m: Machine): Promise<boolean> {
  const id = tabWith(kind, address, m);
  const ts = id && tabState(id);
  if (!id || !ts) return false;
  if (ts.progress?.running || ts.upload || ts.framing || ts.measuring || ts.series.kind !== "idle")
    throw new Error(t("The laser is busy in the tab “{file}”. Stop or finish the job there first.", { file: designName(ts) ?? t("Untitled") }));
  const same = ts.machine?.id === m.id && ts.connKind === kind && sameAddress(ts.address, address);
  const theirs = Object.fromEntries(CONNECTION.map((k) => [k, ts[k]]));
  // off there first, so its closing isn't taken for a lost connection
  inTab(id, () => setState({ connected: false, status: null, session: 0, laserModel: "" }));
  if (same) {
    setState({ ...theirs, progress: null });
    return true;
  }
  await api.disconnect(ts.session).catch(() => {});
  return false;
}
