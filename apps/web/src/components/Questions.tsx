import { askNow, show } from "@kipi/core";
import type { Question, YamlValue } from "@kipi/core";
import { Link, useLocation } from "@tanstack/react-router";
import { useState } from "react";

import { choiceLabel } from "../names.ts";
import { answer, questionsOf } from "../questions.ts";
import { saveOnline, useRecord } from "../record.ts";
import { noteTitle } from "./Palette.tsx";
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

function QuestionCard({ question, onSaved }: { readonly question: Question; readonly onSaved: () => void }) {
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
        <p className="small">Suggested: {show(question.suggested)}. It's saved only when you press Save.</p>
      )}
      <div className="answer">
        {control}
        <button
          type="button"
          // It lights up once there is something to save.
          className={String(input).trim() === "" ? undefined : "primary"}
          onClick={save}
          disabled={busy}
        >
          Save
        </button>
        {question.ongoing && (
          <button type="button" onClick={() => void send({ ongoing: true })} disabled={busy}>
            Still there
          </button>
        )}
        <button
          type="button"
          className="ghost"
          onClick={() => void send({ notApplicable: true })}
          disabled={busy}
        >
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

/** What the record lacks, soonest deadline first. The few that matter now, and the rest when they're asked for. */
export function Questions({ onSaved }: { readonly onSaved: (said: string) => void }) {
  const { client, manifest } = useRecord();
  const hash = useLocation({ select: (location) => location.hash });
  const [all, setAll] = useState(false);
  const [list] = useAutoAnimate<HTMLUListElement>(LIST);
  const [now] = useState(Date.now);
  const open = questionsOf(client, manifest, now);
  const asked = all || open.some((q) => hash === q.id) ? open : askNow(open, now);
  return (
    <section className="questions" id="questions" aria-label="Questions">
      <ul ref={list}>
        {asked.map((question) => (
          <QuestionCard
            key={`${question.id} ${question.text}`}
            question={question}
            onSaved={() => onSaved("Saved. Your AI sees it the next time you ask it.")}
          />
        ))}
      </ul>
      {asked.length < open.length && (
        <p className="more">
          {open.length - asked.length} more can wait.{" "}
          <button type="button" className="ghost" onClick={() => setAll(true)}>
            Show all
          </button>
        </p>
      )}
    </section>
  );
}
