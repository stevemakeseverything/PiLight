// Cut Optimization dialog (Job pane ▸ Cut Optimization… & Tools ▸ Cut Optimization…):
// Configure cut order per job like LightBurn / RDWorks: inner shapes first, order by layer / group / extractor,
// minimize rapid travel moves. Changes apply live to the current document and persist as the default.
import { t } from "../lib/i18n";
import { isBlade } from "../lib/blade";
import { DEFAULT_OPTIMIZE, SHARED_MAX, normalizeOptimize, saveDefaultOptimize } from "../lib/optimize";
import { commit, getState, setState, useStore } from "../lib/store";
import type { CutOrder, ExtractorSide, Optimize } from "../lib/types";
import { Num, PopSelect, Segmented, Toggle } from "./fields";

export function CutOptimizeDialog() {
  const open = useStore((s) => s.optimizeOpen);
  if (!open) return null;
  return <Body />;
}

function Body() {
  const doc = useStore((s) => s.doc);
  const machineExhaust = useStore((s) => s.machine?.exhaust ?? "");
  const blade = useStore((s) => isBlade(s.machine));
  const opt = normalizeOptimize(doc.optimize);
  const close = () => setState({ optimizeOpen: false });

  const update = (patch: Partial<Optimize>) => {
    const next = normalizeOptimize({ ...opt, ...patch });
    saveDefaultOptimize(next);
    commit({ ...getState().doc, optimize: next });
  };

  const reset = () => {
    saveDefaultOptimize(DEFAULT_OPTIMIZE);
    commit({ ...getState().doc, optimize: { ...DEFAULT_OPTIMIZE } });
  };

  const sides: [ExtractorSide, string][] = [["rear", t("At the rear")], ["front", t("At the front")], ["left", t("On the left")], ["right", t("On the right")]];
  const own = sides.find(([v]) => v === machineExhaust)?.[1];
  const machineLabel = own ? t("As in Device Settings ({side})", { side: own }) : t("Not set (at the rear)");

  return (
    <div className="modal-back offset-back" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="modal offset-dialog optimize-dialog" tabIndex={-1} ref={(el) => { if (el && !el.contains(document.activeElement)) el.focus(); }}>
        <header>
          <h2>{t("Cut Optimization")}</h2>
          <button className="icon-btn" title={t("Close (Esc)")} onClick={close}>✕</button>
        </header>
        <div className="offset-body">
          <div className="offset-form">
            <div className="field">
              <span className="field-label">{t("Cut order")}</span>
              <Segmented<CutOrder>
                value={opt.order}
                onChange={(order) => update({ order })}
                options={[
                  ["layer", t("By layer"), t("The nearest line on the layer comes next")],
                  ["group", t("By group"), t("On each layer, one group is finished before the next one starts")],
                  ["extractor", t("Toward extraction"), t("Starts at the far side and works toward the smoke extraction, so the smoke isn't drawn over finished parts")],
                ]}
              />
            </div>

            {opt.order === "extractor" && (
              <div className="field">
                <span className="field-label">{t("Smoke extraction")}</span>
                <PopSelect
                  value={opt.extractorSide ?? ""}
                  onChange={(v) => update({ extractorSide: v as ExtractorSide })}
                  hint={t("The side the smoke is drawn off to")}
                  options={[
                    { value: "", label: machineLabel },
                      ...sides.map(([value, label]) => ({ value, label })),
                  ]}
                />
              </div>
            )}

            <Toggle
              label={t("Cut inner shapes first")}
              value={opt.innerFirst}
              onChange={(innerFirst) => update({ innerFirst })}
              hint={t("Holes and inner shapes are cut before the outline round them, so a part can't drop or shift too early")}
            />
            <Toggle
              label={t("Minimize travel moves")}
              value={opt.reduceTravel}
              onChange={(reduceTravel) => update({ reduceTravel })}
              hint={t("The nearest line comes next. Off: they're cut in the order they were drawn")}
            />

            {!blade && (
              <Toggle
                label={t("Cut shared lines once")}
                value={!!opt.sharedOnce}
                onChange={(sharedOnce) => update({ sharedOnce })}
                hint={t("Where shapes on the same Cut or Line layer touch, the line they share is cut once. Your design doesn't change")}
              />
            )}
            {!blade && opt.sharedOnce && (
              <Num
                label={t("Distance")}
                unit="mm"
                pick="tolerance"
                value={opt.sharedWithin ?? 0.025}
                min={0.001}
                max={SHARED_MAX}
                step={0.005}
                digits={3}
                onChange={(sharedWithin) => update({ sharedWithin })}
                hint={t("Lines this close together count as one line")}
              />
            )}

            <div className="offset-note">
              {t("Saved with this design, and used for new ones.")}
            </div>

            <div className="row" style={{ justifyContent: "space-between", marginTop: 4 }}>
              <button className="btn small" onClick={reset} title={t("Back to PiLight's own settings")}>{t("Reset")}</button>
              <button className="btn primary" onClick={close}>{t("Done")}</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
