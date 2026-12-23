import { toast } from "@yusufceng1z/ding-react";
import { useState } from "react";

import { sign } from "../approve.ts";
import { errorOf } from "../ask.ts";
import { updateFile } from "../files.ts";
import { guessKinds, kindLabel, opensToAgents, typedKind } from "../names.ts";
import { useKey } from "../keys.ts";
import { useOnline } from "../record.ts";
import type { FileItem } from "../record.ts";
import { ApproveButton } from "./Approval.tsx";
import { fileLabel } from "./Files.tsx";

/** One press says what a file is. The likeliest kind comes first; any other word can be typed. */
export function WhatIsThis({
  file,
  onDone,
  onFailed,
}: {
  readonly file: FileItem;
  readonly onDone?: () => void;
  /** Given, the answer counts at once and saves behind the next question. This brings the file back if it doesn't. */
  readonly onFailed?: () => void;
}) {
  const online = useOnline();
  const { kinds, likely } = guessKinds(file);
  const [typing, setTyping] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [asked, setAsked] = useState<{ readonly kind: string; readonly challenge: string }>();

  async function save(kind: string, challenge?: string) {
    setBusy(true);
    setProblem(undefined);
    const answer = await updateFile(`/api/files/${file.sha256}/kind`, {
      kind,
      ...(challenge && { challenge }),
    });
    setBusy(false);
    if (answer.kind === "refused" && answer.status === 409 && "challenge" in answer && !challenge) {
      setAsked({ kind, challenge: answer.challenge });
      return undefined;
    }
    if (answer.kind !== "ok") return { error: errorOf(answer, "That didn't save.") };
    toast.success(`${kindLabel(kind)}. Saved.`);
    onDone?.();
    return undefined;
  }
  async function saveBehind(kind: string, failed: () => void) {
    onDone?.();
    const answer = await updateFile(`/api/files/${file.sha256}/kind`, { kind });
    if (answer.kind === "ok") return;
    toast.error(`${fileLabel(file)}: ${errorOf(answer, "That didn't save.")}`);
    failed();
  }
  // Text that waits for a passkey can't be answered ahead: the passkey is asked for here.
  const choose = (kind: string) =>
    onFailed && file.text !== "waiting"
      ? void saveBehind(kind, onFailed)
      : void save(kind).then((failed) => setProblem(failed?.error));
  // One key never opens a file to agents. That takes a press on the button, under the line that says so.
  const quick = likely !== undefined && !opensToAgents(file, likely);
  useKey("y", quick && online && !busy && !typing && !asked ? () => choose(likely) : undefined);

  if (asked)
    return (
      <div className="approval" role="status">
        <p>
          {kindLabel(asked.kind)}: agents you let see sensitive notes will be able to search its text, so this
          needs your passkey.
        </p>
        <ApproveButton
          primary
          approve={async () => {
            const signed = await sign(asked.challenge);
            return "error" in signed ? signed : save(asked.kind, signed.challenge);
          }}
        />
        <button type="button" className="ghost" onClick={() => setAsked(undefined)}>
          It's something else
        </button>
      </div>
    );
  return (
    <div className="kinds" role="group" aria-label="What is this?">
      {kinds.map((kind) => (
        <button
          key={kind}
          type="button"
          className={kind === likely ? "primary" : undefined}
          disabled={busy || !online}
          onClick={() => choose(kind)}
        >
          {kindLabel(kind)}
          {kind === likely && quick && <kbd aria-hidden>y</kbd>}
        </button>
      ))}
      {typing ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const typed = new FormData(event.currentTarget).get("kind");
            const kind = typeof typed === "string" ? typed.trim() : "";
            if (kind) choose(typedKind(kind));
          }}
        >
          {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- it appears because the person asked to type. */}
          <input name="kind" aria-label="What is it?" placeholder="Such as birth certificate" autoFocus />
          <button type="submit" disabled={busy || !online}>
            Save
          </button>
        </form>
      ) : (
        <button type="button" className="ghost" onClick={() => setTyping(true)}>
          Something else
        </button>
      )}
      {opensToAgents(file) && (
        <p className="muted">
          Once you say what it is, agents you let see sensitive notes can read it, unless Kipi finds something
          secret in it. A passport, an ID, a visa or a bank statement stays locked.
        </p>
      )}
      {!online && <p className="muted">Go online to sort this file.</p>}
      {problem && <p role="alert">{problem}</p>}
    </div>
  );
}
