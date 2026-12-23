import { askNow, reviewQueue } from "@kipi/core";
import type { Item, Question } from "@kipi/core";
import { useDeferredValue, useMemo, useState } from "react";

import { questionsOf } from "./questions.ts";
import { useRecord, useRecordVersion } from "./record.ts";
import type { ProposalItem } from "./record.ts";
import { overviewOf } from "./review.ts";

export interface Needs {
  readonly proposals: ReadonlyArray<ProposalItem>;
  readonly questions: ReadonlyArray<Question>;
  readonly review: ReadonlyArray<Item>;
}

/** Everything in the record that waits for the person, except approvals, which load on their own (approve.ts). */
export function useNeeds(): Needs {
  const { client, manifest, proposals, status, schemaLoaded } = useRecord();
  const [now] = useState(Date.now);
  // Typing in a note changes the record on every key. What waits can follow a moment later.
  const settled = useDeferredValue(useRecordVersion());
  return useMemo(
    () => ({
      proposals: proposals ?? [],
      questions: askNow(questionsOf(client, manifest, now), now),
      review:
        status === "live" && schemaLoaded
          ? reviewQueue(overviewOf(client, manifest, now, proposals).items)
          : [],
    }),
    // oxlint-disable-next-line react/exhaustive-deps, react/memo-dependencies -- `settled` stands for the client's own changing state.
    [client, manifest, now, proposals, status, schemaLoaded, settled],
  );
}
