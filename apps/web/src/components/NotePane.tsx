import { parseNote } from "@kipi/core";
import type { Fields } from "@kipi/core";
import { ArrowLeft } from "@phosphor-icons/react";
import { Link, useLocation } from "@tanstack/react-router";
import { useState } from "react";
import type { ReactNode } from "react";
import { Skeleton } from "skullet/react";

import { fieldsOf, typeSpec } from "../fields.ts";
import { groupLabel, kindName, nameOf } from "../names.ts";
import { useAi } from "../offer.ts";
import { arriving, fileOf, OFFLINE_SENSITIVE, useRecord } from "../record.ts";
import { AgentAccess } from "./AgentAccess.tsx";
import { BodyEditor } from "./BodyEditor.tsx";
import { Clear } from "./Clear.tsx";
import { DeletedLink } from "./DeleteNote.tsx";
import { CheckProfiles, NoteDrift } from "./Drift.tsx";
import { DOCUMENT_DETAILS, FieldForm } from "./FieldForm.tsx";
import { FileFacts, FileView, KindForm, ShareForm, showable } from "./FilePane.tsx";
import { useNoteActions } from "./NoteActions.tsx";
import { NoteState } from "./NoteState.tsx";
import { Say } from "./Say.tsx";
import { Proof, proofOf } from "./Proof.tsx";
import { Requirements } from "./Requirements.tsx";
import { SaysHere, saysSomething } from "./SaysHere.tsx";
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

const sentence = (type: string) => {
  const name = kindName(type);
  return name.charAt(0).toUpperCase() + name.slice(1);
};

/** What the note is and how far to trust it, with what can be done to it as a whole at the end of the same line. */
function NoteHead({
  kind,
  alone,
  children,
  ...note
}: Parameters<typeof useNoteActions>[0] & {
  readonly kind: string;
  /** No AI and no laptop is let in, so there is nobody else to see it. */
  readonly alone: boolean;
  readonly children: ReactNode;
}) {
  const actions = useNoteActions(note);
  return (
    <>
      <div className="note-line">
        <span className="badge">{kind}</span>
        {(alone || note.remote?.class === "sensitive") && (
          <button
            type="button"
            className={note.remote?.class === "sensitive" ? "badge sensitive" : "badge"}
            title="Who can see this note"
            onClick={() => actions?.choose("privacy")}
          >
            {alone ? "Only you can see it" : "Sensitive"}
          </button>
        )}
        {children}
        {actions?.menu}
      </div>
      {actions?.panel}
    </>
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
  const alone = useAi()?.allowed === false;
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
                <ArrowLeft size={16} weight="bold" aria-hidden />
                Diary
              </Link>
            ) : (
              <Link className="back" data-back to="/" hash={data["type"]}>
                <ArrowLeft size={16} weight="bold" aria-hidden />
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
        <NoteHead
          key={`head:${noteId}`}
          client={client}
          noteId={noteId}
          title={title}
          remote={remote}
          file={file}
          online={status === "live"}
          alone={alone}
          kind={typeof data["type"] === "string" ? sentence(data["type"]) : "No type"}
          onDeleted={
            onDeleted &&
            (() => {
              setDeleted(true);
              onDeleted();
            })
          }
        >
          <NoteState noteId={noteId} data={data} raw={raw} />
        </NoteHead>
        <SyncState client={client} noteId={noteId} />
        {waiting > 0 && (
          <Link className="sync-state waits" to="/today">
            {waiting === 1
              ? "A change to it waits for your answer"
              : `${waiting} changes to it wait for your answer`}
          </Link>
        )}
        {readOnly && <p className="sync-state warn">{OFFLINE_SENSITIVE}</p>}
        {data["type"] === "Profile" && <CheckProfiles />}
        <NoteDrift client={client} manifest={manifest} noteId={noteId} />
        {file && <FileFacts file={file} alone={alone} />}
      </header>
      <div className="note-grid">
        <div className="note-main">
          {file && <KindForm key={file.sha256} file={file} />}
          {file && saysSomething(file) && (
            <SaysHere key={`says:${file.sha256}`} client={client} noteId={noteId} file={file} />
          )}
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
            {...(file && data["type"] === "Document" && !saysSomething(file) && { always: DOCUMENT_DETAILS })}
            disabled={readOnly}
            onPoint={(field, value) => setOn({ noteId, field, value })}
          />
          <BodyEditor key={`body:${noteId}`} client={client} noteId={noteId} readOnly={readOnly} />
          {file && (
            <AgentAccess key={noteId} noteId={noteId} file={file}>
              {!file.shared && showable(file) && file.pageImages !== "pending" && !file.unreadable && (
                <ShareForm file={file} />
              )}
            </AgentAccess>
          )}
          {/* Letting an AI see it holds until it's taken back, connected or not, so the way back is always here. */}
          {file?.shared && <ShareForm file={file} />}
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
