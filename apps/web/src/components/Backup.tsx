import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { loadBackup, NotABackup, openBackup, restore, startBackup, stopRestore } from "../backup.ts";
import type { BackupView, OpenBackup, Restored } from "../backup.ts";
import { useLoad } from "../load.ts";
import { fileSize } from "../names.ts";
import { useRecord } from "../record.ts";
import { Bar } from "./Bar.tsx";
import { ListLoading } from "./Loading.tsx";

const count = (n: number) => n.toLocaleString();
const many = (n: number, one: string) => `${count(n)} ${one}${n === 1 ? "" : "s"}`;
const day = (at: number) => new Date(at).toLocaleDateString(undefined, { dateStyle: "long" });

function Inside({ rows }: { readonly rows: ReadonlyArray<readonly [string, ReactNode]> }) {
  return (
    <dl className="inside">
      {rows.map(([what, amount]) => (
        <div key={what}>
          <dt>{what}</dt>
          <dd>{amount}</dd>
        </div>
      ))}
    </dl>
  );
}

function Problem({ children }: { readonly children: string | undefined }) {
  return children === undefined ? null : (
    <p className="error small" role="alert">
      {children}
    </p>
  );
}

function Download({ view, online }: { readonly view: BackupView; readonly online: boolean }) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string>();
  const [error, setError] = useState<string>();
  const download = async () => {
    setBusy(true);
    setSaid(undefined);
    setError(undefined);
    const started = await startBackup();
    setBusy(false);
    if ("error" in started) return setError(started.error);
    // The answer is a file, so the browser saves it and the page stays.
    location.assign(started.url);
    setSaid("Your browser is saving it. Keep the page open until it's done.");
  };
  return (
    <>
      <button
        type="button"
        className="primary"
        data-usage="backup-download"
        disabled={busy || !online}
        onClick={() => void download()}
      >
        {busy ? "Waiting for your passkey…" : "Download a backup"}
      </button>
      {said && (
        <p className="muted small" role="status">
          {said}
        </p>
      )}
      <Problem>{error}</Problem>
      <Inside
        rows={[
          ["Notes, as the markdown you wrote", count(view.notes)],
          ["Versions of them, from the last 30 days", count(view.versions)],
          [
            "Files, passports and scans included",
            view.files === 0 ? "0" : `${count(view.files)} · ${fileSize(view.bytes)}`,
          ],
          ["What you checked, your types and settings", "all"],
        ]}
      />
      {view.missing > 0 && (
        <p className="warn small">
          {many(view.missing, "file")} can't be found in storage. The backup names{" "}
          {view.missing === 1 ? "it" : "them"} in README.txt.
        </p>
      )}
      <p className="warn small">
        The file isn't encrypted, and it holds everything above. Keep it somewhere private.
      </p>
      <p className="muted small">
        Not inside: saved passwords and ID numbers (it lists their names), and what each agent may do.
        {view.proposals > 0 &&
          ` ${many(view.proposals, "suggestion")} still ${view.proposals === 1 ? "waits" : "wait"} in Proposals, and ${view.proposals === 1 ? "isn't" : "aren't"} inside either.`}
      </p>
    </>
  );
}

type Step =
  | { readonly at: "choose"; readonly error?: string }
  | { readonly at: "reading" }
  | { readonly at: "check"; readonly backup: OpenBackup; readonly error?: string }
  | { readonly at: "sending"; readonly backup: OpenBackup; readonly sent: number }
  | { readonly at: "done"; readonly restored: Restored };

function Done({ restored }: { readonly restored: Restored }) {
  const { notes, files, unchecked, secrets } = restored;
  return (
    <div role="status">
      <h2>
        {many(notes, "note")} and {many(files, "file")} are back
      </h2>
      <p>Connect your agents and laptops again: what they could do wasn't restored.</p>
      {secrets.length > 0 && <p>Save these again on the Secrets page: {secrets.join(", ")}.</p>}
      {unchecked > 0 && (
        <p className="warn">
          This backup was changed after Kipi made it, or came from somewhere else. {many(unchecked, "note")}{" "}
          lost the mark that you checked {unchecked === 1 ? "it" : "them"}, and every note came back
          sensitive.
        </p>
      )}
    </div>
  );
}

