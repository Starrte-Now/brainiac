import { HeicViewer, ImageViewer, MediaPlayer, SandboxedFrame, TableViewer } from "@kipi/render";
import { parseNote } from "@kipi/core";
import type { SyncClient } from "@kipi/sync";
import { Link } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useState } from "react";
import { Skeleton } from "skullet/react";

import { sign } from "../approve.ts";
import { passkey } from "../auth.ts";
import { ask, errorOf } from "../ask.ts";
import { stringField } from "../decode.ts";
import { updateFile } from "../files.ts";
import { useLoad } from "../load.ts";
import { fileFormat, fileSize, kindLabel, nameOf, whoSees } from "../names.ts";
import { sidecarsOf, useRecord } from "../record.ts";
import type { FileItem } from "../record.ts";
import { ApproveButton } from "./Approval.tsx";
import { Clear } from "./Clear.tsx";
import { DeleteNote, DeletedLink } from "./DeleteNote.tsx";
import { fileLabel } from "./Files.tsx";
import { Say } from "./Say.tsx";
import { SyncState } from "./SyncState.tsx";
import { WhatIsThis } from "./WhatIsThis.tsx";

const PdfViewer = lazy(() => import("@kipi/render/pdf").then((m) => ({ default: m.PdfViewer })));
const OfficeViewer = lazy(() => import("@kipi/render/office").then((m) => ({ default: m.OfficeViewer })));

const OFFICE = new Map<string, "docx" | "xlsx" | "pptx">([
  ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "docx"],
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx"],
  ["application/vnd.openxmlformats-officedocument.presentationml.presentation", "pptx"],
]);
const TABLES = new Map<string, "," | "\t">([
  ["text/csv", ","],
  ["text/tab-separated-values", "\t"],
]);

/** Text by another name. */
const TEXT = /^application\/(?:json|xml|yaml|x-yaml|toml|javascript|x-tex|rtf)$|\+(?:json|xml)$/;

async function checkPasskey() {
  const checked = await passkey();
  if (checked !== true) throw new Error(checked || "No passkey answered.");
}

type Opened =
  | { readonly state: "loading" }
  | { readonly state: "locked" }
  | { readonly state: "error"; readonly message: string }
  | { readonly state: "open"; readonly url: string };

async function open(sha256: string, signal: AbortSignal, base: string): Promise<Opened> {
  const answer = await ask(`${base}/files/${sha256}/token`, { method: "POST", signal }, stringField("url"));
  if (answer.kind === "offline")
    return { state: "error", message: "The file couldn't load. Check your connection." };
  if (answer.kind === "ok") return { state: "open", url: answer.value };
  if ("needsPasskey" in answer) return { state: "locked" };
  return { state: "error", message: errorOf(answer, "This file can't be shown.") };
}

function FileSample({ mime }: { readonly mime: string }) {
  if (mime.startsWith("image/") || mime.startsWith("video/"))
    // oxlint-disable-next-line react/no-unknown-property -- Skullet reads this attribute to draw one block.
    return <div className="file-sample" skullet-block="" />;
  return (
    <div className="file-sample page">
      <h3>Transcript of records</h3>
      <p>
        This sample page holds the place of the file while it opens. It has a heading and a few lines of text,
        about as long as the first lines of a transcript, a letter or a certificate, so the page keeps its
        size when the real one arrives.
      </p>
      <p>Issued by the registrar, with grades for each term and the final result.</p>
    </div>
  );
}

function FileLoading({ mime }: { readonly mime: string }) {
  return (
    <Skeleton loading label="Opening the file">
      <FileSample mime={mime} />
    </Skeleton>
  );
}

function Bytes({
  url,
  mime,
  children,
}: {
  readonly url: string;
  readonly mime: string;
  readonly children: (bytes: Uint8Array) => React.ReactNode;
}) {
  const [bytes, setBytes] = useState<Uint8Array>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    fetch(url, { mode: "cors", credentials: "omit" })
      .then((res) => (res.ok ? res.arrayBuffer() : Promise.reject(new Error("This file is gone."))))
      .then((buffer) => setBytes(new Uint8Array(buffer)))
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "This file can't load."));
  }, [url]);
  if (error) return <p role="alert">{error}</p>;
  return bytes ? children(bytes) : <FileLoading mime={mime} />;
}

