import { useEffect, useState } from "react";
import { Panel } from "../dashboard/panels";
import { Note, type NoteText } from "./controls";

/** What the desktop app answers to `check_update` (desktop/src-tauri/src/main.rs). */
export interface UpdateCheck {
  current: string;
  available: string | null;
  notes: string | null;
}

type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

/** The desktop app's bridge, or null in a browser or Docker install. */
export function desktopBridge(): Invoke | null {
  const internals = (window as unknown as { __TAURI_INTERNALS__?: { invoke?: Invoke } }).__TAURI_INTERNALS__;
  return typeof internals?.invoke === "function" ? internals.invoke : null;
}

/** Plain words for what went wrong. Raw messages stay out of the way of a ten-year-old. */
export function explain(problem: unknown): string {
  const text = String(problem instanceof Error ? problem.message : problem);
  if (/signature/i.test(text)) return "The download did not pass its safety check, so nothing was installed. Try again later.";
  if (/release JSON|network|connect|dns|timed? ?out|request/i.test(text))
    return "Could not reach the update server. Check that this computer is online, then try again. Nothing was changed.";
  if (/newest version is now/i.test(text)) return "A newer version came out while you were looking. Check again.";
  return `Something went wrong, and nothing was changed. (${text})`;
}

type State =
  | { step: "idle" }
  | { step: "checking" }
  | { step: "current"; version: string }
  | { step: "available"; check: UpdateCheck }
  | { step: "installing"; version: string };

/** How often the desktop app looks again while it stays open. */
const RECHECK_MS = 6 * 60 * 60 * 1000;

/**
 * Looks for a newer version when the app opens, then every few hours, so the Update light can
 * show it. Only GitHub's release feed is read; nothing about the ledger is sent. A failed look
 * (offline, say) is quiet and keeps the last answer. Null in a browser or Docker install.
 */
export function useUpdateCheck(enabled: boolean): UpdateCheck | null {
  const [found, setFound] = useState<UpdateCheck | null>(null);
  useEffect(() => {
    const bridge = desktopBridge();
    if (!enabled || !bridge) return;
    let live = true;
    const look = () =>
      bridge("check_update")
        .then((answer) => live && setFound(answer as UpdateCheck))
        .catch(() => {});
    void look();
    const timer = window.setInterval(look, RECHECK_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [enabled]);
  return found;
}

/** The Update light's button: installs exactly the version it names. */
export function UpdateNow({ version, bridge = desktopBridge() }: { version: string; bridge?: Invoke | null }) {
  const [installing, setInstalling] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!bridge) return null;
  async function install() {
    setProblem(null);
    setInstalling(true);
    try {
      // On success the app closes and opens again on the new version, so this rarely returns.
      await bridge!("install_update", { version });
    } catch (error) {
      setInstalling(false);
      setProblem(explain(error));
    }
  }
  return (
    <>
      <button type="button" className="btn primary" disabled={installing} onClick={() => void install()}>
        {installing ? "Installing…" : "Update now"}
      </button>
      {installing && (
        <p className="hint" role="status">
          Downloading and installing version {version}. The app will close and open again by itself. This can take a minute.
        </p>
      )}
      <Note note={problem ? { kind: "error", text: problem } : null} />
    </>
  );
}

/**
 * Settings → Updates, in the desktop app only. The button asks GitHub for the release feed
 * and sends nothing about the ledger. The Update light also looks on its own; see useUpdateCheck.
 */
export function Updates({ bridge = desktopBridge() }: { bridge?: Invoke | null }) {
  const [state, setState] = useState<State>({ step: "idle" });
  const [note, setNote] = useState<NoteText | null>(null);
  if (!bridge) return null;

  async function check() {
    setNote(null);
    setState({ step: "checking" });
    try {
      const found = (await bridge!("check_update")) as UpdateCheck;
      setState(found.available ? { step: "available", check: found } : { step: "current", version: found.current });
    } catch (problem) {
      setState({ step: "idle" });
      setNote({ kind: "error", text: explain(problem) });
    }
  }

  async function install(version: string, check: UpdateCheck) {
    setNote(null);
    setState({ step: "installing", version });
    try {
      // On success the app closes and opens again on the new version, so this rarely returns.
      await bridge!("install_update", { version });
    } catch (problem) {
      setState({ step: "available", check });
      setNote({ kind: "error", text: explain(problem) });
    }
  }

  return (
    <Panel className="c6" name="Updates" plain="checked when the app opens">
      {state.step === "idle" && <div className="sub">See whether a newer version of the app is out.</div>}
      {state.step === "checking" && <div className="sub" role="status">Checking for a newer version…</div>}
      {state.step === "current" && (
        <div className="sub" role="status">
          You have the newest version ({state.version}).
        </div>
      )}
      {state.step === "available" && (
        <>
          <div className="sub" role="status">
            Version <b>{state.check.available}</b> is ready. You have {state.check.current}.
          </div>
          {state.check.notes && <p className="set-update-notes">{state.check.notes}</p>}
        </>
      )}
      {state.step === "installing" && (
        <div className="sub" role="status">
          Downloading and installing version {state.version}. The app will close and open again by itself. This can take a minute.
        </div>
      )}
      <div className="set-actions">
        {state.step === "available" ? (
          <button type="button" className="btn primary" onClick={() => void install(state.check.available!, state.check)}>
            Update now
          </button>
        ) : (
          <button type="button" className="btn" disabled={state.step === "checking" || state.step === "installing"} onClick={() => void check()}>
            Check for updates
          </button>
        )}
      </div>
      <div className="hint">
        Your ledger stays on this computer and is not sent anywhere. The new version is checked to make sure it really comes from us before it is installed, and a
        safety copy of your ledger is saved before anything in it changes.
      </div>
      <Note note={note} />
    </Panel>
  );
}