function Restore({
  view,
  online,
  onDone,
}: {
  readonly view: BackupView;
  readonly online: boolean;
  readonly onDone: () => void;
}) {
  const [step, setStep] = useState<Step>({ at: "choose" });
  const picker = useRef<HTMLInputElement>(null);
  const running = useRef<AbortController>(undefined);
  useEffect(() => () => running.current?.abort(), []);

  const choose = async (file: File | undefined) => {
    if (!file) return;
    setStep({ at: "reading" });
    try {
      setStep({ at: "check", backup: await openBackup(file) });
    } catch (error) {
      setStep({
        at: "choose",
        error: error instanceof NotABackup ? error.message : "This file couldn't be read. Choose it again.",
      });
    }
  };
  const start = async (backup: OpenBackup) => {
    const controller = new AbortController();
    running.current = controller;
    const answer = await restore(backup, {
      signal: controller.signal,
      sent: (sent) => setStep({ at: "sending", backup, sent }),
    });
    if (answer === "stopped") {
      await stopRestore();
      return setStep({ at: "choose" });
    }
    if ("error" in answer) return setStep({ at: "check", backup, error: answer.error });
    setStep({ at: "done", restored: answer });
    onDone();
  };

  switch (step.at) {
    case "done":
      return <Done restored={step.restored} />;
    case "choose":
    case "reading":
      return (
        <>
          <h2>Restore</h2>
          <p className="muted small">
            {view.empty
              ? "Choose the zip Kipi gave you. It's read on this device first, and nothing is sent until you say so."
              : `Into an empty Kipi only. This one has ${many(view.notes, "note")}.`}
          </p>
          <input
            ref={picker}
            type="file"
            accept=".zip,application/zip"
            hidden
            aria-label="Backup file"
            onChange={(event) => {
              void choose(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
          <button
            type="button"
            disabled={!view.empty || !online || step.at === "reading"}
            onClick={() => picker.current?.click()}
          >
            {step.at === "reading" ? "Reading…" : "Choose a backup"}
          </button>
          <Problem>{step.at === "choose" ? step.error : undefined}</Problem>
        </>
      );
    case "check": {
      const { backup } = step;
      return (
        <>
          <h2>Backup from {day(backup.at)}</h2>
          <Inside
            rows={[
              ["Notes", count(backup.notes)],
              ["Versions of them", count(backup.versions)],
              ["Files", backup.files === 0 ? "0" : `${count(backup.files)} · ${fileSize(backup.bytes)}`],
              ["Missing files", backup.missing.length === 0 ? "none" : count(backup.missing.length)],
            ]}
          />
          {backup.missing.length > 0 && <p className="warn small">{backup.missing.join(", ")}</p>}
          <div className="decide">
            <button
              type="button"
              className="primary"
              data-usage="backup-restore"
              disabled={!online}
              onClick={() => void start(backup)}
            >
              Restore with your passkey
            </button>
            <button type="button" onClick={() => setStep({ at: "choose" })}>
              Cancel
            </button>
          </div>
          <Problem>{step.error}</Problem>
        </>
      );
    }
    case "sending": {
      const total = step.backup.each.length;
      return (
        <>
          <div className="running">
            <h2 role="status">
              {step.sent < total
                ? `${count(step.sent)} of ${many(total, "file")}`
                : "Putting your notes back…"}
            </h2>
            {step.sent < total && (
              <button type="button" onClick={() => running.current?.abort()}>
                Stop
              </button>
            )}
          </div>
          <Bar value={step.sent} max={Math.max(1, total)} label="Files sent" />
          <p className="muted small">
            Your notes appear together at the end. Stop now and this Kipi stays empty.
          </p>
        </>
      );
    }
  }
}

export function Backup() {
  const { status } = useRecord();
  const [again, setAgain] = useState(0);
  const loaded = useLoad(
    `backup ${again}`,
    async (signal) => {
      const answer = await loadBackup(signal);
      return answer.kind === "ok" ? answer.value : ("failed" as const);
    },
    "backup",
  );
  const online = status === "live";
  return (
    <section className="backup">
      <header className="pane-head">
        <h1>Backup</h1>
        <p className="muted">
          Kipi keeps earlier versions of a note for 30 days. A backup keeps them as long as you keep the file.
        </p>
      </header>
      {loaded === undefined ? (
        <ListLoading label="Loading your backup" />
      ) : loaded === "failed" ? (
        <p className="muted" role="alert">
          {online ? "Backup couldn't load. " : "Backup needs you to be online. "}
          <button type="button" onClick={() => setAgain((n) => n + 1)}>
            Try again
          </button>
        </p>
      ) : (
        <>
          <div>
            <Download view={loaded} online={online} />
          </div>
          <div className="restore">
            <Restore view={loaded} online={online} onDone={() => setAgain((n) => n + 1)} />
          </div>
        </>
      )}
    </section>
  );
}
