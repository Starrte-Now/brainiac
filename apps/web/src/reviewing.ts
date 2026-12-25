import { saveReviewed } from "./record.ts";
import type { Reviewed } from "./record.ts";
import { endSession, openSession, sessionFor, SESSION_ITEMS } from "./review.ts";

/** Saves what the person decided about a note. One passkey covers it and the notes that come `next`. */
export async function saveChecked(
  id: string,
  edit: (raw: string) => string,
  from: { readonly rev: number; readonly raw: string },
  next: ReadonlyArray<string>,
  other?: string,
): Promise<Reviewed | { readonly error: string }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    let nonce = sessionFor(id);
    if (nonce === undefined || (other && sessionFor(other) !== nonce)) {
      const opened = await openSession([
        ...new Set([id, ...(other ? [other] : []), ...next.slice(0, SESSION_ITEMS)]),
      ]);
      if (typeof opened !== "string") return opened;
      nonce = opened;
    }
    const saved = await saveReviewed(id, edit, nonce, from);
    if (saved && "ended" in saved) {
      endSession();
      continue;
    }
    return saved;
  }
  return { error: "Your review session keeps ending. Try again in a moment." };
}
