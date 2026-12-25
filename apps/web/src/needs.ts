import { askNow, parseNote, reviewQueue, splitNote } from "@kipi/core";
import type { Item, Question } from "@kipi/core";
import type { SyncClient } from "@kipi/sync";
import { useDeferredValue, useMemo, useState } from "react";

import { UNNAMED } from "./names.ts";
import { questionsOf } from "./questions.ts";
import { useRecord, useRecordVersion } from "./record.ts";
import type { FileItem, ProposalItem } from "./record.ts";
import { overviewOf } from "./review.ts";

export interface Needs {
  readonly proposals: ReadonlyArray<ProposalItem>;
  readonly questions: ReadonlyArray<Question>;
  /** Files nobody has said what they are. */
  readonly unsorted: ReadonlyArray<FileItem>;
  readonly review: ReadonlyArray<Item>;
}

/** The fields an upload's note starts with. Anything more is something to check. */
const STARTS_WITH = new Set(["id", "type", "title", "file"]);

/** A note just as an upload makes it: it claims nothing yet, so what its file is comes first (packages/base/vault.ts). */
export function isUntouchedUpload(raw: string): boolean {
  // Most notes were never uploads, and looking for the title costs far less than reading the fields.
  if (!raw.includes(UNNAMED)) return false;
  try {
    const { data } = parseNote(raw);
    return (
      data["type"] === "Document" &&
      data["title"] === UNNAMED &&
      typeof data["file"] === "string" &&
      Object.keys(data).every((key) => STARTS_WITH.has(key)) &&
      splitNote(raw).body.trim() === ""
    );
  } catch {
    return false;
  }
}

/** Review's items, without uploads that hold nothing to check. One that looks wrong or disagrees always stays. */
export const sorted = (client: SyncClient | undefined, items: ReadonlyArray<Item>) =>
  items.filter((item) => {
    if (item.mark === "wrong" || item.mark === "conflict") return true;
    const raw = client?.working(item.noteId);
    return raw === undefined || !isUntouchedUpload(raw);
  });

/** The bar, the links under it and the page itself all ask at once, and reading a whole record is slow. */
let last: { readonly on: ReadonlyArray<unknown>; readonly at: number; readonly needs: Needs } | undefined;
const SAME_MS = 60_000;
function once(on: ReadonlyArray<unknown>, at: number, work: () => Needs): Needs {
  if (last && Math.abs(at - last.at) < SAME_MS && on.every((one, i) => Object.is(one, last?.on[i])))
    return last.needs;
  last = { on, at, needs: work() };
  return last.needs;
}

/** Everything in the record that waits for the person, except approvals, which load on their own (approve.ts). */
export function useNeeds(): Needs {
  const { client, files, manifest, proposals, status, schemaLoaded } = useRecord();
  const [now] = useState(Date.now);
  // Typing in a note changes the record on every key. What waits can follow a moment later.
  const settled = useDeferredValue(useRecordVersion());
  return useMemo(
    () =>
      once([client, files, manifest, proposals, status, schemaLoaded, settled], now, () => ({
        proposals: proposals ?? [],
        questions: askNow(questionsOf(client, manifest, now), now),
        unsorted: files.filter((file) => !file.confirmed && file.path !== null),
        review:
          status === "live" && schemaLoaded
            ? sorted(client, reviewQueue(overviewOf(client, manifest, now, proposals).items))
            : [],
      })),
    [client, files, manifest, now, proposals, status, schemaLoaded, settled],
  );
}
