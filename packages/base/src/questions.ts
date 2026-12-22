import { askNow, detect, findQuestions, questionLine } from "@kipi/core";

import { emailOn } from "./emails.ts";
import { manifestOf } from "./hold.ts";
import { fieldsOf, listNotes } from "./notes.ts";
import type { Sql } from "./sql.ts";

export interface Digest {
  readonly lines: ReadonlyArray<string>;
  readonly private: number;
  readonly filer: number;
  readonly more: number;
  /** Notes filed as the wrong type or twice, counted once there are enough to be worth a tidy. */
  readonly untidy: number;
}

/** Below this a weekly email about nothing else would be noise. */
const TIDY_FROM = 5;

function untidy(notes: Parameters<typeof detect>[0], manifest: Parameters<typeof detect>[1], now: number) {
  const flagged = new Set(
    detect(notes, manifest, now).flatMap(({ detector, noteId }) =>
      detector === "misfiled" || detector === "duplicate" ? [noteId] : [],
    ),
  );
  return flagged.size < TIDY_FROM ? 0 : flagged.size;
}

export function digest(sql: Sql, now: number): Digest | undefined {
  if (!emailOn(sql, "questions")) return undefined;
  const notes = listNotes(sql).map((note) => ({
    id: note.id,
    path: note.path,
    data: fieldsOf(note),
    class: note.class,
  }));
  const manifest = manifestOf(sql) ?? null;
  const open = findQuestions(notes, manifest, now);
  const asked = askNow(open, now);
  const messy = untidy(notes, manifest, now);
  if (asked.length === 0 && messy === 0) return undefined;
  return {
    lines: asked.filter((q) => !q.sensitive && !q.filer).map(questionLine),
    private: asked.filter((q) => q.sensitive).length,
    filer: asked.filter((q) => q.filer && !q.sensitive).length,
    more: open.length - asked.length,
    untidy: messy,
  };
}
