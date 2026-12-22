import { parseNote } from "@kipi/core";
import type { Fields } from "@kipi/core";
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
import { SearchGap } from "./SearchGap.tsx";
import { SyncState } from "./SyncState.tsx";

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

export function NotePane({ noteId }: { readonly noteId: string }) {
  const { client, manifest, status, files, proposals } = useRecord();
  const returning = useLocation({ select: (location) => location.pathname === "/" });
  const raw = client?.working(noteId);
  const remote = client?.state.remote.get(noteId);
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
  let data: Fields;
  try {
    data = parseNote(raw).data;
  } catch (error) {
    return <p className="empty error">This note's front-matter can't be read: {String(error)}</p>;
  }
  const title = typeof data["title"] === "string" ? data["title"] : remote.path;
  const readOnly = remote.class === "sensitive" && status !== "live";
  const file = fileOf(files, remote.path, data["file"]);
  const application = data["type"] === "Application";
  const waiting =
    proposals?.filter((proposal) => proposal.items.some((item) => item.noteId === noteId)).length ?? 0;
  return (
    <article className="note">
      <SearchGap key={`${noteId}:${remote.rev}`} noteId={noteId} online={status === "live"} />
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
