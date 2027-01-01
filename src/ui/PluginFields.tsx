// The fields, pictures and results plugins ask for, drawn by PiLight from plain data (lib/plugins/form.ts): in a plugin's
// window, its panels and a layer's settings.
import { useState } from "react";
import { usePrefs } from "../lib/prefs";
import { toast, useStore } from "../lib/store";
import { BRUSH, showing, zoomed, type Field, type Picked, type Picture, type Placed, type Preview, type Stroke, type Value, type Values, type View, type Words } from "../lib/plugins/form";
import { t } from "../lib/i18n";
import { PluginPicture, type Brush } from "./PluginPicture";
import { displayDigits, toDisplay, unitLabel } from "../lib/units";
import { Num, Select, Toggle } from "./fields";
import { FontPicker } from "./FontPicker";

/** other ends of the same kinds of files: not said twice */
const SHORT: Record<string, string> = { stp: "step", igs: "iges", jpeg: "jpg" };

interface Props { fields: Field[]; values: Values; set: (id: string, v: Value) => void; /** a number still being typed */ typing?: (id: string, v: Value) => void; press?: (id: string, label: string) => void; /** buttons that are off */ off?: string[]; /** a password was typed, or taken out ("") */ password?: (id: string, text: string) => void; /** what the user paints with, in a window with a brush */ brush?: Brush; setBrush?: (b: Brush) => void ; /** windows: the user picks a file for a field */ pick?: (id: string) => Promise<Picked | null>; /** the size that fits, for each place's Fit button */ fit?: (id: string) => number | null }

export const PluginFields = ({ fields, values, set, typing, press, off, password, brush, setBrush, pick, fit }: Props) => (
  <div className="plugin-fields">
    {fields.map((x, i) => showing(x, values) && (
      <div key={i} className={x.type === "number" || x.type === "color" || x.type === "button" ? "half" : undefined}>
        {x.type === "note" ? <Note f={x} values={values} />
          : x.type === "button" ? <button className="btn small" title={x.hint || undefined} disabled={off?.includes(x.id)} onClick={() => press?.(x.id, x.label)}>{x.label}</button>
          : x.type === "password" ? <Password f={x} there={values[x.id] === true} set={(v) => password?.(x.id, v)} />
          : x.type === "brush" ? <Paint f={x} strokes={values[x.id] as Stroke[]} set={(v) => set(x.id, v)} brush={brush!} setBrush={setBrush!} />
          : x.type === "view" ? <Look f={x} v={values[x.id] as View} set={(v) => set(x.id, v)} />
          : x.type === "file" ? <FileField f={x} v={values[x.id] as Picked | null} set={(v) => set(x.id, v)} pick={pick!} />
          : x.type === "place" ? <Place f={x} v={values[x.id] as Placed} set={(v) => set(x.id, v)} fit={fit?.(x.id) ?? null} />
          : x.type === "font" ? <Font f={x} v={values[x.id] as string} set={(v) => set(x.id, v)} />
          : x.type === "colors" ? <Swatches f={x} off={values[x.id] as string[]} set={(v) => set(x.id, v)} />
          : <One f={x} value={values[x.id]} set={(v) => set(x.id, v)} typing={typing && ((v) => typing(x.id, v))} />}
      </div>
    ))}
  </div>
);

/** Words between the fields, with a heading and numbered steps if it has them */
const Note = ({ f, values }: { f: Field & { type: "note" }; values: Values }) => {
  const steps = f.steps.filter((x) => showing(x, values));
  return (
    <div className="plugin-note">
      {f.title && <h3>{f.title}</h3>}
      {f.text && <p className="muted-text">{f.text}</p>}
      {steps.length > 0 && <ol>{steps.map((x) => <li key={x.text}>{x.text}</li>)}</ol>}
    </div>
  );
};

