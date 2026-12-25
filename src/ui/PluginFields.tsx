// The fields, pictures and results plugins ask for, drawn by PiLight from plain data (lib/plugins/form.ts): in a plugin's
// window, its panels and a layer's settings.
import { useStore } from "../lib/store";
import type { Field, Picture, Preview, Value, Values } from "../lib/plugins/form";
import { displayDigits, toDisplay, unitLabel } from "../lib/units";
import { Num, Select, Toggle } from "./fields";

interface Props { fields: Field[]; values: Values; set: (id: string, v: Value) => void; /** a number still being typed */ typing?: (id: string, v: Value) => void; press?: (id: string, label: string) => void }

export const PluginFields = ({ fields, values, set, typing, press }: Props) => (
  <div className="plugin-fields">
    {fields.map((x, i) => (
      <div key={i} className={x.type === "number" || x.type === "color" || x.type === "button" ? "half" : undefined}>
        {x.type === "note" ? <p className="muted-text">{x.text}</p>
          : x.type === "button" ? <button className="btn small" title={x.hint || undefined} onClick={() => press?.(x.id, x.label)}>{x.label}</button>
          : <One f={x} value={values[x.id]} set={(v) => set(x.id, v)} typing={typing && ((v) => typing(x.id, v))} />}
      </div>
    ))}
  </div>
);

function One({ f, value, set, typing }: { f: Exclude<Field, { type: "note" | "button" }>; value: Value; set: (v: Value) => void; typing?: (v: Value) => void }) {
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
