// "Help improve search" (docs/internals/contract.md §5): on unless the person turned it off, each search and ask an
// agent makes leaves the record as a sample for the Brainiac team, redacted here, before it leaves: the question with
// numbers, links and logins taken out, and what search found as each note's type, with a normal note's title. Never a
// file, a note's text or values, a secret, or an `ask` verify draft. The cloud alone sends them (apps/worker
// `samples.ts` keeps them in Neon for 30 days); a laptop offline sends nothing.
import { createHash } from "node:crypto";

import { redact } from "@brainiac/core";

import { canonical, recordCheck } from "./approvals.ts";
import type { Signature } from "./approvals.ts";
import type { Hit, Trace } from "./search.ts";
import type { Sql } from "./sql.ts";
import type { Observed } from "./tools.ts";

/** The meta key that says it's off, and the one counting each time it was turned on or off. */
const OFF = "searchSharing";
const REV = "searchSharingRev";

/**
 * Whether samples go out, and the revision they go out at: it moves on each time the person turns it on or off, so a
 * sample made before they turned it off is refused where it is kept (`samples.ts`), and a signature turning it on
 * names the one change it approves.
 */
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

/** What the person's passkey signs to turn it on at `rev`: the one change, once. */
const plan = (rev: number) => ({ searchSharing: "on", rev });
export const sharingHash = (rev: number): string =>
  createHash("sha256")
    .update(canonical(plan(rev)))
    .digest("base64url");

export type SharingChange =
  | Sharing
  | { readonly status: "needsApproval"; readonly challenge: string }
  | { readonly error: string };

/**
 * Turns it off, which holds from the next call and needs nothing, or on again, which lets the record's searches out
 * (contract §4, loosening privacy) and so needs the person's passkey over the `challenge` a first call answers.
 */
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

/** A note as a sample names it: a normal note by its type and redacted title, any other by its type alone. */
export type SharedNote =
  | { readonly note: "normal"; readonly type: string; readonly title: string }
  | { readonly note: "sensitive"; readonly type: string };

/** What search found, as a sample has it: a file's page by its being one, nothing more. */
export type SharedHit = (SharedNote | { readonly note: "file" }) & { readonly matched: Hit["matched"] };

/** One search or ask (`kind: "search"`), or the notes an agent opened after one that it hadn't shown (`"missed"`). */
export type Sample =
  | {
      readonly kind: "search";
      /** When it ran, which a later "missed" sample names it by. */
      readonly at: number;
      readonly tool: "search" | "ask";
      readonly mode: "hybrid" | "keyword";
      /** Which app asked (apps/worker `clientOf`): a host, `cli`, or `local`. */
      readonly client: string;
      readonly question: string;
      readonly hits: ReadonlyArray<SharedHit>;
      readonly linked: number;
      readonly trace: Trace;
    }
  | {
      readonly kind: "missed";
      /** The search it follows, by when that ran. */
      readonly after: number;
      /** The call that opened them. */
      readonly tool: string;
      readonly notes: ReadonlyArray<SharedNote>;
    };

/**
 * Titles already redacted, since a search names the same notes again and again and redacting one takes some 40 µs:
 * kept per isolate, and dropped whole once it holds `TITLES`.
 */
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

/** The notes `ids` names, as a sample names them, read in one query of the columns it needs. */
function sharedNotes(sql: Sql, ids: ReadonlyArray<string>): Map<string, SharedNote> {
  const rows = sql.all<{ id: string; type: string | null; title: string | null; class: string }>(
    "SELECT id, type, title, class FROM notes WHERE id IN (SELECT value FROM json_each(?))",
    JSON.stringify(ids),
  );
  return new Map(
    rows.map(({ id, type, title, class: cls }): [string, SharedNote] => [
      id,
      cls === "normal"
        ? { note: "normal", type: type ?? "Note", title: redactedTitle(title ?? "") }
        : { note: "sensitive", type: type ?? "Note" },
    ]),
  );
}

/**
 * The samples a call's observed searches make, at `now`, for the question the call asked. Only a search or ask
 * context observes a search (an ask verify observes none), and only notes and their types go in.
 */
export function samplesOf(
  sql: Sql,
  observed: ReadonlyArray<Observed>,
  call: { readonly now: number; readonly question: string; readonly client: string },
): Array<Sample> {
  return observed.flatMap((event): Array<Sample> => {
    if (event.kind === "search") {
      const notes = sharedNotes(
        sql,
        event.results.hits.flatMap((hit) => ("noteId" in hit ? [hit.noteId] : [])),
      );
      const hits = event.results.hits.flatMap((hit): Array<SharedHit> => {
        if (!("noteId" in hit)) return [{ note: "file", matched: hit.matched }];
        const note = notes.get(hit.noteId);
        return note ? [{ ...note, matched: hit.matched }] : [];
      });
      return [
        {
          kind: "search",
          at: call.now,
          tool: event.tool,
          mode: event.results.mode,
          client: call.client,
          question: redact(call.question),
          hits,
          linked: event.results.neighbors.length,
          trace: event.results.trace,
        },
      ];
    }
    const found = sharedNotes(sql, event.missedIds);
    const notes = event.missedIds.flatMap((id) => found.get(id) ?? []);
    return notes.length > 0 ? [{ kind: "missed", after: event.searchedAt, tool: event.tool, notes }] : [];
  });
}
