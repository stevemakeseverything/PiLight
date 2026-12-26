// What plugins are told is happening: worked out by comparing PiLight's state with how it last was, so nothing in the
// rest of the app has to know about plugins. Told afterward: a plugin can react to an event but can't hold it up.
import { onJobEnd } from "../jobLog";
import { getState, subscribeStore, tabState, type AppState } from "../store";
import type { Doc, Machine } from "../types";
import { laserOut } from "./gate";
import { plain } from "./check";

/** `by`: the plugin whose own change this was, which isn't told about it */
type Tell = (name: string, data: unknown, by: string | null) => void;

/** The project's name as the tab shows it: the file's name, never its folder */
export const projectTitle = (s: Pick<AppState, "projectPath" | "projectName">) => plain(s.projectPath?.split(/[\\/]/).pop() ?? s.projectName ?? "", 120) || "Untitled";

interface Seen { doc: Doc; selection: string[]; pageId: string; pages: string; path: string | null; dirty: boolean; output: unknown }
interface Link { connected: boolean; running: boolean; paused: boolean; machine: Machine | null }

const see = (s: ReturnType<typeof getState>): Seen => ({ doc: s.doc, selection: s.selection, pageId: s.pageId, pages: s.pages.map((p) => p.id).join(), path: s.projectPath, dirty: s.dirty, output: s.output });
type LinkState = Pick<AppState, "connected" | "progress" | "paused" | "machine">;
const link = (s: LinkState): Link => ({ connected: s.connected, running: !!s.progress?.running, paused: !!s.paused, machine: s.machine });

const MOST = 2000;
const cut = (l: string[]) => l.slice(0, MOST);
/** What came, changed and went between two lists of things with ids */
export function diff<T extends { id: string }>(was: T[], now: T[]): { added: T[]; changed: T[]; removed: T[] } {
  const a = new Map(was.map((x) => [x.id, x])), b = new Set(now.map((x) => x.id));
  return { added: now.filter((x) => !a.has(x.id)), changed: now.filter((x) => a.has(x.id) && a.get(x.id) !== x), removed: was.filter((x) => !b.has(x.id)) };
}

