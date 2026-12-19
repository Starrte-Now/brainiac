import { parseNote } from "@brainiac/core";
import { Link, useLocation } from "@tanstack/react-router";

import { fieldsOf, typeLabel, typeSpec } from "../fields.ts";
import { fileOf, notesOf, OFFLINE_SENSITIVE, useRecord } from "../record.ts";
import { AgentAccess } from "./AgentAccess.tsx";
import { BodyEditor } from "./BodyEditor.tsx";
import { DeleteNote, DeletedLink } from "./DeleteNote.tsx";
import { CheckProfiles, NoteDrift } from "./Drift.tsx";
import { FieldForm } from "./FieldForm.tsx";
import { FileFacts, FileView, KindForm, ShareForm, showable } from "./FilePane.tsx";
import { fileLabel } from "./Files.tsx";
import { MoveForm } from "./MoveForm.tsx";
import { NotePrivacy } from "./NotePrivacy.tsx";
import { titleTransition } from "./Overview.tsx";
import { Pip } from "./Pip.tsx";
import { Requirements } from "./Requirements.tsx";
import { SyncState } from "./SyncState.tsx";

/** Keeps the pane's scroll padding at the sticky header's height, so a field reached by Tab is never under it. */
function stickyHead(head: HTMLElement | null) {
  const pane = head?.closest<HTMLElement>(".main");
  if (!head || !pane) return;
  const sized = new ResizeObserver(() => pane.style.setProperty("--note-head", `${head.offsetHeight}px`));
  sized.observe(head);
  return () => {
    sized.disconnect();
    pane.style.removeProperty("--note-head");
  };
}

/** One note: its type and title, its fields beside its body (and its file, for a sidecar), editable. */
export function NotePane({ noteId }: { readonly noteId: string }) {
  const { client, manifest, status, files, proposals } = useRecord();
  const returning = useLocation({ select: (location) => location.pathname === "/" });
  const raw = client?.working(noteId);
  const remote = client?.state.remote.get(noteId);
  // The outgoing pane can still be mounted after sync removes the note and navigation starts.
  if (
    (raw === undefined && (remote || returning)) ||
    client?.state.pending.some((p) => p.noteId === noteId && p.change.kind === "delete")
  )
    return (
      <p className="empty" role="status">
        {status === "live" ? "Deleting…" : "Waiting to delete when online."}
      </p>
    );
  if (!client || raw === undefined || !remote)
    return (
      <div className="empty">
        {status === "loading" || status === "connecting" ? (
          <Pip sticker="thinking" say="Loading…" />
        ) : (
          <>
            <Pip sticker="detective" say="No such note. It may have moved or been deleted." />
            <DeletedLink />
          </>
        )}
      </div>
    );
  let data: Readonly<Record<string, unknown>>;
  try {
    data = parseNote(raw).data;
  } catch (error) {
    return <p className="empty error">This note's front-matter can't be read: {String(error)}</p>;
  }
  const title = typeof data["title"] === "string" ? data["title"] : remote.path;
  // A sensitive note's edits save online only (fields.ts, `savesOnline`), so offline it can only be read.
  const readOnly = remote.class === "sensitive" && status !== "live";
  const file = fileOf(files, remote.path, data["file"]);
  // An application's requirements show as a checklist of their own, judged, rather than as a field's text.
  const application = data["type"] === "Application";
  // A change an agent proposed for this note is easy to miss from the note itself.
  const waiting =
    proposals?.filter((proposal) => proposal.items.some((item) => item.noteId === noteId)).length ?? 0;
  return (
    <article className="note">
      <header className="pane-head" ref={stickyHead}>
        <div className="path">{remote.path}</div>
        <h1 style={titleTransition(noteId)}>{title}</h1>
        <span className="badge">
          {typeof data["type"] === "string" ? typeLabel(data["type"]) : "No type"}
        </span>
        {remote.class === "sensitive" && <span className="badge sensitive">sensitive</span>}
        <SyncState client={client} noteId={noteId} />
        {waiting > 0 && (
          <Link className="sync-state waits" to="/proposals">
            {waiting === 1
              ? "A change to it waits in Proposals"
              : `${waiting} changes to it wait in Proposals`}
          </Link>
        )}
        {readOnly && <p className="sync-state warn">{OFFLINE_SENSITIVE}</p>}
        {data["type"] === "Profile" && <CheckProfiles />}
        <NoteDrift client={client} manifest={manifest} noteId={noteId} />
        {file && (
          <div className="file-facts">
            <Link className="small" to="/files/$fileId" params={{ fileId: file.sha256 }}>
              {fileLabel(file)}
            </Link>{" "}
            <FileFacts file={file} />
          </div>
        )}
      </header>
      <div className="note-grid">
        {/* The note's own values first, so a phone opens on them; where it lives and how to remove it come after. */}
        <FieldForm
          fields={fieldsOf(data, manifest).filter((f) => !(application && f.name === "requirements"))}
          client={client}
          noteId={noteId}
          manifest={manifest}
          schema={typeSpec(manifest, data["type"]) !== undefined}
          disabled={readOnly}
        />
        <div className="note-main">
          {application && (
            <Requirements
              client={client}
              manifest={manifest}
              application={{ id: noteId, path: remote.path, data }}
              live={status === "live"}
              disabled={readOnly}
            />
          )}
          {file && <FileView file={file} />}
          <BodyEditor key={noteId} client={client} noteId={noteId} readOnly={readOnly} />
        </div>
        <div className="note-side">
          {remote.class === "sensitive" && (
            <NotePrivacy
              key={`${noteId}:sensitive`}
              noteId={noteId}
              noteClass={remote.class}
              rev={remote.rev}
              hasFile={file !== undefined}
              online={status === "live"}
            />
          )}
          {file && <KindForm key={file.sha256} file={file} />}
          {/* A photo or scan no model can take, or a PDF awaiting its first reading, isn't offered for sharing; one shared before can still be stopped. */}
          {file && showable(file) && (file.shared || (file.pageImages !== "pending" && !file.unreadable)) && (
            <ShareForm file={file} />
          )}
          {file && <AgentAccess key={noteId} noteId={noteId} file={file} />}
          <MoveForm
            key={`${noteId} ${remote.path}`}
            noteId={noteId}
            path={remote.path}
            rev={remote.rev}
            paths={notesOf(client).map((note) => note.path)}
            online={status === "live"}
          />
          {remote.class === "normal" && (
            <NotePrivacy
              key={`${noteId}:normal`}
              noteId={noteId}
              noteClass={remote.class}
              rev={remote.rev}
              hasFile={file !== undefined}
              online={status === "live"}
            />
          )}
          <section className="fields note-actions" aria-label="Delete">
            <DeleteNote
              client={client}
              noteId={noteId}
              title={title}
              details={file && { linkedFile: fileLabel(file) }}
              online={status === "live"}
            />
          </section>
        </div>
      </div>
    </article>
  );
}
