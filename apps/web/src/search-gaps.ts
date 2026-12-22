import { useEffect, useRef, useState } from "react";

import { ask } from "./ask.ts";
import { unindexedOf } from "./decode.ts";
import { useLoad } from "./load.ts";

/** The notes search doesn't hold. `again` asks once more: nothing pushes when an indexing job ends. */
export function useSearchGaps(online: boolean, scope = "record") {
  const [asked, setAsked] = useState(0);
  const [answered, setAnswered] = useState(-1);
  // A request that fails says nothing new, so the last answer stands.
  const last = useRef<ReturnType<typeof unindexedOf>>(undefined);
  const again = () => setAsked((n) => n + 1);
  // A retry the record took: true before the next answer says so, and it stands if that answer never comes.
  const started = (noteId: string) => {
    if (last.current)
      last.current = {
        failed: last.current.failed.filter((note) => note.id !== noteId),
        pending: [...last.current.pending, noteId],
      };
    again();
  };
  useEffect(() => {
    if (!online) return;
    const shown = () => {
      if (document.visibilityState === "visible") setAsked((n) => n + 1);
    };
    document.addEventListener("visibilitychange", shown);
    return () => document.removeEventListener("visibilitychange", shown);
  }, [online]);
  const gaps = useLoad(
    online ? `${scope}:${asked}` : undefined,
    async (signal) => {
      const answer = await ask("/api/unindexed", { signal }, unindexedOf);
      if (answer.kind === "ok") last.current = answer.value;
      if (!signal.aborted) setAnswered(asked);
      return last.current;
    },
    online ? scope : undefined,
  );
  return { gaps, settled: answered === asked, again, started };
}
