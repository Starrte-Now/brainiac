import { detect } from "@kipi/core";
import type { Check, Manifest } from "@kipi/core";
import type { SyncClient } from "@kipi/sync";
import { useState } from "react";

import { ask, jsonPost } from "../ask.ts";
import { profileCheckOf } from "../decode.ts";
import { fieldLabel } from "../names.ts";
import { parsedNotes } from "../review.ts";
import { TextMorph } from "torph/react";
import { WORDS } from "../motion.ts";

export function Paste({ text }: { readonly text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="paste">
      Paste: <code>{text}</code>{" "}
      <button
        type="button"
        onClick={() =>
          void navigator.clipboard.writeText(text).then(
            () => setCopied(true),
            () => setCopied(false),
          )
        }
      >
        <TextMorph {...WORDS}>{copied ? "Copied" : "Copy"}</TextMorph>
      </button>
    </span>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function CheckProfiles() {
  const [said, setSaid] = useState<string>();
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true);
    const answer = await ask("/api/profiles/check", jsonPost({}), profileCheckOf);
    setBusy(false);
    if (answer.kind !== "ok") return setSaid("The check couldn't start. Are you online?");
    const { checking, cached } = answer.value;
    setSaid(
      [
        checking > 0 && `Checking ${plural(checking, "profile", "profiles")}.`,
        cached > 0 && `${plural(cached, "profile was", "profiles were")} checked in the last day.`,
      ]
        .filter(Boolean)
        .join(" ") || "No profiles to check.",
    );
  };
  return (
    <span className="check-profiles">
      <button type="button" onClick={() => void check()} disabled={busy}>
        Check now
      </button>
      {said && (
        <span className="muted small" role="status">
          {" "}
          {said}
        </span>
      )}
    </span>
  );
}

export function NoteDrift({
  client,
  manifest,
  noteId,
}: {
  readonly client: SyncClient;
  readonly manifest: Manifest | null;
  readonly noteId: string;
}) {
  const [now] = useState(Date.now);
  const checks: Array<Check> = detect(parsedNotes(client), manifest, now).filter(
    (check) =>
      check.noteId === noteId &&
      (check.detector === "drift" || check.detector === "unchecked" || check.detector === "dead"),
  );
  if (checks.length === 0) return null;
  return (
    <ul className="checks drift">
      {checks.map((check, i) => (
        <li key={i}>
          {check.field && <strong>{fieldLabel(check.field)}: </strong>}
          {check.evidence}
          {check.paste !== undefined && (
            <>
              {" "}
              <Paste text={check.paste} />
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
