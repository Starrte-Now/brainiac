import { HeicViewer, ImageViewer, MediaPlayer, SandboxedFrame, TableViewer } from "@kipi/render";
import { splitNote } from "@kipi/core";
import { lazy, Suspense, useEffect, useState } from "react";
import { Skeleton } from "skullet/react";
import { useLocation } from "@tanstack/react-router";

import { pickedUrl } from "../adding.ts";
import { sign } from "../approve.ts";
import { ask, errorOf } from "../ask.ts";
import { companyPath } from "../companies.ts";
import type { CompanyRecord } from "../companies.ts";
import { stringField } from "../decode.ts";
import { updateFile } from "../files.ts";
import { useLoad } from "../load.ts";
import { unlock, useUnlocked } from "../unlock.ts";
import { fileFormat, fileSize, kindLabel, whoSees } from "../names.ts";
import { printedAs } from "../printed.ts";
import { useRecord } from "../record.ts";
import type { FileItem } from "../record.ts";
import { ApproveButton } from "./Approval.tsx";
import { fileLabel } from "./Files.tsx";
import { NoteText } from "./NoteText.tsx";
import { FileText } from "./FileText.tsx";
import { DRAWN, Reader, Words } from "./Reader.tsx";
import type { Look } from "./Reader.tsx";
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

export function FileSample({ mime }: { readonly mime: string }) {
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
  look,
  company,
}: {
  readonly company: CompanyRecord | undefined;
  readonly page?: number | undefined;
  readonly look: Look;
  readonly file: FileItem;
  readonly url: string;
}) {
  const mime = file.mime;
  if (mime === "application/pdf")
    return (
      <Bytes url={url} mime={mime}>
        {(bytes) => (
          <Suspense fallback={<FileLoading mime={mime} />}>
            <PdfViewer bytes={bytes} page={page} {...look} />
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
            <OfficeViewer bytes={bytes} kind={office} {...look} />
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
  if (mime === "text/markdown")
    return (
      <Bytes url={url} mime={mime}>
        {(bytes) => {
          const { yaml, body } = splitNote(new TextDecoder().decode(bytes));
          return (
            <Words look={look}>
              <div className="paper" data-theme="white">
                {yaml && <pre className="value">{yaml}</pre>}
                <NoteText text={body} from={file.path ?? undefined} company={company} />
              </div>
            </Words>
          );
        }}
      </Bytes>
    );
  if (mime.startsWith("text/") || TEXT.test(mime))
    return (
      <Bytes url={url} mime={mime}>
        {(bytes) => (
          <Words look={look}>
            <pre className="value">{new TextDecoder().decode(bytes)}</pre>
          </Words>
        )}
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
            ? "This PDF has no page images Kipi can hand over, so your AI gets nothing of it. You can stop it seeing it."
            : "No model takes this photo, so your AI gets nothing of it. You can stop it seeing it."
          : file.shared
            ? `You let your AI see this ${what} itself, to file it and fill in what it shows. Only one that can see sensitive notes gets it.`
            : `Your AI can't see this ${what}. If you let it, it can fill in what the ${what} says.`}
      </p>
      <button type="button" disabled={status !== "live"} onClick={() => void toggle()}>
        {file.shared ? "Stop your AI seeing it" : "Let your AI see it"}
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

/** Shown in a frame of its own, which only the files' separate address can give them. */
const FRAMED = /^(?:text\/html|image\/svg\+xml)$/;

const reads = (mime: string) =>
  DRAWN.has(mime) ||
  (!FRAMED.test(mime) && !TABLES.has(mime) && (mime.startsWith("text/") || TEXT.test(mime)));

export function FileView({
  file,
  page,
  mark,
  company,
}: {
  /** The company whose record the file is in, when it isn't the person's own. */
  readonly company?: CompanyRecord | undefined;
  readonly page?: number | undefined;
  readonly file: FileItem;
  /** A value to highlight on the page, where the page prints it once. */
  readonly mark?: string | undefined;
}) {
  const { status } = useRecord();
  const asked = useLocation({ select: ({ state }) => state.asked });
  const unlocked = useUnlocked();
  const [checking, setChecking] = useState<string>();
  const picked = FRAMED.test(file.mime) ? undefined : pickedUrl(file.sha256);
  const key = `${file.sha256}:${file.class}`;
  const answered = useLoad(
    status === "live" && picked === undefined ? `${key}:${String(unlocked)}` : undefined,
    (signal) => open(file.sha256, signal, company ? companyPath(company.view.id, "/record") : "/api"),
    key,
  );
  const opened: Opened = picked ? { state: "open", url: picked } : (answered ?? { state: "loading" });
  const check = async () => {
    setChecking(undefined);
    try {
      await unlock();
    } catch (cause) {
      setChecking(cause instanceof Error ? cause.message : "The passkey check failed.");
    }
  };
  if (opened.state === "open" && page === undefined && reads(file.mime))
    return (
      <Reader
        key={`${file.sha256} ${asked?.text ?? ""} ${asked?.page ?? ""}`}
        file={file}
        mark={mark}
        asked={asked}
        // A company's record gives its agents text as a person's does, but this page can't ask for it yet.
        text={
          DRAWN.has(file.mime) && company === undefined
            ? (look) => <FileText file={file} look={look} />
            : undefined
        }
      >
        {(look) => <Viewer company={company} look={look} key={opened.url} file={file} url={opened.url} />}
      </Reader>
    );
  return (
    <div className="file-view">
      {opened.state === "loading" &&
        (status === "offline" ? <p>Go online to load this file.</p> : <FileLoading mime={file.mime} />)}
      {opened.state === "error" && <p role="alert">{opened.message}</p>}
      {opened.state === "locked" && (
        <div className="locked">
          <p>Only you can open this. Your passkey shows it, and every other private file, for ten minutes.</p>
          <button type="button" disabled={status !== "live"} onClick={() => void check()}>
            Check with your passkey
          </button>
          {status !== "live" && <p className="small muted">Go online to check your passkey.</p>}
          {checking && <p role="alert">{checking}</p>}
        </div>
      )}
      {opened.state === "open" && (
        <Viewer
          company={company}
          page={page}
          look={{ find: undefined, mark: mark === undefined ? undefined : printedAs(mark), zoom: 1 }}
          key={opened.url}
          file={file}
          url={opened.url}
        />
      )}
    </div>
  );
}

export function FileFacts({
  file,
  alone = false,
}: {
  readonly file: FileItem;
  /** Known to be the person's own, with no AI or laptop let in. A company's file never is: its members see it. */
  readonly alone?: boolean;
}) {
  return (
    <p className="file-facts">
      {whoSees(file, alone)} <span>{`${fileFormat(file)}, ${fileSize(file.bytes)}`}</span>
    </p>
  );
}
