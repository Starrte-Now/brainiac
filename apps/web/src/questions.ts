import { answerEdits, findQuestions, patch, parseNote, validate } from "@kipi/core";
import type { Manifest, Question, Reply } from "@kipi/core";
import type { SyncClient } from "@kipi/sync";

import { savesOnline } from "./fields.ts";
import type { SaveOnline } from "./fields.ts";
import { parsedNotes } from "./review.ts";

export const questionsOf = (
  client: SyncClient | undefined,
  manifest: Manifest | null,
  now: number,
): Array<Question> => findQuestions(parsedNotes(client), manifest, now);

function issueWith(manifest: Manifest | null, raw: string, fields: ReadonlySet<string>): string | undefined {
  if (!manifest) return undefined;
  const issue = validate(manifest, parseNote(raw).data).find((i) => fields.has(i.field));
  return issue?.message;
}

export async function answer(
  client: SyncClient,
  manifest: Manifest | null,
  question: Question,
  reply: Reply,
  online: SaveOnline,
): Promise<string | undefined> {
  for (const { noteId, ops } of answerEdits(question, reply)) {
    const base = client.working(noteId);
    if (base === undefined) return "This note is gone.";
    let raw: string;
    try {
      raw = patch(base, ops);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    const issue = issueWith(
      manifest,
      raw,
      new Set(ops.flatMap((op) => ("path" in op ? [String(op.path[0])] : []))),
    );
    if (issue) return issue;
    if (savesOnline(client, noteId)) {
      const saved = await online(noteId, (latest) => patch(latest, ops));
      if (saved && "error" in saved) return saved.error;
    } else if (raw !== base) client.edit(noteId, raw, base);
  }
  return undefined;
}
