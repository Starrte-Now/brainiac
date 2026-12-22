import { Link } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useState } from "react";

import { ask, errorOf, jsonPost } from "../ask.ts";
import { useSearchGaps } from "../search-gaps.ts";

const NAMED = 5;
const CHECK_MS = 3_000;

/** The overview's line of notes search can't find. */
export function MissingFromSearch({ online }: { readonly online: boolean }) {
  const { gaps } = useSearchGaps(online);
  const failed = gaps?.failed.filter((note) => note.found === "nothing") ?? [];
  if (failed.length === 0) return null;
  return (
    <p className="waiting">
      Missing from search:
      {failed.slice(0, NAMED).map((note) => (
        <Link key={note.id} to="/n/$noteId" params={{ noteId: note.id }}>
          {note.title || note.path}
        </Link>
      ))}
      {failed.length > NAMED && <span>{failed.length - NAMED} more</span>}
    </p>
  );
}

/** The strip above a note whose indexing failed. Keyed by revision: an edit gives the note a new job of its own. */
export function SearchGap({ noteId, online }: { readonly noteId: string; readonly online: boolean }) {
  const { gaps, settled, again, started } = useSearchGaps(online, noteId);
  const [retried, setRetried] = useState(false);
  const [error, setError] = useState<string>();
  const [asking, setAsking] = useState(false);
  const failed = gaps?.failed.find((note) => note.id === noteId);
  const running = retried && !failed && gaps?.pending.includes(noteId) === true;
  const check = useEffectEvent(again);
  useEffect(() => {
    // Asking again before the last answer would cancel a request still on its way.
    if (!running || !settled) return;
    const timer = setTimeout(() => check(), CHECK_MS);
    return () => clearTimeout(timer);
  }, [running, settled]);
  const retry = async () => {
    setError(undefined);
    setAsking(true);
    const answer = await ask(`/api/notes/${noteId}/reindex`, jsonPost({}));
    setAsking(false);
    if (answer.kind !== "ok") return setError(errorOf(answer, "That didn't start. Try again."));
    setRetried(true);
    started(noteId);
  };
  if (running)
    return (
      <p className="search-gap" role="status">
        Indexing this note again. Search will find it shortly.
      </p>
    );
  if (!failed) return null;
  return (
    <div className="search-gap" role="status">
      <span>
        {failed.found === "nothing" ? (
          <>
            <b>Search can't find this note.</b> Indexing failed.
          </>
        ) : (
          <>
            <b>Search finds this note by its words, but may miss some of its meaning.</b> Indexing failed.
          </>
        )}
        {error && <span role="alert"> {error}</span>}
      </span>
      <button type="button" disabled={asking} onClick={() => void retry()}>
        Retry
      </button>
    </div>
  );
}
