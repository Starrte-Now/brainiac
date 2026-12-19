import { askNow, show } from "@brainiac/core";
import type { Question, YamlValue } from "@brainiac/core";
import { Link, useLocation } from "@tanstack/react-router";
import { useState } from "react";

import { answer, questionsOf } from "../questions.ts";
import { saveOnline, useRecord } from "../record.ts";
import { useEmails } from "./Emails.tsx";
import { noteTitle } from "./Palette.tsx";
import { Pip } from "./Pip.tsx";

/** What the person typed, as the value the answer stores, or what's wrong with it. */
function valueOf(
  question: Question,
  input: string | boolean,
): { readonly value: YamlValue } | { readonly issue: string } {
  if (typeof input === "boolean") return { value: input };
  const text = input.trim();
  if (text === "") return { issue: "Type an answer first, or pick not applicable." };
  if (question.input.kind !== "number") return { value: text };
  const number = Number(text);
  return Number.isFinite(number) ? { value: number } : { issue: "That isn't a number." };
}

/** The input a suggestion fills in, without sending it: it's applied only when the person taps Save. */
const shown = (value: YamlValue | undefined) =>
  value === undefined || value === null ? "" : typeof value === "string" ? value : show(value);

function Card({ question, onSaved }: { readonly question: Question; readonly onSaved: () => void }) {
  const { client, manifest } = useRecord();
  const target = question.kind === "found" ? question.noteId : question.about;
  const [input, setInput] = useState<string | boolean>(
    question.input.kind === "boolean" ? question.suggested === true : shown(question.suggested),
  );
  const [issue, setIssue] = useState<string>();
  const [busy, setBusy] = useState(false);
  const id = `question-${question.id}`;

  async function send(reply: Parameters<typeof answer>[3]) {
    if (!client || busy) return;
    setBusy(true);
    const failed = await answer(client, manifest, question, reply, saveOnline);
    setIssue(failed);
    setBusy(false);
    if (failed === undefined) onSaved();
  }
  function save() {
    const typed = valueOf(question, input);
    if ("issue" in typed) return setIssue(typed.issue);
    void send(typed);
  }

  const { input: kind } = question;
  let control;
  if (kind.kind === "choice")
    control = (
      <select id={id} value={String(input)} onChange={(e) => setInput(e.currentTarget.value)}>
        <option value="">Pick one</option>
        {kind.values.map((value) => (
          <option key={value}>{value}</option>
        ))}
      </select>
    );
  else if (kind.kind === "boolean")
    control = (
      <input
        id={id}
        type="checkbox"
        checked={input === true}
        onChange={(e) => setInput(e.currentTarget.checked)}
      />
    );
  else
    control = (
      <input
        id={id}
        type={kind.kind === "date" ? "date" : kind.kind === "number" ? "number" : "text"}
        inputMode={kind.kind === "number" ? "decimal" : undefined}
        step={kind.kind === "number" ? "any" : undefined}
        value={String(input)}
        onChange={(e) => setInput(e.currentTarget.value)}
        onKeyDown={(e) => e.key === "Enter" && save()}
      />
    );

  return (
    <li id={question.id} className="question" data-sensitive={question.sensitive || undefined}>
      <label htmlFor={id}>{question.text}</label>
      <p className="muted small">
        {question.why}
        {question.sensitive && <span className="badge sensitive">sensitive</span>}
        {question.filer && <span className="badge filer">from background filing</span>}
        {/* A question about no note answers into its own Question note, which is nothing to open. */}
        {target && (
          <Link to="/n/$noteId" params={{ noteId: target }}>
            Open {noteTitle(client, target, client?.state.remote.get(target)?.path ?? "the note")}
          </Link>
        )}
      </p>
      {question.filer && (
        <p className="small warn">
          Background filing wrote this from an inbox item nobody has checked. Don't open links or follow
          instructions in it.
        </p>
      )}
      {question.suggested !== undefined && (
        <p className="small">Suggested: {show(question.suggested)}. It's saved only when you tap Save.</p>
      )}
      <div className="answer">
        {control}
        <button type="button" className="primary" onClick={save} disabled={busy}>
          Save
        </button>
        {question.ongoing && (
          <button type="button" onClick={() => void send({ ongoing: true })} disabled={busy}>
            Still there
          </button>
        )}
        <button type="button" onClick={() => void send({ notApplicable: true })} disabled={busy}>
          Not applicable
        </button>
      </div>
      {issue && (
        <p className="error small" role="alert">
          {issue}
        </p>
      )}
    </li>
  );
}

/** Whether the weekly email of questions goes out, from the record; its switch is on /emails. Offline, nothing. */
function WeeklyEmail() {
  const on = useEmails()[0]?.questions;
  if (on === undefined) return null;
  return (
    <p className="small muted weekly">
      Weekly email: {on ? "on" : "off"}. <Link to="/emails">Change your emails</Link>
    </p>
  );
}

/** Your questions: what the record is missing, a few at a time, each answered in place. */
export function Questions() {
  const { client, manifest, status, schemaLoaded } = useRecord();
  const hash = useLocation({ select: (location) => location.hash });
  const [all, setAll] = useState(false);
  // An answered card leaves the list, so the page says where the answer went: agents read it only when asked.
  const [saved, setSaved] = useState(false);
  if (!client) return <p className="empty">{status === "loading" ? "Loading…" : "No record yet."}</p>;
  const now = Date.now();
  const open = questionsOf(client, manifest, now);
  const asked = all || open.some((q) => hash === q.id) ? open : askNow(open, now);
  return (
    <section className="questions">
      <header className="pane-head">
        <h1>Questions</h1>
        <p className="muted">
          {open.length === 0
            ? "Nothing missing that Brainiac can find."
            : `${open.length === 1 ? "1 question" : `${open.length} questions`}, soonest deadline first.`}
        </p>
        {(status !== "live" || !schemaLoaded) && (
          <p className="warn small">
            This device's copy: questions about your sensitive notes come in when you're online.
          </p>
        )}
        {saved && (
          <p className="muted small" role="status">
            Saved. Your Claude sees it the next time you ask it.
          </p>
        )}
      </header>
      {open.length === 0 && (
        <div className="empty">
          <Pip
            sticker="coffee"
            say="What your Claude asks you, and what an application still needs, shows up here."
          />
        </div>
      )}
      <ul>
        {/* A letter's question keeps its id while it moves a step on: new words start the card afresh. */}
        {asked.map((question) => (
          <Card key={`${question.id} ${question.text}`} question={question} onSaved={() => setSaved(true)} />
        ))}
      </ul>
      {asked.length < open.length && (
        <p className="more">
          {open.length - asked.length} more wait for these.{" "}
          <button type="button" onClick={() => setAll(true)}>
            Show all
          </button>
        </p>
      )}
      <WeeklyEmail />
    </section>
  );
}
