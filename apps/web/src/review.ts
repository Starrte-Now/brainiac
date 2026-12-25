import { overview, parseNote, splitNote } from "@kipi/core";
import type { Manifest, Overview, QuestionNote, ReviewNote } from "@kipi/core";
import type { SyncClient } from "@kipi/sync";

import { sign } from "./approve.ts";
import type { ProposalItem } from "./record.ts";
import { ask, errorOf, jsonPost } from "./ask.ts";
import { stringField } from "./decode.ts";

const SESSION_MS = 10 * 60 * 1000 - 30_000;
export const SESSION_ITEMS = 50;

let session:
  | { readonly nonce: string; readonly until: number; readonly items: ReadonlySet<string> }
  | undefined;

export const sessionFor = (noteId: string, now = Date.now()) =>
  session && session.until > now && session.items.has(noteId) ? session.nonce : undefined;

export const endSession = () => {
  session = undefined;
};

export async function openSession(
  noteIds: ReadonlyArray<string>,
): Promise<string | { readonly error: string }> {
  const started = await ask("/api/review", jsonPost({ noteIds }), stringField("nonce"));
  if (started.kind !== "ok") return { error: errorOf(started, "Review couldn't start. Are you online?") };
  const nonce = started.value;
  const signed = await sign(nonce);
  if ("error" in signed) return signed;
  const opened = await ask("/api/review/open", jsonPost({ nonce }));
  if (opened.kind !== "ok") return { error: errorOf(opened, "Your passkey's answer didn't check out.") };
  session = { nonce, until: Date.now() + SESSION_MS, items: new Set(noteIds) };
  return nonce;
}

const parsed = new Map<string, { readonly raw: string; readonly data: ReviewNote["data"] }>();

export function parsedNotes(
  client: SyncClient | undefined,
  proposals?: ReadonlyArray<ProposalItem> | null,
): Array<QuestionNote> {
  const notes: Array<QuestionNote> = [];
  const seen = new Set<string>();
  for (const [id, remote] of client?.state.remote ?? []) {
    const raw = client?.working(id);
    if (raw === undefined) continue;
    seen.add(id);
    let entry = parsed.get(id);
    if (entry?.raw !== raw) {
      try {
        entry = { raw, data: parseNote(raw).data };
      } catch {
        continue;
      }
      parsed.set(id, entry);
    }
    notes.push({
      id,
      path: remote.path,
      rev: remote.rev,
      data: entry.data,
      class: remote.class,
      ...(entry.data["type"] === "Project" && {
        body: splitNote(raw).body,
        pending: (proposals ?? []).flatMap((proposal) =>
          proposal.kind === "change"
            ? proposal.items.flatMap((item) =>
                item.noteId === id && item.baseRev === remote.rev && item.patch.body?.after !== undefined
                  ? [{ id: proposal.id, after: item.patch.body.after }]
                  : [],
              )
            : [],
        ),
      }),
    });
  }
  for (const id of parsed.keys()) if (!seen.has(id)) parsed.delete(id);
  return notes.toSorted((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
}

export function overviewOf(
  client: SyncClient | undefined,
  manifest: Manifest | null,
  now: number,
  proposals?: ReadonlyArray<ProposalItem> | null,
): Overview {
  return overview(parsedNotes(client, proposals), manifest, now);
}
