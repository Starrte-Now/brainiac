import { Link, useNavigate } from "@tanstack/react-router";
import { toast } from "@yusufceng1z/ding-react";
import { useEffect, useId, useState } from "react";
import type { SubmitEvent } from "react";

import { confirmKind, deleteNote, saveNote } from "../companies.ts";
import type { CompanyNote, CompanyRecord } from "../companies.ts";
import { bodyOf, fieldsOf, shownOf, typeLabel, withBody } from "../fields.ts";
import { fileOf } from "../record.ts";
import type { FileItem } from "../record.ts";
import { CompanyFrame, CompanyHead, saidOf } from "./Company.tsx";
import { CompanyField, labelOf, typedFields, withFields } from "./CompanyFields.tsx";
import { FileFacts, FileView } from "./FilePane.tsx";
import { KeepProject } from "./KeepProject.tsx";
import { NoteText } from "./NoteText.tsx";
import { Say } from "./Say.tsx";

function Kind({
  file,
  company,
  reload,
}: {
  readonly file: FileItem;
  readonly company: CompanyRecord;
  readonly reload: () => void;
}) {
  const id = useId();
  const [error, setError] = useState<string>();
  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const kind = new FormData(event.currentTarget).get("kind");
    if (typeof kind !== "string") return;
    const done = await confirmKind(company.view.id, file.sha256, kind.trim());
    setError("error" in done ? done.error : undefined);
    if ("value" in done) reload();
  };
  return (
    <form className="fields" onSubmit={(event) => void submit(event)}>
      <label htmlFor={id}>
        <span className="field-name">what is this file?</span>
        <input id={id} name="kind" required defaultValue={file.kind ?? ""} placeholder="e.g. registration" />
      </label>
      <button type="submit">{file.confirmed ? "Change kind" : "Confirm kind"}</button>
      <p className="muted small">
        Once confirmed, and if nothing secret is in it, your agent can read it and check it against the notes.
      </p>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

/**
 * The note as it was opened. A teammate's newer version replaces it only while nothing typed here would be lost, and
 * otherwise waits for the person to ask for it.
 */
function OpenNote({
  note,
  company,
  reload,
}: {
  readonly note: CompanyNote;
  readonly company: CompanyRecord;
  readonly reload: () => void;
}) {
  const [open, setOpen] = useState(note);
  const [typed, setTyped] = useState(false);
  const newer = note.rev !== open.rev;
  if (newer && !typed) setOpen(note);
  useEffect(() => {
    if (!typed) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    addEventListener("beforeunload", ask);
    return () => removeEventListener("beforeunload", ask);
  }, [typed]);
  return (
    <>
      {newer && typed && (
        <p className="search-gap" role="status">
          <span>Someone changed this note while you were typing. Copy what you need, then load theirs.</span>
          <button type="button" onClick={() => setTyped(false)}>
            Load their version
          </button>
        </p>
      )}
      <Editor
        key={open.rev}
        note={open}
        company={company}
        onTyped={() => setTyped(true)}
        onSaved={() => {
          setTyped(false);
          reload();
        }}
      />
    </>
  );
}

function Editor({
  note,
  company,
  onTyped,
  onSaved,
}: {
  readonly note: CompanyNote;
  readonly company: CompanyRecord;
  readonly onTyped: () => void;
  readonly onSaved: () => void;
}) {
  const navigate = useNavigate();
  const { view, manifest, files } = company;
  const [body, setBody] = useState(() => bodyOf(note.raw));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [deleting, setDeleting] = useState(false);
  const own = view.members.find((member) => member.you)?.id;
  // A teammate's own note is theirs and the owners' to change; the record holds to that too.
  const { account } = note.data;
  const reads = view.role === "viewer" || (view.role !== "owner" && account !== undefined && account !== own);
  const fields = typedFields(note.data, manifest);
  const named = new Set([...fields.map(({ name }) => name), "title", "account", "file"]);
  const rest = fieldsOf(note.data, manifest).filter(
    (field) => !named.has(field.name) && field.value !== undefined,
  );
  const file = fileOf(files, note.path, note.data["file"]);
  const titleId = useId();
  const bodyId = useId();

  const save = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(undefined);
    const title = { name: "title", spec: { kind: "text" }, value: note.data["title"] } as const;
    const edited = withFields(note.raw, [{ ...title, editable: true, checked: false }, ...fields], form);
    const done = await saveNote(view, note, withBody(edited, body));
    setBusy(false);
    if ("error" in done) return setError(done.error);
    toast.success(saidOf(done.value));
    onSaved();
  };
  const remove = async () => {
    setBusy(true);
    const done = await deleteNote(view, note);
    setBusy(false);
    if ("error" in done) return setError(done.error);
    toast.success(done.value === "waits" ? saidOf(done.value) : "Deleted");
    onSaved();
    await navigate({ to: "/c/$companyId", params: { companyId: view.id } });
  };

  return (
    <form className="note" onChange={onTyped} onSubmit={(event) => void save(event)}>
      <header className="pane-head">
        <div className="path">{note.path}</div>
        <h1>{note.title}</h1>
        <span className="badge">{typeLabel(note.type) || "No type"}</span>
        {note.class === "sensitive" && <span className="badge sensitive">owners only</span>}
        {reads && <span className="muted small">You can read this, not change it.</span>}
        {file && <FileFacts file={file} />}
      </header>
      <div className="note-grid">
        <section className="fields" aria-label="Fields">
          <label htmlFor={titleId}>
            <span className="field-name">name *</span>
            <input id={titleId} name="title" required defaultValue={note.title} disabled={reads} />
          </label>
          {fields.map((field) => (
            <CompanyField key={field.name} field={field} disabled={reads} />
          ))}
          {rest.map((field) => (
            <div key={field.name}>
              <span className="field-name">{labelOf(field.name)}</span>
              <div className="value">{shownOf(field.value)}</div>
            </div>
          ))}
        </section>
        <div className="note-main">
          {file && <FileView file={file} company={company} />}
          {reads ? (
            <div className="preview">
              <NoteText text={body} from={note.path} company={company} />
            </div>
          ) : (
            <div className="company-body">
              <label htmlFor={bodyId} className="field-name">
                Notes
              </label>
              <textarea id={bodyId} value={body} onChange={(event) => setBody(event.currentTarget.value)} />
            </div>
          )}
        </div>
        {!reads && (
          <div className="note-side">
            <section className="fields note-actions" aria-label="Save or delete">
              <button type="submit" className="primary" disabled={busy}>
                Save
              </button>
              {deleting ? (
                <>
                  <span className="small">Delete this for everyone in {view.name}?</span>
                  <button type="button" className="danger" disabled={busy} onClick={() => void remove()}>
                    Delete
                  </button>
                  <button type="button" className="ghost" onClick={() => setDeleting(false)}>
                    Keep
                  </button>
                </>
              ) : (
                <button type="button" className="ghost" onClick={() => setDeleting(true)}>
                  Delete
                </button>
              )}
              {error && <p role="alert">{error}</p>}
            </section>
          </div>
        )}
      </div>
    </form>
  );
}

export function CompanyNotePage({
  companyId,
  noteId,
}: {
  readonly companyId: string;
  readonly noteId: string;
}) {
  return (
    <CompanyFrame companyId={companyId}>
      {(company, reload) => {
        const note = company.notes.find(({ id }) => id === noteId);
        const file = note && fileOf(company.files, note.path, note.data["file"]);
        return (
          <section className="company">
            <CompanyHead company={company} />
            {note ? (
              <>
                <OpenNote key={note.id} note={note} company={company} reload={reload} />
                {note.type === "Project" && note.class === "normal" && (
                  <KeepProject key={`keep ${note.id}`} note={note} company={company} />
                )}
                {file && <Kind key={file.sha256} file={file} company={company} reload={reload} />}
              </>
            ) : (
              <div className="clear">
                <Say>No such note, or it's for owners only.</Say>
                <Link to="/c/$companyId" params={{ companyId }} data-back>
                  Back to {company.view.name}
                </Link>
              </div>
            )}
          </section>
        );
      }}
    </CompanyFrame>
  );
}
