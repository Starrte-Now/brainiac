import { parseNote, patch, verifyOps } from "@kipi/core";
import type { Manifest } from "@kipi/core";

import { reviewBase, saveReviewed } from "./record.ts";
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

/** Says everything a note shows is right, as it stands now. What it gives back puts the note as it was. */
export async function sayRight(
  id: string,
  manifest: Manifest | null,
): Promise<
  { readonly undo: () => Promise<{ readonly error: string } | undefined> } | { readonly error: string }
> {
  const base = reviewBase(id);
  if (!base) return { error: "An edit to this note is still on its way. Try again once it's saved." };
  const saved = await saveChecked(
    id,
    (raw) => patch(raw, verifyOps(parseNote(raw).data, manifest, base.rev, Date.now())),
    base,
    [],
  );
  if (saved && "error" in saved) return saved;
  return {
    undo: async () => {
      if (!saved) return undefined;
      const undone = await saveChecked(id, () => base.raw, saved, []);
      return undone && "error" in undone ? undone : undefined;
    },
  };
}
