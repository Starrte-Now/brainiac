import { createHash } from "node:crypto";

import { redact } from "@kipi/core";
import { type } from "arktype";

import { canonical, recordCheck } from "./approvals.ts";
import type { Signature } from "./approvals.ts";
import { whyKey } from "./search.ts";
import type { Hit, Missed, Standing, Trace } from "./search.ts";
import type { Sql } from "./sql.ts";
import type { Observed, Parts } from "./tools.ts";

const OFF = "searchSharing";
const REV = "searchSharingRev";

export interface Sharing {
  readonly on: boolean;
  readonly rev: number;
}

export function sharing(sql: Sql): Sharing {
  const rows = sql.all<{ key: string; value: string }>(
    "SELECT key, value FROM meta WHERE key IN (?, ?)",
    OFF,
    REV,
  );
  const value = (key: string) => rows.find((row) => row.key === key)?.value;
  return { on: value(OFF) !== "off", rev: Number(value(REV) ?? 0) };
}

const plan = (rev: number) => ({ searchSharing: "on", rev });
export const sharingHash = (rev: number): string =>
  createHash("sha256")
    .update(canonical(plan(rev)))
    .digest("base64url");

export type SharingChange =
  | Sharing
  | { readonly status: "needsApproval"; readonly challenge: string }
  | { readonly error: string };

export function setSharing(
  sql: Sql,
  on: boolean,
  now: number,
  signed?: { readonly challenge: string; readonly signature: Signature },
): SharingChange {
  return sql.transaction((): SharingChange => {
    const was = sharing(sql);
    if (was.on === on) return was;
    if (on) {
      const challenge = sharingHash(was.rev);
      if (!signed) return { status: "needsApproval", challenge };
      if (signed.challenge !== challenge) return { error: "This changed since you signed. Sign again." };
      if (!recordCheck(sql, challenge, plan(was.rev), signed.signature, now))
        return { error: "This passkey signature was already used." };
      sql.all("DELETE FROM meta WHERE key = ?", OFF);
    } else
      sql.all(
        "INSERT INTO meta (key, value) VALUES (?, 'off') ON CONFLICT (key) DO UPDATE SET value = 'off'",
        OFF,
      );
    const rev = was.rev + 1;
    sql.all(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      REV,
      String(rev),
    );
    return { on, rev };
  });
}

export type SharedNote =
  | { readonly note: "normal"; readonly type: string; readonly title: string }
  | { readonly note: "sensitive"; readonly type: string };

export type SharedHit = (SharedNote | { readonly note: "file" }) & {
  readonly matched: Hit["matched"];
  readonly rank?: number;
  readonly words?: Standing;
  readonly meaning?: Standing;
  readonly chars: number;
  readonly cut?: "kinds" | "budget";
};

export type Sample =
  | {
      readonly kind: "search";
      readonly at: number;
      readonly tool: "search" | "ask";
      readonly mode: "hybrid" | "keyword";
      readonly client: string;
      readonly conn: string;
      readonly prevSearchMs?: number;
      readonly prevNext?: boolean;
      readonly question: string;
      readonly hits: ReadonlyArray<SharedHit>;
      readonly linked: number;
      readonly chars: number;
      readonly parts: Parts;
      readonly trace: Trace;
    }
  | {
      readonly kind: "missed";
      readonly after: number;
      readonly conn: string;
      readonly tool: string;
      readonly notes: ReadonlyArray<SharedNote & { readonly why?: Missed }>;
    };

const titles = new Map<string, string>();
const TITLES = 5_000;

function redactedTitle(title: string): string {
  const known = titles.get(title);
  if (known !== undefined) return known;
  if (titles.size >= TITLES) titles.clear();
  const redacted = redact(title);
  titles.set(title, redacted);
  return redacted;
}

function sharedNotes(sql: Sql, ids: ReadonlyArray<string>): Map<string, SharedNote> {
  const rows = sql.all<{ id: string; type: string | null; title: string | null; class: string }>(
    "SELECT id, type, title, class FROM notes WHERE id IN (SELECT value FROM json_each(?))",
    JSON.stringify(ids),
  );
  return new Map(
    rows.map(({ id, type: kind, title, class: cls }): [string, SharedNote] => [
      id,
      cls === "normal"
        ? { note: "normal", type: kind ?? "Note", title: redactedTitle(title ?? "") }
        : { note: "sensitive", type: kind ?? "Note" },
    ]),
  );
}

