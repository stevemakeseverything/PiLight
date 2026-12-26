// The Virtual Laser's own materials: a window to make one, change it or delete it.
import { useState } from "react";
import { MARKS, MOST_THICK, type Look, type Marks, type OwnMaterial } from "../lib/simMaterials";
import { Num, Select, Toggle } from "./fields";
import { t } from "../lib/i18n";

export function SimMaterialEditor(props: { material: OwnMaterial; isNew: boolean; onSave(m: OwnMaterial): void; onDelete(): void; onClose(): void }) {
  const [m, setM] = useState(props.material);
  const put = (p: Partial<OwnMaterial>) => setM((x) => ({ ...x, ...p }));
  const marks: Record<Marks, string> = { veryEasily: t("Very easily, like cardboard"), easily: t("Easily, like wood"), normally: t("Normally, like steel"), hardly: t("Hard to mark") };
  const looks: [Look, string][] = [["plain", t("Plain")], ["grain", t("Wood grain")], ["metal", t("Brushed metal")]];
  const ok = !!m.name.trim();
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()} onKeyDown={(e) => e.key === "Escape" && props.onClose()}>
      <form className="modal sim-material" role="dialog" aria-label={t("Material")} onSubmit={(e) => { e.preventDefault(); if (ok) props.onSave({ ...m, name: m.name.trim() }); }}>
        <header>
          <h2>{props.isNew ? t("New Material") : t("Edit Material")}</h2>
          <button type="button" className="icon-btn" onClick={props.onClose}>✕</button>
        </header>
        <div className="sim-material-body">
          <label className="field wide">
            <span className="field-label">{t("Name")}</span>
            <span className="field-input"><input type="text" maxLength={60} value={m.name} autoFocus onFocus={(e) => e.target.select()} onChange={(e) => put({ name: e.target.value })} /></span>
          </label>
          <label className="field"><span className="field-label">{t("Material color")}</span><input type="color" value={m.base} onChange={(e) => put({ base: e.target.value })} /></label>
          <label className="field"><span className="field-label">{t("Color where it's marked")}</span><input type="color" value={m.mark} onChange={(e) => put({ mark: e.target.value })} /></label>
          <Select<Look> label={t("Surface")} value={m.look} options={looks} onChange={(look) => put({ look })} />
          <Num label={t("Thickness")} unit="mm" value={m.thickness} min={0.1} max={MOST_THICK} step={0.5} digits={2} onChange={(thickness) => put({ thickness })} />
          <Select<Marks> label={t("How easily it marks")} value={m.marks} options={(Object.keys(MARKS) as Marks[]).map((k) => [k, marks[k]])} onChange={(v) => put({ marks: v })} />
          <Toggle label={t("A laser can cut it")} value={m.cuts} onChange={(cuts) => put({ cuts })} />
          <p className="muted-text wide">{t("This is only for the picture. It isn't a guide to speed and power for your laser.")}</p>
        </div>
        <footer>
          {!props.isNew && <button type="button" className="btn" onClick={props.onDelete}>{t("Delete")}</button>}
          <span className="spacer" />
          <button type="button" className="btn" onClick={props.onClose}>{t("Cancel")}</button>
          <button type="submit" className="btn primary" disabled={!ok}>{t("Save")}</button>
        </footer>
      </form>
    </div>
  );
}
