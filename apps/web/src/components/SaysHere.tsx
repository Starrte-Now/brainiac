import { headline } from "@kipi/core";
import type { Fields } from "@kipi/core";
import type { SyncClient } from "@kipi/sync";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { justPicked } from "../adding.ts";
import { ask, jsonPost } from "../ask.ts";
import { fileTextOf } from "../decode.ts";
import { useLoad } from "../load.ts";
import { nameAndValue } from "../glance.ts";
import { choiceLabel, plainly } from "../names.ts";
import { readTestReport, readTranscript } from "../reading.ts";
import type { Read } from "../reading.ts";
import { useRecord } from "../record.ts";
import type { FileItem } from "../record.ts";
import { parsedNotes } from "../review.ts";
import { kindsToType } from "../typing.ts";
import { TypedForm } from "./TypeIn.tsx";

const KINDS = new Map([
  ["transcript", { type: "Education", read: readTranscript, needs: ["degree", "institution", "cgpa"] }],
  ["test-report", { type: "TestScore", read: readTestReport, needs: ["test", "overall", "date"] }],
]);
export const saysSomething = (file: FileItem) => file.confirmed && KINDS.has(file.kind ?? "");

/** What is printed in it: from the file itself while this tab still has it, or else what Kipi read of it. */
async function pagesOf(file: FileItem, signal: AbortSignal): Promise<ReadonlyArray<string>> {
  const picked = justPicked(file.sha256);
  if (picked && file.mime === "application/pdf") {
    const { printedText } = await import("@kipi/render/pdf");
    return printedText(new Uint8Array(await picked.arrayBuffer()));
  }
  const answer = await ask(`/api/files/${file.sha256}/text`, { ...jsonPost({}), signal }, fileTextOf);
  return answer.kind === "ok" ? answer.value.pages.map(({ text }) => text) : [];
}

const citedBy = (data: Fields, noteId: string) =>
  [data["sources"]].flat().some((source) => {
    if (typeof source !== "object" || source === null || !("resource" in source)) return false;
    return source.resource === noteId;
  });

/** Not now, on this visit. The page still offers it the next time. */
const later = new Set<string>();

/** The facts a transcript or a test report is kept for: read off the page and asked about, or typed beside it. */
export function SaysHere({
  client,
  noteId,
  file,
}: {
  readonly client: SyncClient;
  readonly noteId: string;
  readonly file: FileItem;
}) {
  const { manifest, status } = useRecord();
  const [putOff, setPutOff] = useState(later.has(noteId));
  const [changing, setChanging] = useState(false);
  const { type, read, needs } = KINDS.get(file.kind ?? "") ?? { type: "", read: undefined, needs: [] };
  const kept = parsedNotes(client).find(({ data }) => citedBy(data, noteId));
  const kind = kindsToType(manifest).find((one) => one.type === type);
  const wanted =
    read !== undefined && kind !== undefined && kept === undefined && !putOff && status === "live";
  const found = useLoad<Read>(wanted ? `${file.sha256}:${file.text ?? ""}` : undefined, (signal) =>
    pagesOf(file, signal)
      .then(read)
      // A file that won't open here is one to type from.
      .catch(() => ({ page: 1, values: {} })),
  );
  if (kept)
    return (
      <p className="is-a">
        From this page:{" "}
        <Link to="/n/$noteId" params={{ noteId: kept.id }}>
          {nameAndValue(headline(kept, manifest))}
        </Link>
      </p>
    );
  if (!wanted || !found) return null;
  const { values } = found;
  const whole = needs.every((name) => values[name]);
  return (
    <section className="says" aria-labelledby="says">
      <h2 id="says">{whole && !changing ? "Did Kipi read this right?" : "What does it say?"}</h2>
      {whole && !changing ? (
        <dl>
          {kind.asks.flatMap(({ name, label, as }) => {
            const value = values[name];
            if (!value || name === "scale") return [];
            const said = as === "choice" ? choiceLabel(value) : plainly(value);
            const lead = name === "cgpa" || name === "overall";
            return [
              <div key={name}>
                <dt>{label}</dt>
                <dd data-lead={lead || undefined}>
                  {said}
                  {name === "cgpa" && values["scale"] && <small> of {values["scale"]}</small>}
                </dd>
              </div>,
            ];
          })}
        </dl>
      ) : (
        <p>
          {Object.keys(values).length > 0
            ? "Kipi filled in what it could read. Check it, and add the rest."
            : "Copy these from the page. Forms ask for them most."}
        </p>
      )}
      <TypedForm
        key={String(changing)}
        kind={kind}
        start={values}
        shown={!whole || changing}
        sources={[{ resource: noteId, page: found.page }]}
        keep={whole && !changing ? "Yes, keep it" : "Keep it"}
      >
        {whole && !changing ? (
          <button type="button" onClick={() => setChanging(true)}>
            Change something
          </button>
        ) : (
          <button
            type="button"
            className="ghost"
            onClick={() => {
              later.add(noteId);
              setPutOff(true);
            }}
          >
            Not now
          </button>
        )}
      </TypedForm>
    </section>
  );
}
