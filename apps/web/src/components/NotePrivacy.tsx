import type { PlanItem } from "@kipi/core";
import { Link } from "@tanstack/react-router";
import { Fragment, useState } from "react";

import { approvePlan } from "../approve.ts";
import { ask, errorOf, jsonPost } from "../ask.ts";
import type { NotePrivacyView, PrivacyNoteRef } from "../decode.ts";
import { privacyViewOf } from "../decode.ts";
import { useLoad } from "../load.ts";
import { kindName } from "../names.ts";
import { ApproveButton, Plan } from "./Approval.tsx";

export type { NotePrivacyView } from "../decode.ts";

function NoteLinks({ notes }: { readonly notes: ReadonlyArray<PrivacyNoteRef> }) {
  return (
    <>
      {notes.map((note, i) => (
        <Fragment key={note.id}>
          {i > 0 && ", "}
          <Link to="/n/$noteId" params={{ noteId: note.id }}>
            {note.title}
          </Link>
        </Fragment>
      ))}
    </>
  );
}

function Fields({ fields }: { readonly fields: ReadonlyArray<string> }) {
  return (
    <>
      {fields.map((field, i) => (
        <Fragment key={field}>
          {i > 0 && ", "}
          <code className="font-mono text-fg">{field}</code>
        </Fragment>
      ))}
    </>
  );
}

function Reasons({ view, hasFile }: { readonly view: NotePrivacyView; readonly hasFile: boolean }) {
  const held = view.gradeFields.filter((field) => !field.includes(":"));
  const cited = [
    ...new Set(
      view.gradeFields.flatMap((field) => (field.includes(":") ? [field.split(":").at(-1) ?? field] : [])),
    ),
  ];
  const hasRule =
    view.folder !== null || view.type !== null || view.gradeFields.length > 0 || view.quotes.length > 0;
  return (
    <ul className="m-0 my-1 grid list-none gap-1 p-0 text-xs text-muted">
      {view.folder !== null && (
        <li>
          It's in the sensitive folder <code className="font-mono text-fg">{view.folder}/</code>.
        </li>
      )}
      {view.type !== null && <li>Every {kindName(view.type)} is sensitive.</li>}
      {held.length > 0 && (
        <li>
          Holds {held.length === 1 ? "grade field" : "grade fields"} <Fields fields={held} />.
        </li>
      )}
      {cited.length > 0 && (
        <li>
          Quotes {cited.length === 1 ? "a grade" : "grades"} (<Fields fields={cited} />
          ).
        </li>
      )}
      {view.quotes.length > 0 && (
        <li>
          Quotes sensitive {view.quotes.length === 1 ? "note" : "notes"} <NoteLinks notes={view.quotes} />.
        </li>
      )}
      {!hasRule && <li>{hasFile ? "Uploads start sensitive." : "Marked sensitive."}</li>}
      {hasFile && <li className="text-faint">Its attached file keeps its own privacy class.</li>}
    </ul>
  );
}

type Loaded = NotePrivacyView | "offline" | "error";

