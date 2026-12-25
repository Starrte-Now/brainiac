import type { DeletedNote } from "@kipi/core";
import type { SyncClient } from "@kipi/sync";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "../toast.tsx";
import { useEffect, useState } from "react";

import { afterNoteChange, loadDeleted, useRecord } from "../record.ts";
import { Clear } from "./Clear.tsx";
import { ListLoading } from "./Loading.tsx";
import { Say } from "./Say.tsx";
import { SyncState } from "./SyncState.tsx";
import { useAutoAnimate } from "@formkit/auto-animate/react";
import { LIST } from "../motion.ts";

const forTombstone = (note: DeletedNote, client: SyncClient | undefined) =>
  client?.state.blocked
    .get(note.id)
    ?.findLast(({ change }) => change.kind === "restore" && change.rev === note.rev);

const DAY_MS = 24 * 60 * 60_000;
const daysLeft = (expiresAt: number, now: number) => {
  const days = Math.max(1, Math.ceil((expiresAt - now) / DAY_MS));
  return days === 1 ? "Gone for good tomorrow" : `Gone for good in ${days} days`;
};

function RestoreRow({
  now,
  note,
  client,
  live,
}: {
  readonly now: number;
  readonly note: DeletedNote;
  readonly client: SyncClient;
  readonly live: boolean;
}) {
  const blocked = forTombstone(note, client);
  const alternative = blocked?.restoreFailure;
  const pending = client.state.pending.some(
    ({ noteId, change }) => noteId === note.id && change.kind === "restore",
  );
  const navigate = useNavigate();
  const restore = (rename?: number) => {
    client.dismiss(note.id);
    client.restore(note.id, note.rev, rename);
    afterNoteChange(client, note.id, "restore", () => {
      toast.success(`Restored ${note.file ?? note.title ?? note.path}`, {
        duration: 6000,
        action: {
          label: "Open",
          onClick: () => void navigate({ to: "/n/$noteId", params: { noteId: note.id } }),
        },
      });
    });
  };
  return (
    <li>
      <div>
        <strong>{note.file ?? note.title ?? note.path}</strong>
        <div className="muted small">{daysLeft(note.expiresAt, now)}</div>
      </div>
      {blocked?.needsApproval ? (
        <SyncState client={client} noteId={note.id} />
      ) : alternative && "rename" in alternative ? (
        <div>
          <p role="status">
            The original path is taken. Restore this note as <span className="path">{alternative.path}</span>.
          </p>
          <button type="button" disabled={!live || pending} onClick={() => restore(alternative.rename)}>
            Restore with new name
          </button>
        </div>
      ) : (
        <>
          <button type="button" disabled={!live || pending} onClick={() => restore()}>
            {pending ? "Restoring…" : "Restore"}
          </button>
          {blocked && <p role="alert">{blocked.reason}</p>}
        </>
      )}
    </li>
  );
}

export function RecentlyDeleted() {
  const { client, status } = useRecord();
  const [notes, setNotes] = useState<ReadonlyArray<DeletedNote>>();
  const [error, setError] = useState(false);
  const [list] = useAutoAnimate<HTMLUListElement>(LIST);
  const [now, setNow] = useState(Date.now);
  const cursor = status === "live" ? (client?.state.cursor ?? 0) : undefined;
  useEffect(() => {
    if (cursor === undefined) return;
    const request = new AbortController();
    void loadDeleted(request.signal).then(
      (deleted) => {
        if (request.signal.aborted) return;
        setNotes(deleted);
        setNow(Date.now());
        setError(false);
      },
      () => {
        if (!request.signal.aborted) setError(true);
      },
    );
    return () => request.abort();
  }, [cursor]);
  const expires = notes?.reduce(
    (soonest, note) => (note.expiresAt > now ? Math.min(soonest, note.expiresAt) : soonest),
    Infinity,
  );
  useEffect(() => {
    if (expires === undefined || !Number.isFinite(expires)) return;
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.min(expires - Math.max(now, Date.now()), 2 ** 31 - 1),
    );
    return () => clearTimeout(timer);
  }, [expires, now]);
  const visible = notes?.filter((note) => {
    const failure = forTombstone(note, client)?.restoreFailure;
    return note.expiresAt > now && !client?.state.remote.has(note.id) && !(failure && "gone" in failure);
  });
  if (visible?.length === 0 && !error && status === "live")
    return (
      <Clear title="Nothing to restore." art="empty">
        <Say>What you delete waits here for 30 days, with its files.</Say>
      </Clear>
    );
  return (
    <section className="recently-deleted">
      <header className="pane-head">
        <h1>Recently deleted</h1>
        <p className="muted">Deleted notes and their files can be restored for 30 days.</p>
      </header>
      {status === "offline" && (
        <p className="empty" role="status">
          Go online to restore deleted notes.
        </p>
      )}
      {error && (
        <p className="empty" role="alert">
          Recently deleted notes couldn't be loaded.
        </p>
      )}
      {!error && status !== "offline" && !visible && <ListLoading label="Loading what you deleted" />}
      {client && visible && visible.length > 0 && (
        <ul ref={list}>
          {visible.map((note) => (
            <RestoreRow key={note.id} now={now} note={note} client={client} live={status === "live"} />
          ))}
        </ul>
      )}
    </section>
  );
}
