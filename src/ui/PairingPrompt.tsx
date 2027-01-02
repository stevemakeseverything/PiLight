// "Allow PiLight on your laser": shown while an xTool waits for the user to accept the connection (a button on
// the laser, or a prompt on its screen). People don't watch the Console. Some lasers only wait 15 seconds, so
// PiLight asks again and again (`pair_patiently`).
import { t as tr } from "../lib/i18n";
import { useEffect, useState } from "react";
import { api, events } from "../lib/api";
import { connectLaser, disconnectLaser, stopLaser } from "../lib/actions";
import { fmtTime } from "./LaserPanel";
import { getState, setState, useStore } from "../lib/store";

type Pairing = { state: "waiting" | "done" | "failed"; text: string };

type Ask = { id: string; title: string; text: string };

/** "Open the laser's lid" and the like: the laser waits for the user; closes by itself when the laser sees it done. */
function LaserAsk() {
  const [a, setA] = useState<Ask | null>(null);
  useEffect(() => {
    const un = events.prompt((e) => setA(e.state === "waiting" ? { id: e.id, title: e.title ?? tr("The laser needs you"), text: e.text ?? "" } : null));
    return () => { un.then((f) => f()); };
  }, []);
  if (!a) return null;
  return (
    <div className="modal-back">
      <div className="modal pairing-dialog" role="dialog" aria-label={a.title}>
        <h2>{a.title}</h2>
        <p>{a.text}</p>
        <div className="row">
          <span className="spacer" />
          <button className="btn" onClick={() => { setA(null); stopLaser(); }}>{tr("Cancel")}</button>
          {a.id === "lid" && <button className="btn primary" onClick={() => { setA(null); api.laserPromptOk(getState().session); }}>{tr("It's already open")}</button>}
        </div>
      </div>
    </div>
  );
}

/** "Sending the job to the laser…": from Start until the laser has the file. Uploads take a few
 * seconds with no sign of life on the laser, and people pressed Start again (the user, 2026-12-02). */
function UploadNote() {
  const up = useStore((s) => s.upload);
  const name = useStore((s) => s.machine?.name);
  const [shown, setShown] = useState(false);
  const since = up?.since;
  useEffect(() => {
    setShown(false);
    if (!since) return;
    // Wait briefly before showing the full-screen modal so quick uploads don't blink the window
    const delay = setTimeout(() => setShown(true), 450);
    return () => clearTimeout(delay);
  }, [since]);
  useEffect(() => {
    if (!up) return;
    // never stuck on screen: give up after 10 minutes without news (the Console has the details). It was 3 minutes in
    // all, and a big job was still on its way then
    const t = setTimeout(() => getState().upload === up && setState({ upload: null }), 600_000);
    return () => clearTimeout(t);
  }, [up]);
  if (!up || !shown) return null;
  const size = (kb: number) => (kb < 1024 ? tr("{v} KB", { v: kb.toFixed(0) }) : tr("{v} MB", { v: (kb / 1024).toFixed(1) }));
  const kb = up.kb ?? 0, sent = Math.min(up.sentKb ?? 0, kb), all = kb > 0 && sent >= kb;
  // from how fast it went so far, once that says something
  const left = up.ms && up.ms > 2000 && sent > 0 && !all ? (up.ms / 1000) * (kb / sent - 1) : 0;
  const preparing = up.state === "preparing";
  return (
    <div className="modal-back">
      <div className="modal pairing-dialog" role="dialog" aria-label={tr("Sending the job to the laser")}>
        <h2 aria-live="polite"><span className="spinner" /> {preparing ? tr("Preparing the job…") : all ? tr("The laser is checking the job…") : tr("Sending the job to the laser…")}</h2>
        <div className="update-progress">
          {preparing || !kb ? <progress /> : <progress value={sent} max={kb} />}
          <span className="muted-text">
            {preparing || !kb ? tr("A big job can take a few minutes.")
              : tr("{v} of {v2} sent to {laser}", { v: size(sent), v2: size(kb), laser: name ?? tr("your laser") })}
          </span>
          {!preparing && <span className="muted-text">{left >= 1 ? tr("about {time} left", { time: fmtTime(left > 60 ? Math.round(left / 5) * 5 : left) }) : "\u00a0"}</span>}
        </div>
        <p className="muted-text">{tr("PiLight will say when the laser is ready.")}</p>
      </div>
    </div>
  );
}

/** A job that didn't get to the laser: why, until it's closed. */
function SendError() {
  const why = useStore((s) => s.sendError);
  if (!why) return null;
  return (
    <div className="modal-back">
      <div className="modal pairing-dialog" role="alertdialog" aria-label={tr("There was a problem sending the job")}>
        <h2>{tr("There was a problem sending the job")}</h2>
        <p>{why}</p>
        <div className="row"><span className="spacer" /><button className="btn primary" autoFocus onClick={() => setState({ sendError: null })}>{tr("Close")}</button></div>
      </div>
    </div>
  );
}

export function PairingPrompt() {
  return <><PairingAsk /><LaserAsk /><UploadNote /><SendError /></>;
}

function PairingAsk() {
  const machine = useStore((s) => s.machine);
  const [p, setP] = useState<Pairing | null>(null);
  useEffect(() => {
    const un = events.pairing((e) => {
      if (e.state === "done") return setP(null);
      setP(e);
    });
    return () => { un.then((f) => f()); };
  }, []);
  if (!p) return null;
  const galvo = machine?.motion === "galvo";
  const cancel = () => { setP(null); disconnectLaser(); };
  const retry = async () => { setP(null); await disconnectLaser(); connectLaser(); };
  return (
    <div className="modal-back">
      <div className="modal pairing-dialog" role="dialog" aria-label={tr("Allow PiLight on your laser")}>
        {p.state === "waiting" ? (
          <>
            <div className="pairing-icon" aria-hidden>🔗</div>
            <h2>{tr("Allow PiLight on your laser")}</h2>
            <p>
              {machine?.name ?? tr("Your laser")}{" "}{tr("is asking whether to let PiLight connect.")}{" "}
              {galvo ? tr("Accept it on the laser's screen, or press its button.") : tr("Press the button on the laser, or accept it on its screen.")}
            </p>
            <p className="muted-text">{tr("This only happens the first time. PiLight keeps asking for a few minutes, so there's time to walk to the laser.")}</p>
            <div className="row"><span className="spacer" /><button className="btn" onClick={cancel}>{tr("Cancel")}</button></div>
          </>
        ) : (
          <>
            <h2>{tr("The laser didn't allow PiLight")}</h2>
            <p>{/timed out|timeout|no answer/i.test(p.text) ? tr("Nobody accepted it on the laser in time.") : p.text}</p>
            <p className="muted-text">{tr("Try again, and accept it on the laser when it asks (its button, or its screen).")}</p>
            <div className="row">
              <span className="spacer" />
              <button className="btn" onClick={() => setP(null)}>{tr("Close")}</button>
              <button className="btn primary" autoFocus onClick={retry}>{tr("Try again")}</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