export function NotePrivacy({
  noteId,
  noteClass,
  rev,
  hasFile,
  online,
}: {
  readonly noteId: string;
  readonly noteClass: "normal" | "sensitive";
  readonly rev: number;
  readonly hasFile: boolean;
  readonly online: boolean;
}) {
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const [plan, setPlan] = useState<{
    readonly baseRev: number;
    readonly next: "normal" | "sensitive";
    readonly planHash: string;
    readonly items: ReadonlyArray<PlanItem>;
  }>();

  const source = online && noteClass === "sensitive" ? noteId : undefined;
  const details = useLoad<Loaded>(
    source && `${source}:${rev}:${attempt}`,
    async (signal) => {
      const answer = await ask(`/api/notes/${noteId}/privacy`, { signal }, privacyViewOf);
      if (answer.kind === "offline") return "offline";
      return answer.kind === "ok" ? answer.value : "error";
    },
    source,
  );
  const loaded = online ? details : "offline";

  const send = (next: "normal" | "sensitive", baseRev: number, approvalId?: string) =>
    ask(`/api/notes/${noteId}/classify`, jsonPost({ class: next, baseRev, approvalId }));

  const classify = async (next: "normal" | "sensitive") => {
    setBusy(true);
    setPlan(undefined);
    setMessage(undefined);
    try {
      const answer = await send(next, rev);
      if (answer.kind === "refused" && answer.status === 409 && "planHash" in answer) {
        setPlan({ baseRev: rev, next, planHash: answer.planHash, items: answer.items });
        return;
      }
      if (answer.kind !== "ok")
        setMessage(
          answer.kind === "offline"
            ? "You're offline, so its privacy didn't change."
            : errorOf(answer, "Its privacy didn't change."),
        );
    } finally {
      setBusy(false);
    }
  };

  const approve = async () => {
    if (!plan) return undefined;
    const approved = await approvePlan(plan.planHash, plan.items);
    if ("error" in approved) return approved;
    const answer = await send(plan.next, plan.baseRev, approved.approvalId);
    if (answer.kind !== "ok") {
      const error = errorOf(answer, "Its privacy didn't change.");
      if (answer.kind === "refused" && answer.status === 409) {
        setPlan(undefined);
        setMessage(error);
        return undefined;
      }
      return { error };
    }
    setPlan(undefined);
    setMessage(undefined);
    return undefined;
  };

  const activePlan = plan && plan.baseRev === rev ? plan : undefined;

  if (noteClass === "normal") {
    return (
      <section className="fields" aria-label="Privacy">
        <p className="small muted">
          Once it's sensitive, only you can see it, and an AI you let see sensitive notes.
        </p>
        <button type="button" disabled={!online || busy} onClick={() => void classify("sensitive")}>
          Make sensitive
        </button>
        {message && <p role="alert">{message}</p>}
        {activePlan && (
          <div className="approval" role="status">
            <p>
              Making this note sensitive makes the questions about it sensitive too, and a change to that many
              notes needs your passkey.
            </p>
            <Plan items={activePlan.items} />
            <ApproveButton approve={approve} />
          </div>
        )}
      </section>
    );
  }

  const view = typeof loaded === "object" ? loaded : undefined;
  const quotedBy = view?.quotedBy ?? [];

  return (
    <section className="fields" aria-label="Privacy">
      <h2>Privacy</h2>
      <p className="muted">Sensitive: only you can see it, and an AI you let see sensitive notes.</p>
      {view && <Reasons view={view} hasFile={hasFile} />}
      {loaded === "offline" && (
        <p className="small muted">Why this note is sensitive loads when you're online.</p>
      )}
      {loaded === "error" && (
        <>
          <p className="small muted">Privacy details couldn't load.</p>
          <button type="button" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </button>
        </>
      )}
      {quotedBy.length > 0 && (
        <p className="small muted">
          {quotedBy.length === 1
            ? "1 sensitive note quotes this one"
            : `${quotedBy.length} sensitive notes quote this one`}{" "}
          (<NoteLinks notes={quotedBy} />
          ).{" "}
          {quotedBy.length === 1
            ? "It stays sensitive until you loosen it too."
            : "They stay sensitive until you loosen them too."}
        </p>
      )}
      <button type="button" disabled={!online || busy || !view} onClick={() => void classify("normal")}>
        Make normal
      </button>
      {!online && <p className="small muted">Changing privacy needs the record online.</p>}
      {message && <p role="alert">{message}</p>}
      {activePlan && view && (
        <div className="approval" role="status">
          <p>
            Making this note normal needs your passkey.
            {quotedBy.length > 0
              ? " Sensitive notes that quote it stay sensitive until you loosen them too."
              : ""}
          </p>
          <Plan items={activePlan.items} />
          <ApproveButton approve={approve} />
        </div>
      )}
    </section>
  );
}
