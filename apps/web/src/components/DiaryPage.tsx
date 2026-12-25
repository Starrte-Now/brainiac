import { Check } from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";
import { useDeferredValue, useMemo, useState } from "react";

import { ask, errorOf, jsonPost } from "../ask.ts";
import { dayLabel, dayOf, daysOf, marked, promptForDays, workIn } from "../diary.ts";
import type { Entry } from "../diary.ts";
import { arriving, useRecord, useRecordVersion } from "../record.ts";
import { PageLoading } from "./Loading.tsx";
import { CopyPrompt } from "./CopyPrompt.tsx";
import { Say } from "./Say.tsx";
import { useAutoAnimate } from "@formkit/auto-animate/react";
import { LIST } from "../motion.ts";

const SHOWN = 30;

/** One line to write in, growing with what's in it. It clears once the record has it, and never before. */
function Write({ online, today }: { readonly online: boolean; readonly today: string }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const save = async () => {
    if (text.trim() === "" || busy) return;
    setBusy(true);
    setProblem(undefined);
    const saved = await ask("/api/diary", jsonPost({ date: today, text }));
    setBusy(false);
    if (saved.kind === "ok") setText("");
    else setProblem(errorOf(saved, "That didn't save. It's still here."));
  };
  return (
    <form
      className="diary-write"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <span className="grow" data-value={text}>
        <textarea
          rows={1}
          data-key="e"
          aria-label="What happened today?"
          placeholder={online ? "What happened today?" : "Go online to write."}
          value={text}
          readOnly={busy || !online}
          onChange={(event) => setText(event.currentTarget.value)}
          onKeyDown={(event) => {
            // Enter ends a thought and Shift adds a line. An input method's own Enter only picks a word.
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void save();
          }}
        />
      </span>
      {text.trim() !== "" && (
        <button type="submit" className="primary" disabled={busy || !online}>
          {busy ? "Saving…" : "Save"}
        </button>
      )}
      {problem && <p role="alert">{problem}</p>}
    </form>
  );
}

function EntryText({ entry }: { readonly entry: Entry }) {
  return (
    <li className="diary-entry">
      <p>{marked(entry).map(({ at, text, taken }) => (taken ? <mark key={at}>{text}</mark> : text))}</p>
      {entry.took.length > 0 && (
        <ul aria-label="What your agent took">
          {entry.took.map(({ line, note, said }) => (
            <li key={`${line}:${note?.id ?? ""}:${said}`}>
              <Check size={16} weight="bold" aria-hidden />
              <span>
                {note && (
                  <Link to="/n/$noteId" params={{ noteId: note.id }}>
                    {note.title}
                  </Link>
                )}
                {note && said ? ", " : ""}
                {said}
              </span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function Entries({ entries }: { readonly entries: ReadonlyArray<Entry> }) {
  const [list] = useAutoAnimate<HTMLUListElement>(LIST);
  return (
    <ul ref={list}>
      {entries.map((entry) => (
        <EntryText key={entry.key} entry={entry} />
      ))}
    </ul>
  );
}

/** What someone wrote, day by day, and what their agent took from it. Nobody has to write here: agents file the rest. */
export function DiaryPage() {
  const { client, status } = useRecord();
  const version = useDeferredValue(useRecordVersion());
  const [now] = useState(() => new Date());
  const [giving, setGiving] = useState(false);
  const [all, setAll] = useState(false);
  const today = dayOf(now);
  const { days, work } = useMemo(
    () => ({ days: daysOf(client), work: workIn(client, today.slice(0, 7)) }),
    // oxlint-disable-next-line react-hooks/exhaustive-deps, react/exhaustive-deps, react/memo-dependencies -- `version` stands for the client's own changing state.
    [client, today, version],
  );
  if (!client || (days.length === 0 && arriving(status))) return <PageLoading label="Opening your diary" />;
  const unread = days.filter(({ stretches }) => stretches.some(({ read }) => !read)).map(({ date }) => date);
  const shown = all ? days : days.slice(0, SHOWN);
  return (
    <section className="diary">
      <header className="record-head">
        <h1>Diary</h1>
      </header>
      <Write online={status === "live"} today={today} />
      {days.length === 0 && work.length === 0 && (
        <Say>
          Write a line when something happens, or don't: your agents file the rest. Later, give a few days to
          your Claude, and it takes what matters to where it belongs.
        </Say>
      )}
      {unread.length > 0 && (
        <div className="diary-give">
          {giving ? (
            <div className="hand-over">
              <p>
                Your agent reads {unread.length === 1 ? "this day" : `these ${unread.length} days`} and takes
                what matters to the notes it belongs in. What you wrote stays as it is. It needs to be one you
                let see sensitive notes.
              </p>
              <CopyPrompt prompt={promptForDays(unread)} ready onClose={() => setGiving(false)} />
            </div>
          ) : (
            <>
              <p>
                {unread.length === 1 ? "One day hasn't" : `${unread.length} days haven't`} been gone through
                yet.
              </p>
              <button type="button" className="primary" onClick={() => setGiving(true)}>
                {unread.length === 1 ? "Give it to Claude" : "Give them to Claude"}
              </button>
            </>
          )}
        </div>
      )}
      {shown.map(({ date, stretches }) => (
        <section key={date} className="diary-day" aria-labelledby={`day-${date}`}>
          <h2 id={`day-${date}`}>{dayLabel(date, now)}</h2>
          <div>
            {stretches.map(({ noteId, entries }) => (
              <div key={noteId} className="diary-stretch">
                <Entries entries={entries} />
                <Link to="/n/$noteId" params={{ noteId }} aria-label={`Edit ${dayLabel(date, now)}`}>
                  Edit
                </Link>
              </div>
            ))}
          </div>
        </section>
      ))}
      {days.length > shown.length && (
        <button type="button" className="ghost" onClick={() => setAll(true)}>
          Show older days
        </button>
      )}
      {work.length > 0 && (
        <section className="diary-work" aria-labelledby="diary-work">
          <h2 id="diary-work">Your projects this month</h2>
          {work.map(({ noteId, title, lines }) => (
            <article key={noteId}>
              <h3>
                <Link to="/n/$noteId" params={{ noteId }}>
                  {title}
                </Link>
              </h3>
              <ul>
                {lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </article>
          ))}
        </section>
      )}
    </section>
  );
}
