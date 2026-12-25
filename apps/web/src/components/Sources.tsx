import {
  bodyVerified,
  parseNote,
  splitNote,
  valueAt,
  deepEqual,
  verifiedPaths,
  outsideRecord,
  sourceReference,
} from "@kipi/core";
import type { YamlValue } from "@kipi/core";
import type { SyncClient } from "@kipi/sync";
import { Link } from "@tanstack/react-router";
import { Dialog, DialogBackdrop, DialogClose, DialogContent } from "@ui-sdk/react/dialog";
import { useState } from "react";

import { inputOf, shownOf } from "../fields.ts";
import { ask } from "../ask.ts";
import { stringField } from "../decode.ts";
import { addressIn, ownRecord } from "../linked.ts";
import { useLoad } from "../load.ts";
import { fieldLabel, nameOf } from "../names.ts";
import { fileOf, resolveNote, useRecord } from "../record.ts";
import type { FileItem } from "../record.ts";
import { FileView } from "./FilePane.tsx";
import { SiteLink } from "./Peeks.tsx";

type Source = NonNullable<ReturnType<typeof sourceReference>>;

/** A cited note by its name, and which part of it was cited. Until the note arrives, the citation as it was written. */
function sourceName(
  client: SyncClient,
  files: ReadonlyArray<FileItem>,
  noteId: string,
  item: YamlValue,
  { target, field, page }: Source,
) {
  const note = client.state.remote.get(resolveNote(client, noteId, target) ?? "");
  if (!note) return shownOf(item);
  const { title, file } = parseNote(note.raw).data;
  const name = nameOf(inputOf(title) || note.path, fileOf(files, note.path, file));
  const part =
    field === undefined
      ? undefined
      : field === "body"
        ? "Text"
        : fieldLabel(field.split(".").at(-1) ?? field);
  return `${name}${part === undefined ? "" : `: ${part}`}${page === undefined ? "" : `, page ${page}`}`;
}

function reading(raw: string, field: string) {
  const { data } = parseNote(raw);
  return field === "body"
    ? { value: splitNote(raw).body, checked: bodyVerified(data) }
    : {
        value: valueAt(data, field),
        checked: verifiedPaths(data).some((path) => field === path || field.startsWith(path + ".")),
      };
}

function Earlier({
  id,
  rev,
  field,
  current,
}: {
  readonly id: string;
  readonly rev: number;
  readonly field: string;
  readonly current: unknown;
}) {
  const snapshot = useLoad(`${id}:${rev}`, async (signal) => {
    const answer = await ask(
      `/api/notes/${encodeURIComponent(id)}/revisions/${rev}`,
      { cache: "no-store", signal },
      stringField("raw"),
    );
    if (answer.kind === "ok") return { raw: answer.value };
    return {
      error:
        answer.kind === "refused" && answer.status === 404
          ? "Revision unavailable. History may have expired or access changed."
          : "Reconnect and reopen this source to check its history.",
    };
  });
  const { raw, error } = snapshot ?? {};
  if (!raw)
    return (
      <p role="status">
        Cited revision {rev} · {error ?? "Loading the cited revision…"}
      </p>
    );
  const old = reading(raw, field);
  return (
    <>
      <p>
        Cited revision {rev} · {old.checked ? "Checked" : "Unchecked"}
      </p>
      <pre className="value">{inputOf(old.value) || "No value"}</pre>
      <p>
        {old.value === undefined
          ? "Field missing at the cited revision."
          : deepEqual(old.value, current)
            ? "The values match. A match alone does not prove the claim."
            : "Value changed since the citation."}
      </p>
    </>
  );
}

