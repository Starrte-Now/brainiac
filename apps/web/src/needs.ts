import { askNow, reviewQueue } from "@kipi/core";
import type { Item, Question } from "@kipi/core";
import type { SyncClient } from "@kipi/sync";
import { useDeferredValue, useMemo, useState } from "react";

import { UNNAMED } from "./names.ts";
import { questionsOf } from "./questions.ts";
import { fileOfNote, useRecord, useRecordVersion } from "./record.ts";
import type { FileItem, ProposalItem } from "./record.ts";
import { overviewOf } from "./review.ts";

export interface Needs {
  readonly proposals: ReadonlyArray<ProposalItem>;
  readonly questions: ReadonlyArray<Question>;
  /** Files nobody has said what they are. */
  readonly unsorted: ReadonlyArray<FileItem>;
  readonly review: ReadonlyArray<Item>;
}

/**
 * Review's items without the uploads nobody has sorted: a file's note has nothing to check until someone says what the
 * file is. A new upload's note can also reach this tab before its file does.
 */
export const sorted = (
  client: SyncClient | undefined,
  files: ReadonlyArray<FileItem>,
  items: ReadonlyArray<Item>,
) =>
  items.filter((item) => {
    const file = client && fileOfNote(client, files, item.noteId);
    // Saying what it is was the whole question until its note holds something more.
    if (item.headline === UNNAMED) return false;
    return file ? file.confirmed : !item.path.startsWith("unorganized/");
  });

/** Everything in the record that waits for the person, except approvals, which load on their own (approve.ts). */
export function useNeeds(): Needs {
  const { client, files, manifest, proposals, status, schemaLoaded } = useRecord();
  const [now] = useState(Date.now);
  // Typing in a note changes the record on every key. What waits can follow a moment later.
  const settled = useDeferredValue(useRecordVersion());
  return useMemo(
    () => ({
      proposals: proposals ?? [],
      questions: askNow(questionsOf(client, manifest, now), now),
      unsorted: files.filter((file) => !file.confirmed && file.path !== null),
      review:
        status === "live" && schemaLoaded
          ? sorted(client, files, reviewQueue(overviewOf(client, manifest, now, proposals).items))
          : [],
    }),
    // oxlint-disable-next-line react/exhaustive-deps, react/memo-dependencies -- `settled` stands for the client's own changing state.
    [client, files, manifest, now, proposals, status, schemaLoaded, settled],
  );
}