/** A password goes to PiLight when it's finished, and isn't shown again */
function Password({ f, there, set }: { f: Field & { type: "password" }; there: boolean; set: (v: string) => void }) {
  const [text, setText] = useState(""), done = () => { if (text) { set(text); setText(""); } };
  return (
    <label className="field" title={f.hint || undefined}>
      <span className="field-label">{f.label}</span>
      <span className="plugin-password">
        <span className="field-input"><input type="password" autoComplete="new-password" maxLength={500} placeholder={there ? t("Saved. Type a new one to change it.") : ""} value={text} onChange={(e) => setText(e.target.value)} onBlur={done} onKeyDown={(e) => { if (e.key === "Enter") done(); }} /></span>
        {there && <button className="btn small" onClick={(e) => { e.preventDefault(); setText(""); set(""); }}>{t("Remove")}</button>}
      </span>
    </label>
  );
}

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

/** Colors to click on and off */
function Swatches({ f, off, set }: { f: Field & { type: "colors" }; off: string[]; set: (v: string[]) => void }) {
  return (
    <div className="field" title={f.hint || undefined}>
      <span className="field-label">{f.label}</span>
      <div className="plugin-swatches" role="group" aria-label={f.label}>
        {f.options.map((o) => {
          const on = !off.includes(o.value);
          return (
            <button key={o.value} className={`plugin-swatch ${on ? "" : "off"}`} role="checkbox" aria-checked={on} title={o.label} onClick={() => set(on ? [...off, o.value] : off.filter((x) => x !== o.value))}>
              <span className="plugin-swatch-color" style={{ background: o.color }} aria-hidden />
              <span>{o.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** A file: which one, and choosing another; one dropped on the window comes here too (PluginForm.tsx) */
function FileField({ f, v, set, pick }: { f: Field & { type: "file" }; v: Picked | null; set: (v: Picked) => void; pick: (id: string) => Promise<Picked | null> }) {
  return (
    <div className="field plugin-file" title={f.hint || undefined}>
      <span className="field-label">{f.label}</span>
      <button className="btn" onClick={() => void pick(f.id).then((x) => x && set(x)).catch((e) => toast(e instanceof Error ? e.message : String(e), "error"))}>{v ? t("Choose another file…") : t("Choose a file…")}</button>
      <span className="muted-text plugin-file-name">{v ? v.name : t("or drop one here ({kinds})", { kinds: f.extensions.filter((x) => !(SHORT[x] && f.extensions.includes(SHORT[x]))).map((x) => x.toUpperCase()).join(", ") })}</span>
    </div>
  );
}

const TURNS = [["a", "X"], ["b", "Y"], ["c", "Z"]] as const;
/** Where something stands in the 3D view, in numbers: the handles there do the same */
function Place({ f, v, set, fit }: { f: Field & { type: "place" }; v: Placed; set: (v: Placed) => void; fit: number | null }) {
  const round = (n: number) => ((((n + 180) % 360) + 360) % 360) - 180;
  return (
    <div className="field plugin-place" role="group" aria-label={f.label} title={f.hint || undefined}>
      {f.reach > 0 && <fieldset>
        <legend>{t("Position")}</legend>
        <div className="plugin-place-row">{(["x", "y", "z"] as const).map((k) => <Num key={k} label={k.toUpperCase()} unit="mm" value={v[k]} min={-f.reach} max={f.reach} step={1} onChange={(n) => set({ ...v, [k]: n })} />)}</div>
        <div className="row"><button className="btn small" disabled={!v.x && !v.y && !v.z} onClick={() => set({ ...v, x: 0, y: 0, z: 0 })}>{t("Center")}</button></div>
      </fieldset>}
      <fieldset>
        <legend>{t("Rotate")}</legend>
        <div className="plugin-place-row">{TURNS.map(([k, name]) => <Num key={k} label={name} unit="°" value={v[k]} min={-360} max={360} step={15} onChange={(n) => set({ ...v, [k]: n })} />)}</div>
        <div className="row">
          {TURNS.map(([k, axis]) => <button key={k} className="btn small" title={k === "a" ? t("Many 3D models lie on their back: this stands them up") : undefined} onClick={() => set({ ...v, [k]: round(v[k] + 90) })}>{t("Rotate {axis} 90°", { axis })}</button>)}
        </div>
      </fieldset>
      <fieldset>
        <legend>{t("Scale")}</legend>
        <Num label={f.sizeLabel || t("Longest side")} unit="mm" value={v.size} min={f.min} max={f.max} step={1} onChange={(size) => set({ ...v, size })} />
        {fit !== null && <div className="row"><button className="btn small" onClick={() => set({ ...v, x: 0, y: 0, z: 0, size: Math.min(f.max, Math.max(f.min, fit)) })}>{t("Fit to Material")}</button></div>}
      </fieldset>
    </div>
  );
}

/** One of the computer's fonts. Escape in its list closes the list, not the window */
const Font = ({ f, v, set }: { f: Field & { type: "font" }; v: string; set: (v: string) => void }) => (
  <div className="field" title={f.hint || undefined} onKeyDown={(e) => { if (e.key === "Escape" && e.target instanceof HTMLInputElement) e.stopPropagation(); }}>
    <span className="field-label">{f.label}</span>
    <FontPicker value={v} onChange={set} />
  </div>
);

/** Buttons for what the mouse does on the picture: closer, further away, and back to how it began */
function Look({ f, v, set }: { f: Field & { type: "view" }; v: View; set: (v: View) => void }) {
  return (
    <div className="field plugin-look" title={f.hint || undefined}>
      <span className="field-label">{f.label}</span>
      <div className="row">
        <button className="btn small" aria-label={t("Closer")} title={t("Closer")} disabled={v.size <= f.min} onClick={() => set(zoomed(v, 1 / 1.4, f))}>+</button>
        <button className="btn small" aria-label={t("Further away")} title={t("Further away")} disabled={v.size >= f.max} onClick={() => set(zoomed(v, 1.4, f))}>−</button>
        <button className="btn small" disabled={!v.x && !v.y && v.size === 1} onClick={() => set({ x: 0, y: 0, size: 1 })}>{t("Start over")}</button>
      </div>
    </div>
  );
}

function One({ f, value, set, typing }: { f: Exclude<Field, { type: "note" | "button" | "brush" | "view" | "colors" | "file" | "place" | "font" | "password" }>; value: Value; set: (v: Value) => void; typing?: (v: Value) => void }) {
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
      {f.type === "text" && f.lines ? <textarea rows={2} maxLength={f.most} value={value as string} onChange={(e) => set(e.target.value)} />
        : f.type === "text" ? <span className="field-input"><input type="text" maxLength={f.most} value={value as string} onChange={(e) => set(e.target.value)} /></span>
        : <input type="color" value={value as string} onChange={(e) => set(e.target.value)} />}
    </label>
  );
}

const ANCHOR = { left: "start", center: "middle", right: "end" } as const;
/** Words on a picture, in the font new text gets */
export const Said = ({ texts }: { texts: Words[] }) => {
  const font = usePrefs().textFont;
  return <>{texts.map((s, i) => <text key={i} x={s.x} y={s.y} fontSize={s.size} fontFamily={font} fontWeight={s.bold ? 700 : 400} textAnchor={ANCHOR[s.align]}>{s.text}</text>)}</>;
};
export const Pic = ({ p, texts = [], viewBox }: { p: Picture; texts?: Words[]; /** the part to show, if not all of it */ viewBox?: string }) => {
  const m = Math.max(p.width, p.height) * 0.02;
  return (
    <svg viewBox={viewBox ?? `${-m} ${-m} ${p.width + 2 * m} ${p.height + 2 * m}`} aria-hidden>
      {p.shapes.map((s, i) => <path key={i} d={s.d} className={s.look} />)}
      <Said texts={texts} />
    </svg>
  );
};

/** What a plugin says of a panel's values: its picture, results and a line of text */
export const PluginResult = ({ p }: { p: Preview }) => (
  <>
    {p.image ? <div className="plugin-form-picture photo" style={{ aspectRatio: `${p.image.width} / ${p.image.height}` }}><PluginPicture p={p} painting={null} viewing={null} /></div>
      : p.picture && <div className="plugin-form-picture"><Pic p={p.picture} texts={p.texts} /></div>}
    {!!p.rows.length && <dl className="plugin-rows">{p.rows.map(([a, b], i) => <div key={i}><dt>{a}</dt><dd>{b}</dd></div>)}</dl>}
    {(p.problem || p.note) && <div className={p.problem ? "plugin-warn" : "muted-text"}>{p.problem || p.note}</div>}
  </>
);
