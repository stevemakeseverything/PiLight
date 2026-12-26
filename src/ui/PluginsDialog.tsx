// The Plugins window (PLUGINS_KEY in shortcuts.ts opens it; it's on no menu yet): PiLight's list to browse, and the feature plugins installed, each on or off, what it may do and what it last said. One goes in
// after a look at what it asks for: signed by PiLight, or any other after a warning.
import { useEffect, useState } from "react";
import { ask, open as openFile } from "@tauri-apps/plugin-dialog";
import { setState, toast, useStore } from "../lib/store";
import { blockedIn, checkList, elsewhere, fetchListed, forgetDevice, installPlugin, readPluginFile, removePlugin, resumePlugins, setPluginOn, usePlugins, useWith, type Plugin } from "../lib/plugins/host";
import { API } from "../lib/plugins/boot";
import { PERMISSIONS, type Package } from "../lib/plugins/manifest";
import { updateFor, type Listed } from "../lib/plugins/online";
import type { PluginIcon as Icon } from "../lib/plugins/icon";
import { MenuIcon } from "./MenuIcon";
import { Toggle } from "./fields";
import { t } from "../lib/i18n";

/** A plugin's icon (made safe when its package was read); without one, the puzzle piece */
export function PluginIcon({ icon, size = 18 }: { icon: Icon | null | undefined; size?: number }) {
  if (!icon) return <MenuIcon id="tools.plugins" size={size} />;
  return <svg width={size} height={size} viewBox={icon.viewBox} aria-hidden dangerouslySetInnerHTML={{ __html: icon.body }} />;
}

/** What it may do; `had`: what the version there is already may, so anything more is pointed out */
const Can = ({ p, had }: { p: Package; had?: Package }) => (
  <ul className="plugin-can">
    {p.manifest.permissions.length ? p.manifest.permissions.map((x) => <li key={x}>{PERMISSIONS[x]}{had && !had.manifest.permissions.includes(x) && <b className="plugin-new"> {t("New")}</b>}</li>) : <li>{t("Nothing in your design or about your lasers")}</li>}
  </ul>
);
const By = ({ p }: { p: Package }) => (
  <span className="muted-text">{p.manifest.version}{p.manifest.publisher && ` · ${p.manifest.publisher}`} · {p.manifest.id}</span>
);

