import { requirementsOf } from "@kipi/core";
import type { Item, Manifest, QuestionNote } from "@kipi/core";
import type { SyncClient } from "@kipi/sync";
import { CheckCircle, Circle } from "@phosphor-icons/react";

import { fieldsOf, inputOf, typeLabel, typeSpec } from "../fields.ts";
import { glance, isYear, SCORES, scoreOf } from "../glance.ts";
import { factWords } from "../linked.ts";
import { fieldLabel, nameOf, plainLine } from "../names.ts";
import { fileOfNote } from "../record.ts";
import type { FileItem } from "../record.ts";
import { Proof, proofOf } from "./Proof.tsx";

const LINES = 5;
const ELSEWHERE = new Set(["title", "file", "sources", "requirements", "supersedes", "supersedes_rev"]);

/** What a row holds, beside the list: the page that proves it, or else the note itself as a card. */
export function Peek({
  client,
  manifest,
  files,
  notes,
  item,
  now,
}: {
  readonly client: SyncClient;
  readonly manifest: Manifest | null;
  readonly files: ReadonlyArray<FileItem>;
  readonly notes: ReadonlyArray<QuestionNote>;
  readonly item: Item;
  readonly now: number;
}) {
  const note = notes.find(({ id }) => id === item.noteId);
  if (!note) return null;
  const { name, ...glanced } = glance(item.headline);
  // A paper's year is no score to set large.
  const value = glanced.value && !isYear(glanced.value) ? glanced.value : scoreOf(note.data);
  const proof = proofOf(client, files, note.id, note.data);
  if (proof) return <Proof proof={proof} value={value} />;
  const file = fileOfNote(client, files, note.id);
  const spec = typeSpec(manifest, note.data["type"]);
  const needs = item.type === "Application" ? requirementsOf(note, [...notes], now) : [];
  const facts = fieldsOf(note.data, manifest)
    .filter(
      (field) => !ELSEWHERE.has(field.name) && !SCORES.includes(field.name) && inputOf(field.value) !== "",
    )
    .slice(0, LINES);
  return (
    <div className="proof">
      <div className="proof-page index-card">
        <p>{typeLabel(item.type)}</p>
        <h2>{plainLine(nameOf(name, file))}</h2>
        {value !== undefined && <strong>{value}</strong>}
        {needs.length > 0 ? (
          <ul>
            {needs.slice(0, LINES + 1).map(({ need, status }, i) => (
              <li key={i} data-met={status === "met" || undefined}>
                {status === "met" ? (
                  <CheckCircle weight="fill" aria-label="Met" />
                ) : (
                  <Circle aria-label="Missing" />
                )}
                {need}
              </li>
            ))}
          </ul>
        ) : (
          <dl>
            {facts.map((field) => (
              <div key={field.name}>
                <dt>{fieldLabel(field.name)}</dt>
                <dd>{factWords(field.name, field.value, spec?.fields[field.name])}</dd>
              </div>
            ))}
          </dl>
        )}
        {needs.length === 0 && (
          <footer>
            {file === undefined
              ? "No page behind it yet."
              : file.class === "vault" || file.class === "unclassified"
                ? "Its page is locked. Open it to see it."
                : "Open it to see its file."}
          </footer>
        )}
      </div>
    </div>
  );
}
