import { useEffect, useState } from "react";

import { ask } from "./ask.ts";
import { unindexedOf } from "./decode.ts";
import { useLoad } from "./load.ts";

/** The notes search doesn't hold. `again` asks once more: nothing pushes when an indexing job ends. */
export function useSearchGaps(online: boolean, scope = "record") {
  const [asked, setAsked] = useState(0);
  const again = () => setAsked((n) => n + 1);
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
      return answer.kind === "ok" ? answer.value : undefined;
    },
    online ? scope : undefined,
  );
  return { gaps, again };
}
