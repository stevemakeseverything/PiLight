// The material height, with Measure: in the Job pane and in Print & Cut.
import { Icon } from "./MenuIcon";
import { cancelHeightPick, canMeasureHeight, focusLaser, setMaterialHeight, startHeightPick } from "../lib/actions";
import { capsFor, linkCaps, takesHeight } from "../lib/caps";
import { t } from "../lib/i18n";
import { useStore } from "../lib/store";
import { Num, Select } from "./fields";
import { usePlugins } from "../lib/plugins/host";
import { focusKey, focusWays, focusWith, measureWith, PILIGHT, stepping } from "../lib/plugins/steps";

/** Who focuses this laser, where a plugin can do it instead of PiLight; nothing where there's no choice */
export function FocusWith() {
  usePlugins();
  useStore((s) => s.machine);
  useStore((s) => focusKey(s));
  const { plugins, own, now } = focusWays();
  if (plugins.length + (own ? 1 : 0) < 2) return null;
  const options: [string, string][] = [...(now === null ? [["", t("Choose…")] as [string, string]] : []), ...(own ? [[PILIGHT, "PiLight"] as [string, string]] : []), ...plugins.map((p): [string, string] => [p.plugin, p.name])];
  return <Select label={t("Focus with")} value={now === null ? "" : now === PILIGHT ? PILIGHT : now.plugin} options={options} onChange={(v) => { if (v) focusWith(v); }}
    hint={t("What focuses this laser when you press Focus or Measure")} />;
}
/** The button of a plugin that focuses this laser instead of PiLight */
export function PluginFocus({ small }: { small?: boolean }) {
  const busy = useStore((s) => s.measuring), working = useStore((s) => !!s.progress?.running || s.framing);
  usePlugins();
  useStore((s) => focusKey(s));
  const { now } = focusWays();
  return (
    <button className={small ? "btn small" : "btn icon-only"} disabled={busy || working} onClick={() => void focusLaser()} aria-label={t("Focus")} title={[small ? "" : t("Focus"), now && now !== PILIGHT ? t("{name} plugin", { name: now.name }) : ""].filter(Boolean).join("\n") || undefined}>
      {!small ? (busy ? <span className="spinner" /> : <Icon id="macro.focus" size={16} />) : busy ? <><span className="spinner" />{t("Focusing…")}</> : t("Focus")}
    </button>
  );
}

/** Material height for lasers that focus themselves (xTool X1 …): typed in, or measured with the red dot. Lasers that
 *  are told the height and set their head (the Mecpow X1) get Focus beside it: the head moves only then, never in a job. */
export function MaterialHeightBox() {
  const height = useStore((s) => s.materialHeight);
  const measuring = useStore((s) => s.measuring);
  const picking = useStore((s) => s.heightPicking);
  const hasMeasure = useStore((s) => canMeasureHeight(s));
  const galvoMeasure = useStore((s) => capsFor(s.machine).measure === "center");
  const canMeasure = useStore((s) => s.connected && linkCaps(s).tools && !s.progress?.running);
  // plugins' own ways to measure: a button each, so the laser's stays what it was
  usePlugins();
  useStore((s) => s.machine);
  const ways = stepping.at("focus.measure"), byPlugin = useStore((s) => focusKey(s)) !== PILIGHT;
  const busy = useStore((s) => measuring || !!s.progress?.running);
  const told = useStore((s) => takesHeight(s.machine));
  const maxHeight = useStore((s) => (takesHeight(s.machine) && s.machine?.maxHeight) || 80);
  const canFocus = useStore((s) => s.connected && s.connKind === "usb-galvo" && !s.progress?.running && !s.framing);
  return (
    <div className="material-height">
      <div className="material-height-row">
        <Num label={t("Height")} unit="mm" value={height} min={0} max={maxHeight} step={0.5} digits={1} onChange={setMaterialHeight}
          hint={told ? t("How thick the material is. Focus tells the laser, which moves its head to the right height.") : t("How thick the material is. The laser adjusts its focus for this thickness.")} />
        {byPlugin ? <PluginFocus small /> : told ? (
          <button className="btn small" disabled={!canFocus || measuring} onClick={() => void focusLaser()} title={t("Move the head to the right height for this material (laser off). Keep the space under the head clear")}>
            {measuring ? <><span className="spinner" />{t("Focusing…")}</> : t("Focus")}
          </button>
        ) : hasMeasure && (
          <button className={picking ? "btn small primary" : "btn small"} disabled={!canMeasure || measuring} onClick={picking ? cancelHeightPick : startHeightPick}
            title={picking ? t("Click on the design where the material should be measured (Esc or Measure again to cancel)") : galvoMeasure ? t("Measure the material and focus (at the center of the field)") : t("Measure the material with the laser's red dot: then click on the design where")}>
            {t("Measure")}
          </button>
        )}
        {ways.map((w) => <button key={w.plugin} className="btn small" disabled={busy} onClick={() => void measureWith(w)} title={t("{name} plugin", { name: w.name })}>{w.title}</button>)}
      </div>
    </div>
  );
}
