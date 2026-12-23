import { Link } from "@tanstack/react-router";
import { useId, useMemo, useState } from "react";
import type { ReactNode, SubmitEvent } from "react";

import { keepProject, projectKept } from "../companies.ts";
import type { CompanyNote, CompanyRecord, Keeping } from "../companies.ts";
import { useLoad } from "../load.ts";
import { textOf } from "./CompanyFields.tsx";

function PartForm({
  kept,
  note,
  company: { view },
  onSent,
  onCancel,
}: {
  readonly kept: Keeping;
  readonly note: CompanyNote;
  readonly company: CompanyRecord;
  readonly onSent: () => void;
  readonly onCancel: () => void;
}) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const typed = (name: "role" | "start" | "end") => {
      const value = form.get(name);
      return typeof value === "string" && value.trim() ? { [name]: value.trim() } : {};
    };
    setBusy(true);
    setError(undefined);
    const done = await keepProject(view.id, note.id, {
      ...typed("role"),
      ...typed("start"),
      ...typed("end"),
    });
    setBusy(false);
    if ("error" in done) return setError(done.error);
    onSent();
  };
  return (
    <form className="fields company-form" onSubmit={(event) => void submit(event)}>
      <label htmlFor={`${id}-role`}>
        <span className="field-name">your part</span>
        {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- the person just pressed the button to type here. */}
        <input id={`${id}-role`} name="role" defaultValue={kept.role} maxLength={120} autoFocus />
      </label>
      <label htmlFor={`${id}-start`}>
        <span className="field-name">from</span>
        <input id={`${id}-start`} name="start" autoComplete="off" placeholder="e.g. 2026-03" />
      </label>
      <label htmlFor={`${id}-end`}>
        <span className="field-name">until, if it's over</span>
        <input id={`${id}-end`} name="end" autoComplete="off" placeholder="e.g. 2026-11" />
      </label>
      <p className="muted small">
        {kept.summary === undefined && textOf(note.data["summary"])
          ? "Only its name goes with this. Its summary has someone's name or email in it, so it stays here."
          : "Its name and what it is for go with this."}{" "}
        Nothing from {view.name} goes into your own record until you accept it.
      </p>
      <div className="decide">
        <button type="submit" disabled={busy}>
          Add to my record
        </button>
        <button type="button" className="ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

/** A project of the company's in the person's own record, for their CV. */
export function KeepProject({
  note,
  company,
}: {
  readonly note: CompanyNote;
  readonly company: CompanyRecord;
}) {
  const { view } = company;
  const [asked, setAsked] = useState(0);
  const [adding, setAdding] = useState(false);
  // Asked again whenever the company is, so coming back from accepting it shows that.
  const key = useMemo(() => ({ company, asked }), [company, asked]);
  const answer = useLoad(key, () => projectKept(view.id, note.id), note.id);
  if (!answer || "error" in answer) return null;
  const kept = answer.value;
  let said: ReactNode;
  if (kept.state === "kept")
    said = (
      <p>
        <Link to="/n/$noteId" params={{ noteId: kept.noteId }}>
          It's in your own record.
        </Link>{" "}
        <span className="muted">
          When its name or what it is for changes here, you get that as a proposal too.
        </span>
      </p>
    );
  else if (kept.state === "waiting")
    said = (
      <p>
        <Link to="/proposals">It waits for you to accept it.</Link>{" "}
        <span className="muted">Nothing from {view.name} goes into your own record until you do.</span>
      </p>
    );
  else if (adding)
    said = (
      <PartForm
        kept={kept}
        note={note}
        company={company}
        onSent={() => {
          setAdding(false);
          setAsked((n) => n + 1);
        }}
        onCancel={() => setAdding(false)}
      />
    );
  else
    said = (
      <>
        <p className="muted">Keep a line about this project in your own record, for your CV.</p>
        <button type="button" onClick={() => setAdding(true)}>
          Add to my record
        </button>
      </>
    );
  return (
    <section className="company-keep" aria-labelledby={`keep-${note.id}`}>
      <h2 id={`keep-${note.id}`}>Your record</h2>
      {said}
    </section>
  );
}
