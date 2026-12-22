import { type } from "arktype";

import type { Check } from "./commands.ts";
import { callRecord, RefusedToken } from "./record.ts";

const Described = type({
  counts: { "unindexed?": { failed: "number", pending: "number", "paths?": "string[]" } },
});

/** A path is the record's text: a control character in one could rewrite what the terminal shows. */
const printable = (path: string) => path.replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "?");

const notes = (n: number) => `${n} ${n === 1 ? "note" : "notes"}`;

/** What `kipi doctor` says of the record's search, from a `describe` answer: only the notes this device may see. */
export function searchCheck(described: unknown, server: string): Check {
  const answer = Described(described);
  if (answer instanceof type.errors) return { ok: false, text: "Kipi's answer about search made no sense." };
  const { failed = 0, pending = 0, paths = [] } = answer.counts.unindexed ?? {};
  if (failed > 0)
    return {
      ok: false,
      text: `${notes(failed)} in your record can't be fully searched: indexing failed. Open ${failed === 1 ? "it" : "each"} at ${server} and press Retry: ${paths.map(printable).join(", ")}${failed > paths.length ? `, and ${failed - paths.length} more` : ""}.${pending > 0 ? ` ${notes(pending)} still being indexed.` : ""}`,
    };
  if (pending > 0)
    return { ok: true, text: `${notes(pending)} in your record still being indexed for search.` };
  return { ok: true, text: "Search in your record holds every note this device may see." };
}

export async function recordSearch(server: string, token: string): Promise<Check> {
  try {
    return searchCheck(await callRecord(server, token, "describe", { sections: ["counts"] }), server);
  } catch (error) {
    if (error instanceof RefusedToken) return { ok: false, text: error.message };
    return {
      ok: true,
      text: "Your record's search wasn't checked: the record didn't answer. Try again online.",
    };
  }
}
