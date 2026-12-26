import { askNow, show } from "@kipi/core";
import type { Question, YamlValue } from "@kipi/core";
import { Link, useLocation } from "@tanstack/react-router";
import { useState } from "react";

import { choiceLabel } from "../names.ts";
import { answer, questionsOf } from "../questions.ts";
import { saveOnline, useRecord } from "../record.ts";
import { Clear } from "./Clear.tsx";
import { PageLoading } from "./Loading.tsx";
import { useEmails } from "./Emails.tsx";
import { noteTitle } from "./Palette.tsx";
import { Say } from "./Say.tsx";
import { Pick, Tickbox } from "./Pick.tsx";
import { useAutoAnimate } from "@formkit/auto-animate/react";
import { LIST } from "../motion.ts";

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

const shown = (value: YamlValue | undefined) =>
  value === undefined || value === null ? "" : typeof value === "string" ? value : show(value);

export function QuestionCard({
  question,
  onSaved,
}: {
  readonly question: Question;
  readonly onSaved: () => void;
}) {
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
      <Pick
        id={id}
        hotkey="e"
        value={String(input)}
        empty="Pick one"
        options={kind.values.map((value) => ({ value, label: choiceLabel(value) }))}
        onPick={setInput}
      />
    );
  else if (kind.kind === "boolean")
    control = <Tickbox id={id} hotkey="e" checked={input === true} onTick={setInput} />;
  else
    control = (
      <input
        id={id}
        data-key="e"
        type={kind.kind === "date" ? "date" : kind.kind === "number" ? "number" : "text"}
        inputMode={kind.kind === "number" ? "decimal" : undefined}
        step={kind.kind === "number" ? "any" : undefined}
        value={String(input)}
        onChange={(e) => setInput(e.currentTarget.value)}
        onKeyDown={(e) => e.key === "Enter" && save()}
      />
    );

  return (
    <li id={question.id} className="question" data-card data-sensitive={question.sensitive || undefined}>
      <label htmlFor={id}>{question.text}</label>
      <p className="muted small">
        {question.why}
        {question.sensitive && <span className="badge sensitive">sensitive</span>}
        {question.filer && <span className="badge filer">from background filing</span>}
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

function WeeklyEmail() {
  const on = useEmails()[0]?.questions;
  if (on === undefined) return null;
  return (
    <p className="small muted weekly">
      Weekly email: {on ? "on" : "off"}. <Link to="/emails">Change your emails</Link>
    </p>
  );
}

export function Questions() {
  const { client, manifest, status, schemaLoaded } = useRecord();
  const hash = useLocation({ select: (location) => location.hash });
  const [all, setAll] = useState(false);
  const [saved, setSaved] = useState(false);
  const [list] = useAutoAnimate<HTMLUListElement>(LIST);
  const [now] = useState(Date.now);
  if (!client)
    return status === "loading" ? (
      <PageLoading label="Opening your questions" />
    ) : (
      <p className="empty">No record yet.</p>
    );
  const open = questionsOf(client, manifest, now);
  const asked = all || open.some((q) => hash === q.id) ? open : askNow(open, now);
  const partial = (status !== "live" || !schemaLoaded) && (
    <p className="warn small">
      This device's copy: questions about your sensitive notes come in when you're online.
    </p>
  );
  const thanks = saved && (
    <p className="muted small" role="status">
      Saved. Your Claude sees it the next time you ask it.
    </p>
  );
  // With part of the record still on its way, an empty list proves nothing yet.
  if (open.length === 0 && partial)
    return status === "offline" ? (
      <Clear title="Nothing missing on this device.">{partial}</Clear>
    ) : (
      <PageLoading label="Looking for what's missing" />
    );
  if (open.length === 0)
    return (
      <Clear title="Nothing is missing." art="checked">
        <Say>When your record has a gap, Kipi asks about it here.</Say>
        {thanks}
        <WeeklyEmail />
      </Clear>
    );
  return (
    <section className="questions">
      <header className="pane-head">
        <h1>Questions</h1>
        <p className="muted">
          {`${asked.length === 1 ? "1 question" : `${asked.length} questions`}${asked.length < open.length ? " for now" : ""}, soonest deadline first.`}
        </p>
        {partial}
        {thanks}
      </header>
      <ul ref={list}>
        {asked.map((question) => (
          <QuestionCard
            key={`${question.id} ${question.text}`}
            question={question}
            onSaved={() => setSaved(true)}
          />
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
