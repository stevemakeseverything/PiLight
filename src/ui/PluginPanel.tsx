// Plugins' panels on the right, and their settings in a layer's settings. PiLight draws both from plain data.
import { useEffect } from "react";
import { useDock, type PaneId } from "../lib/dock";
import { t } from "../lib/i18n";
import { closePanel, layerHere, layerPlugins, openPanel, paneOf, panelValues, pressPanel, setPanelValues, usePlugins } from "../lib/plugins/host";
import { valuesOf } from "../lib/plugins/form";
import { layerType, pluginSettings } from "../lib/plugins/layerShapes";
import type { Layer } from "../lib/types";
import { Toggle } from "./fields";
import { PluginFields, PluginResult } from "./PluginFields";

export function PluginPanel({ id }: { id: PaneId }) {
  const s = usePlugins(), d = useDock(), at = paneOf(s, id);
  const plugin = at?.p.manifest.id ?? "", panel = at?.spec.id ?? "", stamp = at?.p.stamp, running = at?.p.running;
  // only while it's in view: a plugin isn't started for a tab behind another one
  const showing = d.top.active === id || d.bottom.active === id || d.floating.some((f) => f.id === id);
  useEffect(() => {
    if (!plugin || !showing) return;
    openPanel(plugin, panel);
    return () => closePanel(plugin, panel);
  }, [plugin, panel, stamp, running, showing]);
  if (!at) return null;
  const values = panelValues(at.p, panel), view = at.p.views[panel];
  return (
    <div className="plugin-panel">
      {!!at.spec.fields.length && <PluginFields fields={at.spec.fields} values={values} set={(f, v) => setPanelValues(plugin, panel, { ...values, [f]: v })} press={(b, label) => pressPanel(plugin, panel, b, label)} />}
      {at.p.ended ? (
        <>
          <div className="plugin-warn">{t("{name} was stopped. {why}", { name: at.p.manifest.name, why: at.p.ended })}</div>
          <button className="btn small" onClick={() => openPanel(plugin, panel, true)}>{t("Start it again")}</button>
        </>
      ) : view && <PluginResult p={view} />}
      <div className="muted-text by">{t("{name} plugin", { name: at.p.manifest.name })}</div>
    </div>
  );
}

export function LayerPlugins({ layer, up }: { layer: Layer; up: (p: Partial<Layer>) => void }) {
  usePlugins();
  const type = layerType(layer), saved = pluginSettings(layer), here = layerPlugins();
  if (!type) return null;
  const put = (id: string, name: string, on: boolean, values: unknown) => up({ plugins: { ...Object.fromEntries(saved.map((x) => [x.id, { on: x.on, name: x.name, values: (x.values ?? {}) as Record<string, number> }])), [id]: { on, name, values: values as Record<string, number> } } });
  return (
    <>
      {here.filter((p) => p.manifest.layer!.types.includes(type) && (layerHere(p) || saved.some((x) => x.on && x.id === p.manifest.id))).map((p) => {
        const { id, name, layer: spec } = p.manifest, s = saved.find((x) => x.id === id), values = valuesOf(spec!.fields, s?.values);
        return (
          <div key={id} className="layer-plugin">
            <Toggle label={spec!.title} value={!!s?.on} onChange={(on) => put(id, name, on, values)} />
            {!layerHere(p) && <div className="plugin-warn">{t("Not for this laser")}</div>}
            {s?.on && <PluginFields fields={spec!.fields} values={values} set={(f, v) => put(id, name, true, { ...values, [f]: v })} />}
            <div className="muted-text by">{t("{name} plugin", { name })}</div>
          </div>
        );
      })}
      {/* a project from someone who has a plugin this PiLight doesn't */}
      {saved.filter((s) => s.on && !here.some((p) => p.manifest.id === s.id)).map((s) => (
        <div key={s.id} className="layer-plugin">
          <div className="plugin-warn">{t("This layer uses the plugin {name}, which isn't installed or is off. The job can't start without it.", { name: s.name })}</div>
          <button className="btn small" onClick={() => put(s.id, s.name, false, s.values ?? {})}>{t("Go on without it")}</button>
        </div>
      ))}
    </>
  );
}