export function samplesOf(
  sql: Sql,
  observed: ReadonlyArray<Observed>,
  call: { readonly now: number; readonly question: string; readonly client: string; readonly conn: string },
): Array<Sample> {
  const again = observed.find(
    (event): event is Extract<Observed, { readonly kind: "followUp" }> => event.kind === "followUp",
  );
  return observed.flatMap((event): Array<Sample> => {
    if (event.kind === "search") {
      const notes = sharedNotes(
        sql,
        event.results.hits.flatMap((hit) => ("noteId" in hit ? [hit.noteId] : [])),
      );
      const whys = new Map(event.results.whys.map((why) => [whyKey(why), why]));
      const hits = event.results.hits.flatMap((hit): Array<SharedHit> => {
        const key = whyKey(hit);
        const why = whys.get(key);
        const cut = event.spent.cut.get(key);
        const standing = {
          matched: hit.matched,
          ...(why && { rank: why.rank }),
          ...(why?.words && { words: why.words }),
          ...(why?.meaning && { meaning: why.meaning }),
          chars: event.spent.results.get(key) ?? 0,
          ...(cut && { cut }),
        };
        if (!("noteId" in hit)) return [{ note: "file", ...standing }];
        const note = notes.get(hit.noteId);
        return note ? [{ ...note, ...standing }] : [];
      });
      return [
        {
          kind: "search",
          at: call.now,
          tool: event.tool,
          mode: event.results.mode,
          client: call.client,
          conn: call.conn,
          ...(again && { prevSearchMs: again.ms, prevNext: again.next }),
          question: redact(call.question),
          hits,
          linked: event.results.neighbors.length,
          chars: event.spent.total,
          parts: event.spent.parts,
          trace: event.results.trace,
        },
      ];
    }
    const found = sharedNotes(sql, event.missedIds);
    const notes = event.missedIds.flatMap((id, i) => {
      const note = found.get(id);
      const why = event.missedWhy?.[i];
      return note ? [{ ...note, ...(why && { why }) }] : [];
    });
    return notes.length > 0
      ? [{ kind: "missed", after: event.searchedAt, conn: call.conn, tool: event.tool, notes }]
      : [];
  });
}

export const StandingJson = type({
  rank: "number",
  "share?": "number",
  "every?": "boolean",
  "holds?": "number[]",
  "z?": "number",
});
const NoteJson = type({ note: "'normal' | 'sensitive' | 'file'", "type?": "string", "title?": "string" });

export const SampleJson = type({
  kind: "'search'",
  at: "number",
  tool: "'search' | 'ask'",
  mode: "'hybrid' | 'keyword'",
  client: "string",
  conn: "string",
  "prevSearchMs?": "number",
  "prevNext?": "boolean",
  question: "string",
  hits: NoteJson.and({
    matched: "'words' | 'some' | 'meaning' | 'both'",
    "rank?": "number",
    "words?": StandingJson,
    "meaning?": StandingJson,
    chars: "number",
    "cut?": "'kinds' | 'budget'",
  }).array(),
  linked: "number",
  chars: "number",
  parts: {
    hits: "number",
    meaning: "number",
    kinds: "number",
    me: "number",
    linked: "number",
    fixed: "number",
  },
  trace: {
    words: "number",
    scored: "number",
    absent: "number",
    pairs: "number",
    keyword: "number",
    embedded: "number",
    compared: "number",
    vectors: "'held' | 'loaded' | 'streamed' | 'none'",
    near: "number",
    far: "number",
    reads: "number",
  },
}).or({
  kind: "'missed'",
  after: "number",
  conn: "string",
  tool: "string",
  notes: NoteJson.and({
    "why?": {
      fate: "'far' | 'limit' | 'gone' | 'budget' | 'kinds' | 'unranked' | 'novector'",
      "rank?": "number",
      "words?": StandingJson,
      "meaning?": StandingJson,
    },
  }).array(),
});