function Viewer({
  file,
  url,
  page,
  mark,
}: {
  readonly page?: number | undefined;
  readonly mark?: string | undefined;
  readonly file: FileItem;
  readonly url: string;
}) {
  const mime = file.mime;
  if (mime === "application/pdf")
    return (
      <Bytes url={url} mime={mime}>
        {(bytes) => (
          <Suspense fallback={<FileLoading mime={mime} />}>
            <PdfViewer bytes={bytes} page={page} mark={mark} />
          </Suspense>
        )}
      </Bytes>
    );
  const office = OFFICE.get(mime);
  if (office)
    return (
      <Bytes url={url} mime={mime}>
        {(bytes) => (
          <Suspense fallback={<FileLoading mime={mime} />}>
            <OfficeViewer bytes={bytes} kind={office} />
          </Suspense>
        )}
      </Bytes>
    );
  const delimiter = TABLES.get(mime);
  if (delimiter)
    return (
      <Bytes url={url} mime={mime}>
        {(bytes) => <TableViewer bytes={bytes} delimiter={delimiter} name={fileLabel(file)} />}
      </Bytes>
    );
  if (mime.startsWith("audio/") || mime.startsWith("video/"))
    return (
      <Bytes url={url} mime={mime}>
        {(bytes) => <MediaPlayer bytes={bytes} mime={mime} label={fileLabel(file)} />}
      </Bytes>
    );
  if (mime === "text/html" || mime === "image/svg+xml")
    return <SandboxedFrame src={url} title={fileLabel(file)} />;
  if (mime === "image/heic" || mime === "image/heif")
    return (
      <Bytes url={url} mime={mime}>
        {(bytes) => <HeicViewer bytes={bytes} mime={mime} alt={fileLabel(file)} />}
      </Bytes>
    );
  if (mime.startsWith("image/"))
    return <ImageViewer src={url} alt={fileLabel(file)} photo={file.kind === "photo"} />;
  if (mime.startsWith("text/") || TEXT.test(mime))
    return (
      <Bytes url={url} mime={mime}>
        {(bytes) => <pre className="value">{new TextDecoder().decode(bytes)}</pre>}
      </Bytes>
    );
  return (
    <p>
      Kipi can't show {fileFormat(file)} files yet.{" "}
      <a href={url} download={fileLabel(file)}>
        Download it
      </a>
    </p>
  );
}

export function KindForm({ file }: { readonly file: FileItem }) {
  const [changing, setChanging] = useState(false);
  const settled = file.confirmed && file.kind !== null && file.text !== "waiting";
  if (settled && !changing)
    return (
      <p className="is-a">
        Filed as {kindLabel(file.kind)}.
        <button type="button" className="ghost" onClick={() => setChanging(true)}>
          Change
        </button>
      </p>
    );
  return (
    <section className="sort" aria-label="What is this file?">
      <h2>What is this?</h2>
      <WhatIsThis file={file} onDone={() => setChanging(false)} />
    </section>
  );
}

export const showable = (file: FileItem) =>
  file.mime.startsWith("image/") ||
  (file.mime === "application/pdf" && (file.class === "unclassified" || file.class === "vault"));

export function ShareForm({ file }: { readonly file: FileItem }) {
  const { status } = useRecord();
  const what = file.mime === "application/pdf" ? "scan" : "photo";
  const [message, setMessage] = useState<string>();
  const [challenge, setChallenge] = useState<string>();
  const toggle = async () => {
    setChallenge(undefined);
    const answer = await updateFile(`/api/files/${file.sha256}/share`, { on: !file.shared });
    if (answer.kind === "refused" && answer.status === 409 && "challenge" in answer)
      return setChallenge(answer.challenge);
    setMessage(answer.kind === "ok" ? undefined : errorOf(answer, "That didn't save."));
  };
  const approve = async () => {
    if (!challenge) return undefined;
    const signed = await sign(challenge);
    if ("error" in signed) return signed;
    const answer = await updateFile(`/api/files/${file.sha256}/share`, {
      on: true,
      challenge: signed.challenge,
    });
    if (answer.kind !== "ok") return { error: errorOf(answer, "Your passkey's answer didn't check out.") };
    setChallenge(undefined);
    setMessage(undefined);
    return undefined;
  };
  return (
    <div className="fields">
      <p className="small muted">
        {file.shared && file.unreadable
          ? file.unreadable === "pages"
            ? "This PDF has no page images Kipi can hand over, so your Claude gets nothing of it. You can stop it seeing it."
            : "No model takes this photo, so your Claude gets nothing of it. You can stop it seeing it."
          : file.shared
            ? `You let your Claude see this ${what} itself, to file it and fill in what it shows. Only a connection that can see sensitive notes gets it.`
            : `Your Claude can't see this ${what} itself. Let it, and a connection that can see sensitive notes can file it and fill in what it shows.`}
      </p>
      <button type="button" disabled={status !== "live"} onClick={() => void toggle()}>
        {file.shared ? "Stop your Claude seeing it" : "Let your Claude see it"}
      </button>
      {message && <p role="alert">{message}</p>}
      {challenge && (
        <div className="approval" role="status">
          <p>
            This hands the {what} itself to your agents, whatever it shows
            {file.class === "vault" ? ", and the checks found something secret in it" : ""}. It needs your
            passkey.
          </p>
          <ApproveButton approve={approve} />
        </div>
      )}
    </div>
  );
}

