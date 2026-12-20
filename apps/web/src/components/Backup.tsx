import { useCallback, useEffect, useRef, useState } from "react";

import { fresh, passkey } from "../auth.ts";
import {
  backupState,
  cancelExport,
  keyFile,
  newKey,
  saveFile,
  size,
  startExport,
  validKey,
} from "../backup.ts";
import type { BackupState, ExportView } from "../backup.ts";
import { ApproveButton } from "./Approval.tsx";

const when = (at: number) =>
  new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

const DOCS = "https://github.com/Starrte-Now/brainiac/blob/main/docs/user/backup.md";

/** What the export would hold, counted by the record, and what it leaves out: shown before the person approves. */
function Inventory({ inventory: i }: { readonly inventory: NonNullable<BackupState["inventory"]> }) {
  return (
    <div className="inventory">
      <ul>
        <li>
          <strong>{i.notes.live}</strong> notes as Markdown ({i.notes.sensitive} sensitive), and{" "}
          {i.notes.trashed} in Recently deleted
        </li>
        <li>
          <strong>{i.revisions}</strong> revisions: every kept version of every note
        </li>
        <li>
          <strong>{i.files.count}</strong> files as you uploaded them, {size(i.files.bytes)}
          {i.files.protected > 0 && `, ${i.files.protected} of them originals only your passkey opens here`}
        </li>
        <li>
          Your types and custom fields, {i.questions} open questions, {i.proposals} open proposals, review
          checks, approvals and agent activity
        </li>
        <li>
          <strong>{i.secrets}</strong> vault secrets, by name, domain and policy only:{" "}
          <em>never their values</em>
        </li>
      </ul>
      <details>
        <summary>What it leaves out</summary>
        <ul>
          {i.excluded.map(({ table, why }) => (
            <li key={table}>{why}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}

/** Where the export being built is, with a way to stop it. */
function Progress({ current, onCancel }: { readonly current: ExportView; readonly onCancel: () => void }) {
  const { filesDone, filesTotal, bytesDone, bytesTotal } = current.progress;
  return (
    <div className="export-status" role="status">
      <p>
        Building your export of {when(current.snapshotAt)}: {filesDone} of {filesTotal} files (
        {size(bytesDone)} of {size(bytesTotal)}).
      </p>
      <progress max={Math.max(bytesTotal, 1)} value={bytesTotal === 0 ? 0 : bytesDone} />
      <p className="muted small">You can leave this page; the export keeps going.</p>
      <button type="button" className="ghost" onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}

/** The finished archive: download it (after a passkey check), check it, or withdraw it. */
function Ready({
  current,
  onCancel,
  onGone,
}: {
  readonly current: ExportView;
  readonly onCancel: () => void;
  readonly onGone: () => void;
}) {
  const [error, setError] = useState<string>();
  const download = async () => {
    setError(undefined);
    // Downloading opens every protected original, so it takes a passkey check, as opening one does.
    const checked = await passkey();
    if (checked !== true) return setError(checked || "No passkey answered, so nothing downloaded.");
    await fresh();
    // It may have expired or been deleted since the page loaded: say so here rather than open an error page.
    const now = (await backupState())?.current;
    if (now?.id !== current.id || now.status !== "ready" || (now.expiresAt ?? 0) <= Date.now()) {
      onGone();
      return setError("This export expired or was deleted, so there's nothing to download. Start a new one.");
    }
    const link = document.createElement("a");
    link.href = "/api/export/download";
    link.click();
    return undefined;
  };
  return (
    <div className="export-status" role="status">
      <p>
        Your export of {when(current.snapshotAt)} is ready
        {current.archiveBytes !== null && ` (${size(current.archiveBytes)})`}. It can be downloaded until{" "}
        {current.expiresAt !== null && when(current.expiresAt)}, then it is deleted.
      </p>
      <div className="actions">
        <button type="button" className="primary" onClick={() => void download()}>
          Download with your passkey
        </button>
        <button type="button" className="ghost" onClick={onCancel}>
          Delete it now
        </button>
      </div>
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
      <p className="muted small">
        Check the download before you rely on it:{" "}
        <code>kipi export verify &lt;file&gt; --identity &lt;key file&gt;</code>. Its SHA-256 is{" "}
        <code className="digest">{current.archiveSha256}</code>.
      </p>
    </div>
  );
}

/** The key the export is encrypted to: a new one made here and saved by the person, or their own age key. */
function KeyChoice({ onKey }: { readonly onKey: (recipient: string | undefined) => void }) {
  const [own, setOwn] = useState(false);
  // The key made here, kept while the page is open so saving it again saves the same key, never a new one.
  const [made, setMade] = useState<{ readonly recipient: string; readonly file: string }>();
  // One key however fast the button is pressed: a second press waits for the first key rather than make another.
  const making = useRef<Promise<{ readonly recipient: string; readonly file: string }>>(undefined);
  const [saved, setSaved] = useState(false);
  const [pasted, setPasted] = useState("");
  const [pastedOk, setPastedOk] = useState(false);
  useEffect(() => {
    let current = true;
    void validKey(pasted.trim()).then((valid) => current && setPastedOk(valid));
    return () => {
      current = false;
    };
  }, [pasted]);
  useEffect(() => {
    if (own) onKey(pastedOk ? pasted.trim() : undefined);
    else onKey(made && saved ? made.recipient : undefined);
  }, [own, made, saved, pasted, pastedOk, onKey]);
  const wrong = pasted.trim() !== "" && !pastedOk;
  const make = async () => {
    making.current ??= newKey().then((generated) => ({
      recipient: generated.recipient,
      file: keyFile(generated, new Date()),
    }));
    const key = await making.current.catch((error: unknown) => {
      making.current = undefined;
      throw error;
    });
    saveFile("kipi-export-key.txt", key.file);
    setMade(key);
  };
  return (
    <fieldset className="key-choice">
      <legend>The key that opens it</legend>
      <p className="muted small">
        The export is encrypted to a key only you hold. Kipi never sees it and can't recover it: lose the key
        file and nobody, Kipi included, can open the export.
      </p>
      <label>
        <input type="radio" checked={!own} onChange={() => setOwn(false)} /> Make a new key file
      </label>
      {!own && (
        <div className="key-step">
          <button type="button" onClick={() => void make()}>
            {made ? "Save the key file again" : "Make and save a key file"}
          </button>
          {made && (
            <label>
              <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.currentTarget.checked)} /> I
              saved kipi-export-key.txt somewhere other than this account, like a password manager or a USB
              stick.
            </label>
          )}
        </div>
      )}
      <label>
        <input type="radio" checked={own} onChange={() => setOwn(true)} /> Use my own age public key
      </label>
      {own && (
        <input
          className="key-step"
          aria-label="Your age public key"
          aria-invalid={wrong}
          aria-describedby={wrong ? "key-wrong" : undefined}
          placeholder="age1…"
          value={pasted}
          spellCheck={false}
          onChange={(e) => setPasted(e.currentTarget.value)}
        />
      )}
      {own && wrong && (
        <p id="key-wrong" className="key-step muted small">
          That isn't an age public key (age1…): check it was copied whole.
        </p>
      )}
    </fieldset>
  );
}

/**
 * The backup page: what an export holds, the last backup's date, and an export started, followed, downloaded or
 * canceled. Everything comes from the record; nothing here is cached.
 */
export function Backup() {
  const [state, setState] = useState<BackupState | null>();
  const [recipient, setRecipient] = useState<string>();
  const [issue, setIssue] = useState<string>();
  const load = useCallback(() => void backupState().then((s) => setState(s ?? null)), []);
  useEffect(load, [load]);
  const building = state?.current?.status === "building";
  // Nothing pushes progress, so it is asked for while the export builds.
  useEffect(() => {
    if (!building) return undefined;
    const timer = setInterval(load, 2000);
    return () => clearInterval(timer);
  }, [building, load]);
  const cancel = async () => {
    setIssue(
      (await cancelExport()) ? undefined : "That didn't go through. Check you're online and try again.",
    );
    load();
  };
  const current = state?.current;

  return (
    <section className="backup">
      <header className="pane-head">
        <h1>Backup</h1>
        <p className="muted">
          An encrypted copy of your whole record that you keep: notes, history and files, readable without
          Kipi. <a href={DOCS}>How it works</a>
        </p>
      </header>
      {state === undefined ? (
        <p className="empty">Loading…</p>
      ) : state === null ? (
        <p className="empty">Your backup loads when you're online.</p>
      ) : (
        <>
          <p className="last-backup">
            {state.lastBackup
              ? `Last backup: ${when(state.lastBackup.at)} (change ${state.lastBackup.seq}).`
              : "No backup yet."}
          </p>
          {current?.status === "building" && <Progress current={current} onCancel={() => void cancel()} />}
          {current?.status === "ready" && (
            <Ready current={current} onCancel={() => void cancel()} onGone={load} />
          )}
          {current?.status === "failed" && (
            <p className="error small" role="alert">
              The last export failed: {current.error}
            </p>
          )}
          {!building && (
            <div className="new-export">
              <h2>{current?.status === "ready" ? "Make a new export" : "Export your record"}</h2>
              {state.inventory && <Inventory inventory={state.inventory} />}
              <KeyChoice onKey={setRecipient} />
              {recipient ? (
                <ApproveButton
                  primary
                  online
                  approve={async () => {
                    const failed = await startExport(recipient, state.inventory);
                    load();
                    return failed;
                  }}
                />
              ) : (
                <p className="muted small">Choose the key first.</p>
              )}
              <p className="muted small">
                Approving snapshots your record as it is now. Edits after that aren't in this export.
                {current?.status === "ready" && " A new export replaces the one ready to download."}
              </p>
            </div>
          )}
          {issue && (
            <p className="error small" role="alert">
              {issue}
            </p>
          )}
        </>
      )}
    </section>
  );
}
