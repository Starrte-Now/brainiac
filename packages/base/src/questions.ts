import { askNow, findQuestions, questionLine } from "@kipi/core";

import { emailOn } from "./emails.ts";
import { manifestOf } from "./hold.ts";
import { fieldsOf, listNotes } from "./notes.ts";
import type { Sql } from "./sql.ts";

export interface Digest {
  readonly lines: ReadonlyArray<string>;
  readonly private: number;
  readonly filer: number;
  readonly more: number;
}

export function digest(sql: Sql, now: number): Digest | undefined {
  if (!emailOn(sql, "questions")) return undefined;
  const notes = listNotes(sql).map((note) => ({
    id: note.id,
    path: note.path,
    data: fieldsOf(note),
    class: note.class,
  }));
  const open = findQuestions(notes, manifestOf(sql) ?? null, now);
  const asked = askNow(open, now);
  if (asked.length === 0) return undefined;
  return {
    lines: asked.filter((q) => !q.sensitive && !q.filer).map(questionLine),
    private: asked.filter((q) => q.sensitive).length,
    filer: asked.filter((q) => q.filer && !q.sensitive).length,
    more: open.length - asked.length,
  };
}
