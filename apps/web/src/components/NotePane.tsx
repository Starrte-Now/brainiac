import { parseNote } from "@kipi/core";
import type { Fields } from "@kipi/core";
import { ArrowLeft } from "@phosphor-icons/react";
import { Link, useLocation } from "@tanstack/react-router";
import { useState } from "react";
import { Skeleton } from "skullet/react";

import { fieldsOf, typeLabel, typeSpec } from "../fields.ts";
import { groupLabel, nameOf } from "../names.ts";
import { arriving, fileOf, notesOf, OFFLINE_SENSITIVE, useRecord } from "../record.ts";
import { AgentAccess } from "./AgentAccess.tsx";
import { BodyEditor } from "./BodyEditor.tsx";
import { Clear } from "./Clear.tsx";
import { DeleteNote, DeletedLink } from "./DeleteNote.tsx";
import { CheckProfiles, NoteDrift } from "./Drift.tsx";
import { DOCUMENT_DETAILS, FieldForm } from "./FieldForm.tsx";
import { FileFacts, FileView, KindForm, ShareForm, showable } from "./FilePane.tsx";
import { fileLabel } from "./Files.tsx";
import { MoveForm } from "./MoveForm.tsx";
import { NotePrivacy } from "./NotePrivacy.tsx";
import { Say } from "./Say.tsx";
import { Proof, proofOf } from "./Proof.tsx";
import { Requirements } from "./Requirements.tsx";
import { SearchGap } from "./SearchGap.tsx";
import { SyncState } from "./SyncState.tsx";
import { TitleEdit } from "./TitleEdit.tsx";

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

function NoteLoading() {
  return (
    <Skeleton loading label="Opening the note">
      <article className="note">
        <header className="pane-head">
          <h1>Bachelor of Science</h1>
          <span className="badge">Education</span>
        </header>
        <div className="note-grid">
          <div className="fields">
            {["Institution", "Degree", "Start", "End"].map((name) => (
              <label key={name} htmlFor={undefined}>
                <span className="field-name">{name}</span>
                <span className="value">Example University</span>
              </label>
            ))}
          </div>
        </div>
      </article>
    </Skeleton>
  );
}

export function NotePane({
  noteId,
  onDeleted,
}: {
  readonly noteId: string;
  /** Given where the note is open beside its list, so it needs no way back there: what puts it away once it's deleted. */
  readonly onDeleted?: () => void;
}) {
  const { client, manifest, status, files, proposals } = useRecord();
  const [on, setOn] = useState<{ noteId: string; field: string; value: string }>();
  const [deleted, setDeleted] = useState(false);
  const left = useLocation({ select: (location) => location.pathname === "/" });
  const returning = onDeleted ? deleted : left;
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
    return arriving(status) ? (
      <NoteLoading />
    ) : (
      <Clear title="That note isn't here." art="gone">
        <Say>It may have moved or been deleted.</Say>
        <DeletedLink />
      </Clear>
    );
  let data: Fields;
  try {
    data = parseNote(raw).data;
  } catch (error) {
    return <p className="empty error">This note's front-matter can't be read: {String(error)}</p>;
  }
  const readOnly = remote.class === "sensitive" && status !== "live";
  const file = fileOf(files, remote.path, data["file"]);
  const title = nameOf(typeof data["title"] === "string" ? data["title"] : remote.path, file);
  const application = data["type"] === "Application";
  const pressed = on?.noteId === noteId ? on : undefined;
  const proof = file
    ? undefined
    : ((pressed && proofOf(client, files, noteId, data, pressed.field)) ??
      proofOf(client, files, noteId, data));
  const waiting =
    proposals?.filter((proposal) => proposal.items.some((item) => item.noteId === noteId)).length ?? 0;
  const fields = fieldsOf(data, manifest);
  const titled = fields.find((field) => field.name === "title");
  return (
    <article className="note" data-proof={(file ?? proof) !== undefined || undefined}>
      <SearchGap key={`${noteId}:${remote.rev}`} noteId={noteId} online={status === "live"} />
      <header className="pane-head" ref={stickyHead}>
        {!onDeleted && typeof data["type"] === "string" && (
          <div>
            {/* A diary day is listed in the diary, not among the data. */}
            {data["type"] === "Diary" ? (
              <Link className="back" data-back to="/diary">
                <ArrowLeft size={16} aria-hidden />
                Diary
              </Link>
            ) : (
              <Link className="back" data-back to="/" hash={data["type"]}>
                <ArrowLeft size={16} aria-hidden />
                {groupLabel(data["type"])}
              </Link>
            )}
          </div>
        )}
        {titled && (
          <TitleEdit
            key={noteId}
            client={client}
            noteId={noteId}
            manifest={manifest}
            field={titled}
            title={title}
            disabled={readOnly}
          />
        )}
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
        {file && <FileFacts file={file} />}
      </header>
      <div className="note-grid">
        <div className="note-main">
          {file && <KindForm key={file.sha256} file={file} />}
          {application && (
            <Requirements
              client={client}
              manifest={manifest}
              application={{ id: noteId, path: remote.path, data }}
              status={status}
              disabled={readOnly}
            />
          )}
          <FieldForm
            fields={fields.filter(
              (f) =>
                f.name !== "title" &&
                f.name !== "supersedes_rev" &&
                !(application && f.name === "requirements"),
            )}
            client={client}
            noteId={noteId}
            manifest={manifest}
            schema={typeSpec(manifest, data["type"]) !== undefined}
            {...(file && data["type"] === "Document" && { always: DOCUMENT_DETAILS })}
            disabled={readOnly}
            onPoint={(field, value) => setOn({ noteId, field, value })}
          />
          <BodyEditor key={`body:${noteId}`} client={client} noteId={noteId} readOnly={readOnly} />
          {file && showable(file) && (file.shared || (file.pageImages !== "pending" && !file.unreadable)) && (
            <ShareForm file={file} />
          )}
          {file && <AgentAccess key={noteId} noteId={noteId} file={file} />}
          <details className="more">
            <summary>Move, privacy, delete</summary>
            <p className="path">Kept at {remote.path}</p>
            <NotePrivacy
              key={`${noteId}:${remote.class}`}
              noteId={noteId}
              noteClass={remote.class}
              rev={remote.rev}
              hasFile={file !== undefined}
              online={status === "live"}
            />
            <MoveForm
              key={`${noteId} ${remote.path}`}
              noteId={noteId}
              path={remote.path}
              rev={remote.rev}
              paths={notesOf(client).map((note) => note.path)}
              online={status === "live"}
            />
            <section className="fields note-actions" aria-label="Delete">
              <DeleteNote
                client={client}
                noteId={noteId}
                title={title}
                details={file && { linkedFile: fileLabel(file) }}
                online={status === "live"}
                {...(onDeleted && {
                  onDeleted: () => {
                    setDeleted(true);
                    onDeleted();
                  },
                })}
              />
            </section>
          </details>
        </div>
        {file ? (
          <FileView file={file} mark={pressed?.value} />
        ) : (
          proof && <Proof proof={proof} value={pressed?.value} />
        )}
      </div>
    </article>
  );
}
