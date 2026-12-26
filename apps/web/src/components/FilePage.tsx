import { parseNote } from "@kipi/core";
import type { SyncClient } from "@kipi/sync";
import { ArrowLeft, ArrowRight, Check } from "@phosphor-icons/react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Skeleton } from "skullet/react";

import { justPicked } from "../adding.ts";
import { fieldsOf } from "../fields.ts";
import { useKey } from "../keys.ts";
import { calm } from "../motion.ts";
import { UNNAMED } from "../names.ts";
import { useAi } from "../offer.ts";
import { sidecarsOf, useRecord, useRecordVersion } from "../record.ts";
import { shelfOf, walkFrom } from "../shelf.ts";
import type { Shelved } from "../shelf.ts";
import { BodyEditor } from "./BodyEditor.tsx";
import { Clear } from "./Clear.tsx";
import { DeleteNote, DeletedLink } from "./DeleteNote.tsx";
import { DOCUMENT_DETAILS, FieldForm } from "./FieldForm.tsx";
import { FileFacts, FileSample, FileView, KindForm } from "./FilePane.tsx";
import { fileLabel } from "./Files.tsx";
import { Say } from "./Say.tsx";
import { SyncState } from "./SyncState.tsx";
import { Thumb } from "./Thumb.tsx";
import { TitleEdit } from "./TitleEdit.tsx";
import { Pick } from "./Pick.tsx";

const titleOf = (
  client: SyncClient | undefined,
  { id, path }: { readonly id: string; readonly path: string },
) => {
  try {
    const { title } = parseNote(client?.working(id) ?? "").data;
    return typeof title === "string" ? title : path;
  } catch {
    return path;
  }
};

/** Shown above the details already: the page's heading, and what the person said it is. */
const ABOVE: ReadonlySet<string> = new Set(["title", "kind", "file"]);

function Loading() {
  return (
    <Skeleton loading label="Opening the file">
      <article className="note" data-proof>
        <header className="pane-head">
          <h1>transcript-of-records.pdf</h1>
        </header>
        <div className="note-grid">
          <div className="note-main">
            <p>Filed as a transcript.</p>
          </div>
          <div className="file-view">
            <FileSample mime="application/pdf" />
          </div>
        </div>
      </article>
    </Skeleton>
  );
}

/** The files beside this one: where someone is among them, which are done, and the way to the next. */
function Walk({
  order,
  at,
  byId,
}: {
  readonly order: ReadonlyArray<string>;
  readonly at: number;
  readonly byId: ReadonlyMap<string, Shelved>;
}) {
  const navigate = useNavigate();
  const strip = useRef<HTMLOListElement>(null);
  // Back returns to all the files, not through each one looked at on the way.
  const go = (id: string | undefined) =>
    id === undefined
      ? undefined
      : () =>
          void navigate({
            to: "/files/$fileId",
            params: { fileId: id },
            replace: true,
            viewTransition: false,
          });
  const before = go(order[at - 1]);
  const after = go(order[at + 1]);
  useKey("arrowleft", before);
  useKey("arrowright", after);
  useEffect(() => {
    strip.current
      ?.querySelector('[aria-current="page"]')
      ?.scrollIntoView({ block: "nearest", inline: "center", behavior: calm() ? "auto" : "smooth" });
  }, []);
  return (
    <nav className="walk" aria-label="Your files">
      <button type="button" aria-label="Previous" onClick={before} disabled={!before}>
        <ArrowLeft size={18} aria-hidden />
        <span>Previous</span>
      </button>
      <ol ref={strip}>
        {order.map((id, i) => {
          const shelved = byId.get(id);
          return (
            shelved && (
              <li key={id}>
                <Link
                  to="/files/$fileId"
                  params={{ fileId: id }}
                  replace
                  aria-current={i === at ? "page" : undefined}
                  aria-label={`${shelved.name}${shelved.file.confirmed ? "" : ", not sorted yet"}`}
                >
                  <Thumb file={shelved.file} />
                  {shelved.file.confirmed && <Check className="walked" size={13} weight="bold" aria-hidden />}
                </Link>
              </li>
            )
          );
        })}
      </ol>
      {after ? (
        <button type="button" className="primary" onClick={after}>
          <span>Next</span>
          <ArrowRight size={18} aria-hidden />
        </button>
      ) : (
        <Link to="/files" className="button">
          Done
        </Link>
      )}
    </nav>
  );
}

