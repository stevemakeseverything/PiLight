// The fields, pictures and results plugins ask for, drawn by PiLight from plain data (lib/plugins/form.ts): in a plugin's
// window, its panels and a layer's settings.
import { useStore } from "../lib/store";
import { BRUSH, type Field, type Picture, type Preview, type Stroke, type Value, type Values } from "../lib/plugins/form";
import { t } from "../lib/i18n";
import type { Brush } from "./PluginPicture";
import { displayDigits, toDisplay, unitLabel } from "../lib/units";
import { Num, Select, Toggle } from "./fields";

interface Props { fields: Field[]; values: Values; set: (id: string, v: Value) => void; /** a number still being typed */ typing?: (id: string, v: Value) => void; press?: (id: string, label: string) => void; /** what the user paints with, in a window with a brush */ brush?: Brush; setBrush?: (b: Brush) => void }

export const PluginFields = ({ fields, values, set, typing, press, brush, setBrush }: Props) => (
  <div className="plugin-fields">
    {fields.map((x, i) => (
      <div key={i} className={x.type === "number" || x.type === "color" || x.type === "button" ? "half" : undefined}>
        {x.type === "note" ? <p className="muted-text">{x.text}</p>
          : x.type === "button" ? <button className="btn small" title={x.hint || undefined} onClick={() => press?.(x.id, x.label)}>{x.label}</button>
          : x.type === "brush" ? <Paint f={x} strokes={values[x.id] as Stroke[]} set={(v) => set(x.id, v)} brush={brush!} setBrush={setBrush!} />
          : <One f={x} value={values[x.id]} set={(v) => set(x.id, v)} typing={typing && ((v) => typing(x.id, v))} />}
      </div>
    ))}
  </div>
);

/** Which brush, how wide, and taking strokes back; the painting itself is on the picture */
function Paint({ f, strokes, set, brush, setBrush }: { f: Field & { type: "brush" }; strokes: Stroke[]; set: (v: Stroke[]) => void; brush: Brush; setBrush: (b: Brush) => void }) {
  return (
    <div className="field plugin-brush" title={f.hint || undefined}>
      <span className="field-label">{f.label}</span>
      <div className="row">
        {f.options.map((o) => <button key={o.value} className={`btn small ${brush.kind === o.value ? "primary" : ""}`} aria-pressed={brush.kind === o.value} onClick={() => setBrush({ ...brush, kind: o.value })}>{o.label}</button>)}
      </div>
      <label className="field">
        <span className="field-label">{t("Brush size")}</span>
        <input type="range" min={BRUSH.min} max={BRUSH.max / 2} value={brush.size} onChange={(e) => setBrush({ ...brush, size: +e.target.value })} />
      </label>
      <div className="row">
        <button className="btn small" disabled={!strokes.length} onClick={() => set(strokes.slice(0, -1))}>{t("Undo stroke")}</button>
        <button className="btn small" disabled={!strokes.length} onClick={() => set([])}>{t("Clear strokes")}</button>
      </div>
    </div>
  );
}

function One({ f, value, set, typing }: { f: Exclude<Field, { type: "note" | "button" | "brush" }>; value: Value; set: (v: Value) => void; typing?: (v: Value) => void }) {
  const u = useStore((s) => s.units), hint = f.hint || undefined;
  if (f.type === "number") {
    const fit = (n: number) => (f.whole ? Math.round(n) : n);
    return <Num label={f.label} hint={hint} unit={f.unit || undefined} value={value as number} min={f.min} max={f.max} step={f.step} onChange={(n) => set(fit(n))} onTyping={typing && ((n) => typing(fit(n)))} />;
  }
  if (f.type === "slider") {
    const n = value as number, shown = f.unit === "mm" ? +toDisplay(n, "mm", u).toFixed(displayDigits("mm", u)) : +n.toFixed(3);
    return (
      <label className="field" title={hint}>
        <span className="field-label">{f.label} <b>{shown}{f.unit && ` ${unitLabel(f.unit, u)}`}</b></span>
        <input type="range" min={f.min} max={f.max} step={f.step} value={n} onChange={(e) => set(+e.target.value)} />
      </label>
    );
  }
  if (f.type === "check") return <Toggle label={f.label} hint={hint} value={value as boolean} onChange={set} />;
  if (f.type === "choice") return <Select label={f.label} hint={hint} value={value as string} options={f.options.map((o) => [o.value, o.label])} onChange={set} />;
  return (
    <label className="field" title={hint}>
      <span className="field-label">{f.label}</span>
      {f.type === "text" ? <span className="field-input"><input type="text" maxLength={f.most} value={value as string} onChange={(e) => set(e.target.value)} /></span>
        : <input type="color" value={value as string} onChange={(e) => set(e.target.value)} />}
    </label>
  );
}

export const Pic = ({ p }: { p: Picture }) => {
  const m = Math.max(p.width, p.height) * 0.02;
  return (
    <svg viewBox={`${-m} ${-m} ${p.width + 2 * m} ${p.height + 2 * m}`} aria-hidden>
      {p.shapes.map((s, i) => <path key={i} d={s.d} className={s.look} />)}
    </svg>
  );
};

/** What a plugin says of a panel's values: its picture, results and a line of text */
export const PluginResult = ({ p }: { p: Preview }) => (
  <>
    {p.picture && <div className="plugin-form-picture"><Pic p={p.picture} /></div>}
    {!!p.rows.length && <dl className="plugin-rows">{p.rows.map(([a, b], i) => <div key={i}><dt>{a}</dt><dd>{b}</dd></div>)}</dl>}
    {(p.problem || p.note) && <div className={p.problem ? "plugin-warn" : "muted-text"}>{p.problem || p.note}</div>}
  </>
);
