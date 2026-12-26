// A plugin's window: fields it asked for, with its picture of the result beside them. PiLight draws all of it from plain
// data (lib/plugins/form.ts), so it looks like PiLight's own; the plugin's name is always at the top.
import { useEffect, useState } from "react";
import { getState, useStore } from "../lib/store";
import { t } from "../lib/i18n";
import { usePlugins, type OpenForm } from "../lib/plugins/host";
import { valuesOf, type Stroke, type Value } from "../lib/plugins/form";
import { PluginFields, PluginResult } from "./PluginFields";
import { PluginPicture } from "./PluginPicture";
import { PluginIcon } from "./PluginsDialog";

export function PluginForm() {
  const { form, plugins } = usePlugins();
  if (!form) return null;
  // a new window each time, with the values it starts with
  return <Window key={form.form.title + form.plugin} f={form} icon={plugins.find((p) => p.manifest.id === form.plugin)?.manifest.commands.find((c) => c.icon)?.icon} />;
}

function Window({ f, icon }: { f: OpenForm; icon: Parameters<typeof PluginIcon>[0]["icon"] }) {
  const { form, preview } = f;
  const [v, setV] = useState(() => valuesOf(form.fields));
  const set = (id: string, x: Value) => { const n = { ...v, [id]: x }; setV(n); f.change(n); };
  // it never stays in front of a working laser or another design
  const busy = useStore((s) => !!s.progress?.running || s.framing), tab = useStore((s) => s.tabId);
  const [mine] = useState(() => getState().tabId);
  useEffect(() => { if (busy || tab !== mine) f.close(null); }, [busy, tab]);
  const problem = preview?.problem, painted = form.fields.find((x) => x.type === "brush");
  const [brush, setBrush] = useState({ kind: painted?.options[0].value ?? "", size: painted?.size ?? 0 });
  return (
    <div className="modal-back" onKeyDown={(e) => e.key === "Escape" && f.close(null)}>
      <div className={`modal plugin-form ${f.pictures ? "wide" : ""} ${painted ? "painted" : ""}`} role="dialog" aria-label={form.title}>
        <header>
          <PluginIcon icon={icon} size={22} />
          <h2>{form.title}</h2>
          {f.by && <span className="muted-text">{t("{name} plugin", { name: f.by })}</span>}
          <button className="icon-btn" onClick={() => f.close(null)} autoFocus>✕</button>
        </header>
        <div className="plugin-form-body">
          <div className="plugin-form-fields">
            {form.text && <p>{form.text}</p>}
            <PluginFields fields={form.fields} values={v} set={set} typing={(id, n) => f.change({ ...v, [id]: n })} brush={brush} setBrush={setBrush} />
          </div>
          {f.pictures && (
            <div className="plugin-form-side">
              <div className="plugin-form-picture">
                <PluginPicture p={preview} painting={painted ? { brush, kinds: painted.options.map((o) => o.value), strokes: v[painted.id] as Stroke[], change: (s) => set(painted.id, s) } : null} />
              </div>
              <div className={problem ? "plugin-warn" : "muted-text"}>{problem || preview?.note || "\u00a0"}</div>
              {!!preview?.rows.length && <PluginResult p={{ ...preview, picture: null, image: null, note: "", problem: "" }} />}
            </div>
          )}
        </div>
        <footer>
          <span className="spacer" />
          <button className="btn" onClick={() => f.close(null)}>{t("Cancel")}</button>
          <button className="btn primary" disabled={!!problem} onClick={() => f.close(v)}>{form.ok || t("OK")}</button>
        </footer>
      </div>
    </div>
  );
}
