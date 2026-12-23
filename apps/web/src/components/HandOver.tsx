import { Check } from "@phosphor-icons/react";
import { toast } from "@yusufceng1z/ding-react";
import { useState } from "react";

import { ask } from "../ask.ts";
import { handoffViewOf } from "../decode.ts";
import type { HandoffView } from "../handoff.ts";
import { promptFor } from "../handed.ts";
import { useLoad } from "../load.ts";
import type { Shelved } from "../shelf.ts";

const CLAUDE = "https://claude.ai/new";

/** Why no agent could read these yet, and where that's put right. */
function blocked(view: HandoffView) {
  if (view.connections.some(({ sees, selected }) => sees && selected !== false)) return undefined;
  const [only] = view.connections;
  if (!only)
    return { why: "No agent is connected yet.", press: "Connect Claude", href: "/account#connect-agent" };
  return only.sees
    ? {
        why: `${only.name} only sees the notes you chose, and these aren't among them.`,
        press: "Choose notes",
        href: "/account#connection-permissions",
      }
    : {
        why: `${only.name} can't see sensitive notes, and every file you add is one.`,
        press: "Let it see them",
        href: "/account#connection-permissions",
      };
}

/** Says what handing over does before it's done, then copies what to ask. The agent does the rest. */
export function HandOver({
  files: offered,
  kept: staying,
  onHand,
  onClose,
}: {
  readonly files: ReadonlyArray<Shelved>;
  /** How many stay with the person. */
  readonly kept: number;
  readonly onHand: (files: ReadonlyArray<Shelved>) => void;
  readonly onClose: () => void;
}) {
  const [without, setWithout] = useState<ReadonlySet<string>>(new Set());
  const files = offered.filter(({ file }) => !without.has(file.sha256));
  const kept = staying + offered.length - files.length;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const noteId = offered.find((shelved) => shelved.noteId !== undefined)?.noteId;
  const view = useLoad(noteId, async (signal) => {
    const answer = await ask(`/api/notes/${noteId}/handoff`, { signal }, handoffViewOf);
    return answer.kind === "ok" ? answer.value : ("error" as const);
  });
  const prompt = promptFor(files.length);
  const stop = view === undefined || view === "error" ? undefined : blocked(view);
  const ready = !busy && files.length > 0 && view !== undefined && view !== "error";
  const hand = async (open: boolean) => {
    setBusy(true);
    onHand(files);
    const copied = await navigator.clipboard.writeText(prompt).then(
      () => true,
      () => false,
    );
    if (open) window.open(`${CLAUDE}?${new URLSearchParams({ q: prompt })}`, "_blank", "noopener");
    else if (copied) toast.success("Copied. Paste it to your agent.");
    // The words stay on the page to be copied by hand.
    else
      return setProblem("This browser didn't let Kipi copy it. Select the text above and copy it yourself.");
    onClose();
  };
  return (
    <div className="hand-over">
      <p>
        {files.length === 1 ? "Your agent reads this one" : `Your agent reads ${files.length} of these`},
        names {files.length === 1 ? "it and puts it" : "them and puts them"} away.
        {kept > 0 && ` ${kept === 1 ? "The other one stays" : `The other ${kept} stay`} with you.`}
      </p>
      {offered.length > 1 && (
        <ul className="hand-files" aria-label="What your agent will read">
          {offered.map(({ file: { sha256 }, name }) => (
            <li key={sha256}>
              <button
                type="button"
                aria-pressed={!without.has(sha256)}
                disabled={busy}
                onClick={() => {
                  const next = new Set(without);
                  if (!next.delete(sha256)) next.add(sha256);
                  setWithout(next);
                }}
              >
                {!without.has(sha256) && <Check size={15} weight="bold" aria-hidden />}
                {name}
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="hand-prompt">{prompt}</p>
      {view === "error" && <p role="alert">Kipi couldn't check which agents can read them. Try again.</p>}
      {problem && <p role="alert">{problem}</p>}
      {stop ? (
        <div className="row">
          <span>{stop.why}</span>
          <a className="button" href={stop.href}>
            {stop.press}
          </a>
          <button type="button" className="ghost" onClick={onClose}>
            Not now
          </button>
        </div>
      ) : (
        <div className="row">
          <button type="button" className="primary" disabled={!ready} onClick={() => void hand(true)}>
            Copy and open Claude
          </button>
          <button type="button" disabled={!ready} onClick={() => void hand(false)}>
            Just copy
          </button>
          <button type="button" className="ghost" onClick={onClose}>
            {problem ? "Close" : "Not now"}
          </button>
        </div>
      )}
    </div>
  );
}
