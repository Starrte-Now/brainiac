import { reviewFields, reviewsBody, splitNote } from "@kipi/core";
import type { Fields } from "@kipi/core";
import { Check } from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { useNeeds } from "../needs.ts";
import { useRecord } from "../record.ts";
import { sayRight } from "../reviewing.ts";
import { toast } from "../toast.tsx";
import { bare, forgetReview } from "./Review.tsx";

/** Whether anyone has checked this note, in words, and the button that says it's right. */
export function NoteState({
  noteId,
  data,
  raw,
}: {
  readonly noteId: string;
  readonly data: Fields;
  readonly raw: string;
}) {
  const { manifest } = useRecord();
  const item = useNeeds().review.find((one) => one.noteId === noteId);
  const [busy, setBusy] = useState(false);
  if (!item)
    return data["verified"] === undefined ? null : (
      <span className="is-right">
        <Check size={15} weight="bold" aria-hidden />
        Checked
      </span>
    );
  if (item.mark === "wrong" || item.mark === "conflict")
    return (
      <span className="note-state">
        <span className="warn">{item.mark === "wrong" ? "Looks wrong" : "Disagrees with another note"}</span>
        <Link to="/review" search={{ from: noteId }} onClick={forgetReview} className="button quiet">
          Look
        </Link>
      </span>
    );
  if (bare(reviewFields(data, manifest), reviewsBody(data, manifest) ? splitNote(raw).body : undefined))
    return null;
  const press = async () => {
    setBusy(true);
    const said = await sayRight(noteId, manifest);
    setBusy(false);
    if ("error" in said) return toast.error(said.error);
    return toast.success("Checked", {
      action: {
        label: "Undo",
        onClick: () => void said.undo().then((failed) => failed && toast.error(failed.error)),
      },
    });
  };
  return (
    <span className="note-state">
      <span>{item.mark === "stale" ? "Checked a while ago" : "Not checked"}</span>
      <button type="button" data-usage="note-right" disabled={busy} onClick={() => void press()}>
        It's right
      </button>
    </span>
  );
}