function Evidence({
  client,
  id,
  source,
}: {
  readonly client: SyncClient;
  readonly id: string | undefined;
  readonly source: Source;
}) {
  const { status, files } = useRecord();
  const note = id ? client.state.remote.get(id) : undefined;
  const data = note && parseNote(note.raw).data;
  const file = source.sha
    ? files.find((f) => f.sha256 === source.sha)
    : note && fileOf(files, note.path, data?.["file"]);
  const { field, rev, page } = source;
  const current = note && field ? reading(note.raw, field) : undefined;
  const unavailable = (
    <p role="status">
      {status === "live"
        ? "Source unavailable. Check its location and your access."
        : "Reconnect to load this source."}
    </p>
  );
  if (!note && !file) return unavailable;
  return (
    <>
      {note && id && (
        <>
          <h2>{nameOf(inputOf(data?.["title"]) || note.path, file)}</h2>
          <p className="small">
            Current revision {note.rev}
            {!rev ? " · No revision cited" : rev === note.rev ? " · Cited revision" : ""}
            {status !== "live" ? " · Last synced" : ""}
          </p>
          {current && field && (
            <>
              <strong>
                {field} · {current.checked ? "Checked" : "Unchecked"}
              </strong>
              <pre className="value">{inputOf(current.value) || "No value"}</pre>
              {rev && rev !== note.rev ? (
                status === "live" ? (
                  <Earlier key={rev} id={id} rev={rev} field={field} current={current.value} />
                ) : (
                  <p>Reconnect to compare with cited revision {rev}.</p>
                )
              ) : (
                <p>Matching the record alone does not prove the claim.</p>
              )}
            </>
          )}
          {!field && <p>{splitNote(note.raw).body}</p>}
          <Link to="/n/$noteId" params={{ noteId: id }} target="_blank" rel="noopener">
            Edit source in a new tab
          </Link>
        </>
      )}
      {page !== undefined && (
        <p>
          Page {page}
          {!source.sha && " · Current file only. The original version is unconfirmed."}
        </p>
      )}
      {file ? (
        <>
          {page !== undefined && file.mime !== "application/pdf" && (
            <p>This viewer cannot select a page for this file.</p>
          )}
          <FileView key={file.sha256} file={file} page={page} />
        </>
      ) : (
        (page !== undefined || data?.["file"] !== undefined) && unavailable
      )}
    </>
  );
}

export function Sources({
  sources,
  client,
  noteId,
}: {
  readonly sources: ReadonlyArray<YamlValue>;
  readonly client: SyncClient;
  readonly noteId: string;
}) {
  const { files, manifest } = useRecord();
  const record = ownRecord(client, manifest, files);
  const [opened, setOpened] = useState<{ id: string | undefined; source: Source; attempt: number }>();
  const occurrences = new Map<string, number>();
  return (
    <div className="sources">
      {sources.map((item, index) => {
        const source = sourceReference(item);
        if (!source) return <span key={index}>{shownOf(item)}</span>;
        const address = addressIn(source.target);
        if (address !== undefined) return <SiteLink key={index} record={record} href={address} />;
        if (outsideRecord(source.target))
          return (
            <span key={index} className="said">
              {source.target.replace(
                /^(\w)(\w*):\s*/,
                (_, first: string, rest: string) => `${first.toUpperCase()}${rest}: `,
              )}
            </span>
          );
        const key = JSON.stringify(item);
        const occurrence = occurrences.get(key) ?? 0;
        occurrences.set(key, occurrence + 1);
        return (
          <button
            key={key + occurrence}
            type="button"
            aria-haspopup="dialog"
            onClick={() => {
              setOpened({ id: resolveNote(client, noteId, source.target), source, attempt: 0 });
            }}
          >
            {sourceName(client, files, noteId, item, source)}
          </button>
        );
      })}
      <Dialog open={opened !== undefined} onOpenChange={(open) => !open && setOpened(undefined)}>
        <DialogBackdrop className="palette-backdrop" />
        <DialogContent className="evidence" aria-label="Source evidence">
          <DialogClose className="close">Back</DialogClose>
          {opened && (
            <>
              <Evidence key={opened.attempt} client={client} id={opened.id} source={opened.source} />
              <button
                type="button"
                onClick={() =>
                  setOpened({
                    ...opened,
                    id: opened.id ?? resolveNote(client, noteId, opened.source.target),
                    attempt: opened.attempt + 1,
                  })
                }
              >
                Reload source
              </button>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
