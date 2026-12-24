// About PiLight: opened from the menu or by clicking the logo in the toolbar.
import { t } from "../lib/i18n";
import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { setState, useStore } from "../lib/store";
// the app icon, drawn from its source (app-icon.svg), so it stays sharp at any size
import appIcon from "../assets/app-icon.svg";

export function AboutDialog() {
  const open = useStore((s) => s.aboutOpen);
  const [version, setVersion] = useState("");
  useEffect(() => { if (open) getVersion().then(setVersion).catch(() => {}); }, [open]);
  if (!open) return null;
  const close = () => setState({ aboutOpen: false });
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="modal about-dialog" role="dialog" aria-label={t("About PiLight")}>
        <button className="icon-btn about-x" onClick={close} autoFocus>✕</button>
        <img className="about-logo" src={appIcon} alt="" />
        <div className="about-text">
          {/* the slogan is part of the logo, as on the website, so it isn't translated; its letters are spread out to
              end exactly where the name does, whatever font the computer has */}
          <div className="about-brand">
            <div className="brand about-name"><span className="brand-pi">Pi</span><span className="brand-light">Light</span></div>
            <div className="about-slogan" role="img" aria-label="Freedom to Create">
              {[..."FREEDOM TO CREATE"].map((c, i) => <span key={i} aria-hidden="true">{c === " " ? "\u00a0" : c}</span>)}
            </div>
          </div>
          {version && <div className="about-version">{t("Version")}{" "}{version}</div>}
          <div className="about-legal">{t("Copyright © 2026 PiLight Developers")}<br />{t("Licensed under MIT or Apache-2.0.")}</div>
        </div>
      </div>
    </div>
  );
}
