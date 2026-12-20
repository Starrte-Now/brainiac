import { meetsEdges, requirementsOf } from "@kipi/core";
import type { ReviewNote } from "@kipi/core";

import { listNotes } from "./notes.ts";
import type { NoteRow } from "./notes.ts";
import { project } from "./project.ts";
import type { Principal } from "./project.ts";
import type { Sql } from "./sql.ts";

const asReview = (note: NoteRow): ReviewNote => ({ id: note.id, path: note.path, data: JSON.parse(note.fm) });

const isMapping = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const checkTypes = (application: ReviewNote) =>
  [application.data["requirements"]].flat().flatMap((item) => {
    const check = isMapping(item) ? item["check"] : undefined;
    return isMapping(check) && typeof check["type"] === "string" ? [check["type"]] : [];
  });

function checkedNotes(
  sql: Sql,
  reader: Principal,
  applications: ReadonlyArray<ReviewNote>,
): Array<ReviewNote> {
  const types = new Set(applications.flatMap(checkTypes));
  const ids = new Set(applications.map((application) => application.id));
  const read = [...types]
    .flatMap((type) => listNotes(sql, { type }))
    .filter((note) => !ids.has(note.id) && project(note, reader));
  return [...applications, ...read.map(asReview)];
}

export type Checks = ReturnType<typeof checksOf>;

export function checksOf(sql: Sql, reader: Principal, application: NoteRow, now: number) {
  const note = asReview(application);
  const judged = requirementsOf(note, checkedNotes(sql, reader, [note]), now);
  const partial = !reader.sensitive || reader.types !== undefined || !!reader.selection;
  const items = [note.data["requirements"]].flat();
  const missing = judged.flatMap((requirement, i) => {
    if (requirement.status === "met") return [];
    const check = isMapping(items[i]) ? items[i]["check"] : undefined;
    return [{ need: requirement.need, why: requirement.why ?? "", unsure: partial && isMapping(check) }];
  });
  return {
    passing: judged.flatMap(({ need, status, by }) => (status === "met" ? [{ need, by }] : [])),
    failing: missing.filter((m) => !m.unsure).map(({ need, why }) => ({ need, why })),
    ...(partial && {
      unsure: missing
        .filter((m) => m.unsure)
        .map(({ need, why }) => ({
          need,
          why: `${why}. This connection can't see every note, so one it can't see may meet it`,
        })),
    }),
  };
}

export function meetsRelations(sql: Sql, reader: Principal, now: number) {
  const applications = listNotes(sql, { type: "Application" }).filter((note) => project(note, reader));
  if (applications.length === 0) return [];
  const notes = checkedNotes(sql, reader, applications.map(asReview));
  const paths = new Map(notes.map((note) => [note.id, note.path]));
  return meetsEdges(notes, now).map(({ from, to }) => ({
    id: from,
    path: paths.get(from) ?? "",
    field: "meets",
    value: to,
  }));
}