export function FilePage({ fileId }: { readonly fileId: string }) {
  const { client, manifest, files, filesLoaded, status } = useRecord();
  const alone = useAi()?.allowed === false;
  const navigate = useNavigate();
  const [selectedNote, setSelectedNote] = useState<string>();
  const [on, setOn] = useState<{ fileId: string; value: string }>();
  const version = useDeferredValue(useRecordVersion());
  const { all } = useMemo(
    () => shelfOf(client, files, (id) => justPicked(id) !== undefined),
    // oxlint-disable-next-line react-hooks/exhaustive-deps, react/exhaustive-deps, react/memo-dependencies -- `version` stands for the client's own changing state.
    [client, files, version],
  );
  const file = files.find((f) => f.sha256 === fileId);
  if (!file && filesLoaded)
    return (
      <Clear title="That file isn't here." art="gone">
        <Say>It may have been deleted.</Say>
        <DeletedLink />
      </Clear>
    );
  if (!file) return <Loading />;
  const order = walkFrom(fileId, all);
  const at = order.indexOf(fileId);
  const byId = new Map(all.map((shelved) => [shelved.file.sha256, shelved]));
  const sidecars = sidecarsOf(client, file.path);
  const sidecar = sidecars.find((note) => note.id === selectedNote) ?? sidecars[0];
  const shared = sidecars.length > 1;
  const online = status === "live";
  const raw = sidecar && client?.working(sidecar.id);
  const fields = raw === undefined ? [] : fieldsOf(parseNote(raw).data, manifest);
  const titled = fields.find((field) => field.name === "title");
  // The note that's picked, where several are about this file. One nobody has named goes by the file's own name.
  const title = sidecar && titleOf(client, sidecar);
  const name = title === undefined || title === UNNAMED ? fileLabel(file) : title;
  const readOnly = !online && client?.state.remote.get(sidecar?.id ?? "")?.class === "sensitive";
  const leave = () => {
    const next = order[at + 1] ?? order[at - 1];
    void (next === undefined
      ? navigate({ to: "/files", replace: true })
      : navigate({ to: "/files/$fileId", params: { fileId: next }, replace: true, viewTransition: false }));
  };
  return (
    <article className="note file-page" data-proof data-walk={order.length > 1 || undefined}>
      <header className="pane-head">
        <p className="place">
          <Link to="/files" data-back>
            Your files
          </Link>
          {order.length > 1 && <span>{`${at + 1} of ${order.length}`}</span>}
        </p>
        {client && sidecar && titled ? (
          <TitleEdit
            key={sidecar.id}
            client={client}
            noteId={sidecar.id}
            manifest={manifest}
            field={titled}
            title={name}
            disabled={readOnly}
          />
        ) : (
          <h1>{name}</h1>
        )}
        <FileFacts file={file} alone={alone} />
      </header>
      <div className="note-grid">
        <div className="note-main">
          <KindForm key={file.sha256} file={file} />
          {client && sidecar && (
            <>
              {shared && (
                <div className="fields">
                  <label htmlFor="linked-note">
                    <span className="field-name">Linked note</span>
                    <Pick
                      id="linked-note"
                      value={sidecar.id}
                      options={sidecars.map((note) => ({ value: note.id, label: titleOf(client, note) }))}
                      onPick={setSelectedNote}
                    />
                  </label>
                </div>
              )}
              <FieldForm
                key={`fields:${sidecar.id}`}
                fields={fields.filter((field) => !ABOVE.has(field.name))}
                client={client}
                noteId={sidecar.id}
                manifest={manifest}
                schema
                disabled={readOnly}
                always={DOCUMENT_DETAILS}
                onPoint={(_, value) => setOn({ fileId, value })}
              />
              <BodyEditor
                key={`body:${sidecar.id}`}
                client={client}
                noteId={sidecar.id}
                readOnly={readOnly}
              />
              <section className="fields note-actions" aria-label="Delete">
                <DeleteNote
                  key={sidecar.id}
                  client={client}
                  noteId={sidecar.id}
                  title={shared ? sidecar.path : name}
                  label={shared ? "Delete note" : "Delete"}
                  details={{ linkedFile: fileLabel(file) }}
                  online={online}
                  onDeleted={leave}
                />
                <Link to="/n/$noteId" params={{ noteId: sidecar.id }}>
                  Move or change privacy
                </Link>
                <SyncState client={client} noteId={sidecar.id} />
              </section>
            </>
          )}
        </div>
        <FileView file={file} mark={on?.fileId === fileId ? on.value : undefined} />
      </div>
      {order.length > 1 && <Walk key={fileId} order={order} at={at} byId={byId} />}
    </article>
  );
}