/** Start watching. `flush(by)`: tell now what has changed since the last time, as `by`'s doing. */
export function watch(told: Tell): { flush(by: string | null): void; stop(): void } {
  let s = getState();
  let tab = s.tabId, tabs = s.tabs, machines = s.machines, units = s.units, seq = s.tabsSeq;
  const seen = new Map<string, Seen>([[tab, see(s)]]);
  const links = new Map<string, Link>(tabs.map((id) => [id, link((id === tab ? s : tabState(id)) ?? s)]));
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** every event says which laser it's about: the one named with it, or the project's in front (the user, 2026-12-26) */
  const tell = (name: string, data: object, by: string | null) => {
    const st = getState();
    told(name, "laser" in data ? data : { ...data, laser: st.machine ? laserOut(st.machine, st.connected) : null }, by);
  };
  const tabsLaser = (id: string) => { const l = links.get(id); return l?.machine ? laserOut(l.machine, l.connected) : null; };

  /** the laser's side: told at once, as a short job could start and end between two looks */
  const lasers = (id: string, st: LinkState) => {
    const was = links.get(id), now = link(st);
    if (was && was.connected === now.connected && was.running === now.running && was.paused === now.paused && was.machine === now.machine) return;
    links.set(id, now);
    if (!was) return;
    const m = now.machine ?? was.machine;
    const laser = m ? laserOut(m, now.connected) : null;
    if (now.connected !== was.connected) tell(now.connected ? "laser.connected" : "laser.disconnected", { tab: id, laser: was.connected && was.machine ? laserOut(was.machine, now.connected) : laser }, null);
    if (now.running && !was.running) tell("job.started", { tab: id, laser, seconds: st.progress?.estimateS ?? null }, null);
    if (now.running && was.running && now.paused !== was.paused) tell(now.paused ? "job.paused" : "job.resumed", { tab: id, laser }, null);
  };

  const flush = (by: string | null) => {
    clearTimeout(timer);
    timer = undefined;
    s = getState();
    if (s.machines !== machines) {
      const d = diff(machines, s.machines);
      machines = s.machines;
      const about = (m: Machine) => { const laser = laserOut(m, s.connected && s.machine?.id === m.id); return { ...laser, laser }; };
      d.added.forEach((m) => tell("laser.added", about(m), null));
      d.changed.forEach((m) => tell("laser.changed", about(m), null));
      d.removed.forEach((m) => tell("laser.removed", { id: m.id, name: plain(m.name, 80), laser: laserOut(m, false) }, null));
    }
    if (s.units !== units) tell("units.changed", { units: (units = s.units) }, null);
    if (s.tabs !== tabs) {
      const was = tabs;
      tabs = s.tabs;
      tabs.filter((t) => !was.includes(t)).forEach((t) => tell("tab.opened", { tab: t, laser: tabsLaser(t) }, null));
      was.filter((t) => !tabs.includes(t)).forEach((t) => { tell("tab.closed", { tab: t, laser: tabsLaser(t) }, null); seen.delete(t); links.delete(t); });
    }
    const now = see(s), old = seen.get(s.tabId);
    seen.set(s.tabId, now);
    if (s.tabId !== tab) tell("tab.activated", { tab: (tab = s.tabId), project: projectTitle(s) }, null);
    // a tab not seen before: what's on it was opened with it
    if (!old) return now.path ? tell("project.opened", { tab, project: projectTitle(s) }, null) : undefined;
    const opened = old.pages !== now.pages && !now.pages.split(",").some((p) => old.pages.split(",").includes(p));
    if (opened) return tell("project.opened", { tab, project: projectTitle(s) }, null);
    if (!now.dirty && now.path && (old.dirty || old.path !== now.path)) tell("project.saved", { tab, project: projectTitle(s) }, null);
    if (now.pageId !== old.pageId) tell("page.changed", { page: plain(s.pages.find((p) => p.id === s.pageId)?.name, 80) }, by);
    else if (now.doc !== old.doc) {
      if (now.doc.layers !== old.doc.layers) {
        const d = diff(old.doc.layers, now.doc.layers);
        for (const k of ["added", "changed", "removed"] as const) d[k].slice(0, 100).forEach((l) => tell(`layer.${k}`, { id: l.id, name: plain(l.name, 80), color: l.color }, by));
      }
      if (now.doc.items !== old.doc.items) {
        const d = diff(old.doc.items, now.doc.items);
        if (d.added.length + d.changed.length + d.removed.length) tell("design.changed", { added: cut(d.added.map((i) => i.id)), changed: cut(d.changed.map((i) => i.id)), removed: cut(d.removed.map((i) => i.id)) }, by);
      }
    }
    if (now.selection !== old.selection && now.selection.join() !== old.selection.join()) tell("selection.changed", { ids: cut(now.selection) }, by);
    if (now.output && now.output !== old.output) {
      const st = s.output!.stats;
      tell("job.prepared", { seconds: Math.round(st.timeS), laser: s.machine ? laserOut(s.machine, s.connected) : null }, null);
    }
  };

  const unStore = subscribeStore(() => {
    const st = getState();
    lasers(st.tabId, st);
    if (st.tabsSeq !== seq) {
      seq = st.tabsSeq;
      for (const id of st.tabs) { const t = id === st.tabId ? null : tabState(id); if (t) lasers(id, t); }
    }
    // grouped: dragging a shape is a few messages a second, not one for every step
    timer ??= setTimeout(() => flush(null), 200);
  });
  const unJobs = onJobEnd((r) => {
    const st = getState(), good = r === "finished" || r === "errors";
    const laser = st.machine ? laserOut(st.machine, st.connected) : null;
    tell(good ? "job.finished" : "job.stopped", { tab: st.tabId, laser, seconds: Math.round(st.progress?.elapsedS ?? 0), ...(good ? { errors: r === "errors" } : {}) }, null);
  });
  return { flush, stop() { clearTimeout(timer); unStore(); unJobs(); } };
}