export function FileView({
  file,
  page,
  mark,
  base = "/api",
}: {
  readonly page?: number | undefined;
  readonly file: FileItem;
  /** The API of the record the file is in: the person's own, unless it is a company's. */
  readonly base?: string;
  /** A value to highlight on the page, where the page prints it once. */
  readonly mark?: string | undefined;
}) {
  const { status } = useRecord();
  const [attempt, retry] = useState(0);
  const [checking, setChecking] = useState<string>();
  const key = `${file.sha256}:${file.class}`;
  const opened = useLoad(
    status === "live" ? `${key}:${attempt}` : undefined,
    (signal) => open(file.sha256, signal, base),
    key,
  ) ?? { state: "loading" };
  const unlock = async () => {
    setChecking(undefined);
    try {
      await checkPasskey();
      retry((n) => n + 1);
    } catch (cause) {
      setChecking(cause instanceof Error ? cause.message : "The passkey check failed.");
    }
  };
  return (
    <div className="file-view">
      {opened.state === "loading" &&
        (status === "offline" ? <p>Go online to load this file.</p> : <FileLoading mime={file.mime} />)}
      {opened.state === "error" && <p role="alert">{opened.message}</p>}
      {opened.state === "locked" && (
        <div className="locked">
          <p>Only you can open this. Your passkey shows it, and every other private file, for ten minutes.</p>
          <button type="button" disabled={status !== "live"} onClick={() => void unlock()}>
            Check with your passkey
          </button>
          {status !== "live" && <p className="small muted">Go online to check your passkey.</p>}
          {checking && <p role="alert">{checking}</p>}
        </div>
      )}
      {opened.state === "open" && (
        <Viewer page={page} mark={mark} key={opened.url} file={file} url={opened.url} />
      )}
    </div>
  );
}

export function FileFacts({ file }: { readonly file: FileItem }) {
  return (
    <p className="file-facts">
      {whoSees(file)} <span>{`${fileFormat(file)}, ${fileSize(file.bytes)}`}</span>
    </p>
  );
}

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

export function FilePane({ fileId }: { readonly fileId: string }) {
  const { client, files, filesLoaded, status } = useRecord();
  const [selectedNote, setSelectedNote] = useState<string>();
  const file = files.find((f) => f.sha256 === fileId);
  if (!file && filesLoaded)
    return (
      <Clear title="That file isn't here." art="gone">
        <Say>It may have been deleted.</Say>
        <DeletedLink />
      </Clear>
    );
  if (!file)
    return (
      <Skeleton loading label="Opening the file">
        <article className="note" data-proof>
          <header className="pane-head">
            <h1>transcript-of-records.pdf</h1>
            <span className="badge">application/pdf</span>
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
  const sidecars = sidecarsOf(client, file.path);
  const sidecar = sidecars.find((note) => note.id === selectedNote) ?? sidecars[0];
  const shared = sidecars.length > 1;
  return (
    <article className="note" data-proof>
      <header className="pane-head">
        <h1>{sidecar ? nameOf(titleOf(client, sidecar), file) : fileLabel(file)}</h1>
        <FileFacts file={file} />
        {sidecar && (
          <p>
            <Link to="/n/$noteId" params={{ noteId: sidecar.id }}>
              Open its note
            </Link>
          </p>
        )}
      </header>
      <div className="note-grid">
        <div className="note-main">
          <KindForm key={file.sha256} file={file} />
          {client && sidecar && (
            <>
              {shared && (
                <div className="fields">
                  <label>
                    Linked note
                    <select
                      value={sidecar.id}
                      onChange={(event) => setSelectedNote(event.currentTarget.value)}
                    >
                      {sidecars.map((note) => (
                        <option key={note.id} value={note.id}>
                          {titleOf(client, note)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              )}
              <section className="fields note-actions" aria-label="Delete">
                <DeleteNote
                  key={sidecar.id}
                  client={client}
                  noteId={sidecar.id}
                  title={shared ? sidecar.path : fileLabel(file)}
                  label={shared ? "Delete note" : "Delete"}
                  details={{
                    linkedFile: fileLabel(file),
                    ...(!shared && { alsoDeletes: `the note at ${sidecar.path}` }),
                  }}
                  online={status === "live"}
                />
                <SyncState client={client} noteId={sidecar.id} />
              </section>
            </>
          )}
        </div>
        <FileView file={file} />
      </div>
    </article>
  );
}
