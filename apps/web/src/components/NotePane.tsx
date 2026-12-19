import { parseNote, pathKey, PathError, resolveFile } from "@brainiac/core";
import { Link } from "@tanstack/react-router";

import { fieldsOf, typeLabel, typeSpec } from "../fields.ts";
import { notesOf, OFFLINE_SENSITIVE, useRecord } from "../record.ts";
import type { FileItem } from "../record.ts";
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

/** The stored file a note's `file:` names, resolved from the note's own folder, as the record resolves it. */
function fileOf(files: ReadonlyArray<FileItem>, path: string, file: unknown): FileItem | undefined {
  if (typeof file !== "string") return undefined;
  let key: string;
  try {
    key = pathKey(resolveFile(path, file));
  } catch (error) {
    if (error instanceof PathError) return undefined;
    throw error;
  }
  return files.find((f) => f.path !== null && pathKey(f.path) === key);
}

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
  const raw = client?.working(noteId);
  const remote = client?.state.remote.get(noteId);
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
          {/* The note's own values first, so a phone opens on them; where it lives and how to remove it come after. */}
          <FieldForm
            fields={fieldsOf(data, manifest).filter((f) => !(application && f.name === "requirements"))}
            client={client}
            noteId={noteId}
            manifest={manifest}
            schema={typeSpec(manifest, data["type"]) !== undefined}
            disabled={readOnly}
          />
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
