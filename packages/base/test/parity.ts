import { type } from "arktype";

import {
  changesSince,
  chunkNote,
  listNotes,
  PERSON,
  project,
  putChunks,
  quantize,
  search,
} from "../src/index.ts";
import type { Sql } from "../src/index.ts";
import { AGENT } from "./cases.ts";
import type { Fixture } from "./cases.ts";
import { record } from "./privacy-cases.ts";

const Search = type({ mode: "string", hits: "unknown[]", neighbors: "unknown[]" });
export const QUESTIONS = [
  "IELTS",
  "TUM informatics",
  "Okafor supervisor",
  "Acme intern",
  "Northvale computer science",
  "transcript",
  "CANARY-BODY-7Q3X",
];

const embed = (text: string) =>
  Array.from("abcdefghijklmnopqrstuvwxyz", (letter) => text.toLowerCase().split(letter).length - 1);

export function answers(sql: Sql, fixtures: ReadonlyArray<Fixture>) {
  const { ids } = record(sql, fixtures);
  const paths = new Map(Object.entries(ids).map(([path, id]) => [id, path]));
  const byPath = (value: ReturnType<typeof search>) =>
    Search.assert(
      JSON.parse(JSON.stringify(value), (_, v: unknown) => (typeof v === "string" ? (paths.get(v) ?? v) : v)),
    );
  const searches = (reader: typeof PERSON, vectors: boolean) =>
    Object.fromEntries(
      QUESTIONS.map((q) => [q, byPath(search(sql, reader, q, vectors ? { vector: embed(q) } : {}))]),
    );
  const as = (reader: typeof PERSON) => ({
    notes: listNotes(sql).flatMap((note) => {
      const seen = project(note, reader);
      return seen ? [[seen.path, seen.rev, seen.hash, seen.class, seen.fm]] : [];
    }),
    feed: changesSince(sql, 0, reader),
    search: searches(reader, false),
  });
  const keyword = { person: as(PERSON), agent: as(AGENT) };
  for (const note of listNotes(sql)) {
    const chunks = chunkNote(note).map((c) => ({ ...c, vector: quantize(embed(`${c.header}\n${c.text}`)) }));
    putChunks(sql, note.id, note.rev, chunks);
  }
  return { ...keyword, hybrid: { person: searches(PERSON, true), agent: searches(AGENT, true) } };
}

export type Answers = ReturnType<typeof answers>;