export function PluginsDialog() {
  const open = useStore((s) => s.pluginsOpen);
  const st = usePlugins(), machines = useStore((s) => s.machines);
  /** the file just picked, before it's agreed to */
  const [pick, setPick] = useState<(Package & { b64: string }) | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [browse, setBrowse] = useState(false);
  const [find, setFind] = useState("");
  /** the listed plugin being fetched */
  const [busy, setBusy] = useState<string | null>(null);
  const [trouble, setTrouble] = useState<string | null>(null);
  const look = () => { setTrouble(null); checkList().catch((e) => setTrouble(e instanceof Error ? e.message : String(e))); };
  useEffect(() => { if (open && browse) look(); }, [open, browse]);
  if (!open) return null;
  const close = () => { setPick(null); setState({ pluginsOpen: false }); };
  const load = async () => {
    const path = await openFile({ multiple: false, filters: [{ name: t("PiLight plugin"), extensions: ["piplugin"] }] });
    if (typeof path !== "string") return;
    try {
      setPick(await readPluginFile(path));
    } catch (e) { toast(e instanceof Error ? e.message : String(e), "error"); }
  };
  const add = async () => {
    try { await installPlugin(pick!, pick!.b64); setPick(null); } catch (e) { toast(e instanceof Error ? e.message : String(e), "error"); }
  };
  /** Fetch a listed one; an update that asks for nothing new goes straight in, anything else is shown first */
  const get = async (e: Listed) => {
    setBusy(e.id);
    try {
      const p = await fetchListed(e), had = st.plugins.find((x) => x.manifest.id === e.id);
      if (had && had.signed !== null && p.manifest.permissions.every((x) => had.manifest.permissions.includes(x))) {
        await installPlugin(p, p.b64, had.on);
        toast(t("{name} is now version {version}.", { name: e.name, version: e.version }));
      } else setPick(p);
    } catch (x) { toast(x instanceof Error ? x.message : String(x), "error"); }
    setBusy(null);
  };
  const remove = async (p: Plugin) => {
    if (await ask(t("Remove {name}?", { name: p.manifest.name }), { title: t("Plugins"), kind: "warning" })) await removePlugin(p.manifest.id);
  };
  const listed = (st.list?.plugins ?? []).filter((e) => `${e.name} ${e.publisher} ${e.description}`.toLowerCase().includes(find.trim().toLowerCase()));
  const old = pick && st.plugins.find((p) => p.manifest.id === pick.manifest.id);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="modal plugins-dialog" role="dialog" aria-label={t("Plugins")}>
        <header>
          <h2>{t("Plugins")}</h2>
          <button className="icon-btn" onClick={close} autoFocus>✕</button>
        </header>
        {!pick && st.hasList && (
          <div className="segmented plugins-tabs">
            <button className={browse ? "" : "on"} onClick={() => setBrowse(false)}>{t("Installed")}</button>
            <button className={browse ? "on" : ""} onClick={() => setBrowse(true)}>{t("Browse")}</button>
          </div>
        )}
        {pick ? (
          <div className="plugins-body">
            <div className="plugin-head">
              <PluginIcon icon={pick.manifest.commands.find((c) => c.icon)?.icon} size={28} />
              <div><b>{pick.manifest.name}</b><By p={pick} /></div>
            </div>
            {pick.manifest.description && <p>{pick.manifest.description}</p>}
            <div>{t("It will be able to:")}</div>
            <Can p={pick} had={old || undefined} />
            <p className="muted-text">{pick.manifest.permissions.includes("network.local")
              ? t("It can't start or move your laser, change speed or power, open files or reach the internet. A device you allow could pass on what it's sent.")
              : t("It can't start or move your laser, change speed or power, open files or go online.")}</p>
            {pick.signed !== null ? <p className="plugin-good">✓ {t("Checked by PiLight")}</p> : <p className="plugin-warn">{t("Nobody has checked this plugin. Install it only if you trust where it came from.")}</p>}
          </div>
        ) : browse && st.hasList ? (
          <div className="plugins-body">
            {trouble && <p className="plugin-warn">{trouble} <button className="btn small" onClick={look}>{t("Try Again")}</button></p>}
            {!st.list && !trouble && <p className="muted-text">{t("Reading the list…")}</p>}
            {st.list && (
              <>
                <input type="search" placeholder={t("Search plugins")} aria-label={t("Search plugins")} value={find} onChange={(e) => setFind(e.target.value)} />
                {!listed.length && <p className="muted-text">{find ? t("No plugin matches.") : t("The list is empty.")}</p>}
                {listed.map((e) => {
                  const had = st.plugins.find((p) => p.manifest.id === e.id), update = had && updateFor(st.list, e.id, had.manifest.version);
                  return (
                    <div key={e.id} className="plugin">
                      <div className="plugin-head">
                        <PluginIcon icon={e.icon} size={28} />
                        <div><b>{e.name}</b><span className="muted-text">{e.version}{e.publisher && ` · ${e.publisher}`}</span></div>
                        {e.api > API ? <span className="muted-text">{t("Needs a newer PiLight")}</span>
                          : had && !update ? <span className="plugin-good">✓ {t("Installed")}</span>
                          : <button className="btn small primary" disabled={busy !== null} onClick={() => get(e)}>{busy === e.id ? t("Fetching…") : update ? t("Update") : t("Install")}</button>}
                      </div>
                      {e.description && <div>{e.description}</div>}
                    </div>
                  );
                })}
              </>
            )}
          </div>
        ) : (
          <div className="plugins-body">
            {st.paused && (
              <div className="plugin-paused">
                <span>{st.paused === "asked" ? t("PiLight started without plugins.") : t("PiLight stopped right after its plugins started last time, so they're off.")}</span>
                <button className="btn small" onClick={resumePlugins}>{t("Turn Them On")}</button>
              </div>
            )}
            {!st.plugins.length && <p className="muted-text">{t("No plugins yet.")}</p>}
            {st.plugins.map((p) => {
              const { id, name, description, commands, version } = p.manifest, block = blockedIn(st, p), update = p.signed !== null ? updateFor(st.list, id, version) : null;
              return (
                <div key={id} className={`plugin ${p.on && !st.paused && !block ? "" : "off"}`}>
                  <div className="plugin-head">
                    <PluginIcon icon={commands.find((c) => c.icon)?.icon} size={28} />
                    <div><b>{name}{p.signed !== null && <span className="plugin-good" title={t("Checked by PiLight")}> ✓</span>}</b><By p={p} /></div>
                    {update && update.api <= API && <button className="btn small primary" disabled={busy !== null} onClick={() => get(update)}>{busy === id ? t("Fetching…") : t("Update to {version}", { version: update.version })}</button>}
                    {!block && <Toggle label={t("On")} value={p.on} onChange={(on) => setPluginOn(id, on)} />}
                    <button className="btn small" onClick={() => setShown(shown === id ? null : id)}>{shown === id ? t("Hide details") : t("Show details")}</button>
                    {!p.included && <button className="btn small" onClick={() => remove(p)}>{t("Remove")}</button>}
                  </div>
                  {description && <div>{description}</div>}
                  {p.included ? <div className="muted-text">{t("Comes with PiLight")}</div> : p.signed === null && <div className="muted-text">{t("Not checked by PiLight")}</div>}
                  {block && <div className="plugin-warn">{t("Turned off by PiLight: {why}", { why: block.why })}</div>}
                  {p.on && !block && elsewhere(p) && <div className="muted-text">{t("Not for this laser")}</div>}
                  {p.only && (
                    <div className="plugin-only">
                      <span className="muted-text">{t("Only with {lasers}", { lasers: machines.filter((m) => p.only!.includes(m.id)).map((m) => m.name).join(", ") || "—" })}</span>
                      <button className="btn small" onClick={() => useWith(id, null)}>{t("Use with All Lasers")}</button>
                    </div>
                  )}
                  {p.ended && <div className="plugin-warn">{t("Stopped: {why}", { why: p.ended })}</div>}
                  {shown === id && (
                    <>
                      <Can p={p} />
                      {p.devices.map((d) => (
                        <div key={d} className="plugin-device">
                          <span>{t("May talk to {device}", { device: d })}</span>
                          <button className="btn small" onClick={() => forgetDevice(id, d)}>{t("Stop Allowing")}</button>
                        </div>
                      ))}
                      <div className="plugin-log">
                        {p.log.length ? p.log.map((l, i) => <div key={i} className={l.kind}>{new Date(l.at).toLocaleTimeString()} {l.text}</div>) : t("It hasn't said anything yet.")}
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
        <footer>
          {!pick && !browse && <button className="btn" onClick={load}>{t("Load from File…")}</button>}
          <span className="spacer" />
          {pick ? (
            <>
              <button className="btn" onClick={() => setPick(null)}>{t("Cancel")}</button>
              <button className="btn primary" onClick={add}>{old ? t("Replace {version}", { version: old.manifest.version }) : t("Install")}</button>
            </>
          ) : (
            <button className="btn primary" onClick={close}>{t("Done")}</button>
          )}
        </footer>
      </div>
    </div>
  );
}
