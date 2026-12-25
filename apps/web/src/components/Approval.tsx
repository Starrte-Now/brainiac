import type { PlanItem } from "@kipi/core";
import { useState } from "react";

import { approvePlan } from "../approve.ts";
import { wordsOf } from "../fields.ts";
import type { Approval } from "../fields.ts";
import { fieldLabel } from "../names.ts";
import { useRecord } from "../record.ts";

type Side = PlanItem["patch"]["fields"][string];
const value = (name: string, side: Side, key: keyof Side) => wordsOf(name, side[key]) || "not set";

export function Plan({ items }: { readonly items: ReadonlyArray<PlanItem> }) {
  return (
    <ul className="plan">
      {items.map((item) => (
        <li key={item.noteId}>
          <div className="path">
            {item.path}
            {item.baseRev === 0 && " (new)"}
          </div>
          <dl>
            {Object.entries(item.patch.fields)
              .filter(([key]) => key !== "id")
              .map(([key, side]) => (
                <div key={key}>
                  <dt>{fieldLabel(key)}</dt>
                  <dd>
                    {item.baseRev > 0 && (
                      <>
                        <del>{value(key, side, "before")}</del>{" "}
                      </>
                    )}
                    <ins>{value(key, side, "after")}</ins>
                  </dd>
                </div>
              ))}
            {item.patch.body && (
              <div>
                <dt>Text</dt>
                <dd>
                  {item.baseRev > 0 && item.patch.body.before !== "" && (
                    <pre>
                      <del>{item.patch.body.before}</del>
                    </pre>
                  )}
                  <pre>
                    <ins>{item.patch.body.after}</ins>
                  </pre>
                </dd>
              </div>
            )}
            {item.patch.live && item.baseRev > 0 && (
              <div>
                <dt>{item.patch.live.after ? "Restore" : "Delete"}</dt>
                <dd data-words>
                  {item.patch.live.after ? "comes back" : "goes to Recently deleted for 30 days"}
                </dd>
              </div>
            )}
            {item.patch.path && (
              <div>
                <dt>Moves</dt>
                <dd>
                  <del>{item.patch.path.before}</del> <ins>{item.patch.path.after}</ins>
                </dd>
              </div>
            )}
            {item.patch.class && (
              <div>
                <dt>Privacy</dt>
                <dd>
                  <del>{item.patch.class.before}</del> <ins>{item.patch.class.after}</ins>
                </dd>
              </div>
            )}
          </dl>
          {item.patch.class?.before === "sensitive" && item.patch.class.after === "normal" && (
            <p className="warn small">Once it's normal, any connected agent can read it.</p>
          )}
        </li>
      ))}
    </ul>
  );
}

export const FIRST_APPROVAL =
  "On your first approval, your device asks you to create a passkey. Creating it approves the change shown here.";

export function ApproveButton({
  approve,
  primary = false,
  hotkey = false,
  online,
}: {
  /** Pressed with `y`: this is what its card decides. */
  readonly hotkey?: boolean;
  readonly approve: () => Promise<{ readonly error: string } | undefined>;
  readonly primary?: boolean;
  readonly online?: boolean;
}) {
  const { status } = useRecord();
  const connected = online ?? status === "live";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <>
      <button
        type="button"
        data-usage="approve"
        data-key={hotkey ? "y" : undefined}
        className={primary ? "primary" : undefined}
        disabled={busy || !connected}
        onClick={() => {
          setBusy(true);
          setError(undefined);
          void approve()
            .then((failed) => setError(failed?.error))
            .finally(() => setBusy(false));
        }}
      >
        Approve with your passkey{hotkey && <kbd aria-hidden>y</kbd>}
      </button>
      {!connected && <span className="small muted"> Go online to approve.</span>}
      {error && <span role="alert"> {error}</span>}
    </>
  );
}

export function HeldEdit({
  approval,
  send,
  keep,
}: {
  readonly approval: Approval;
  readonly send: (approvalId: string) => Promise<{ readonly error: string } | undefined>;
  readonly keep: () => void;
}) {
  const [approving, setApproving] = useState(false);
  return (
    <div className="approval" role="status">
      <p>This change needs your passkey. Approving lets exactly this through:</p>
      <Plan items={approval.items} />
      <ApproveButton
        approve={async () => {
          setApproving(true);
          try {
            const approved = await approvePlan(approval.planHash, approval.items);
            return "error" in approved ? approved : await send(approved.approvalId);
          } finally {
            setApproving(false);
          }
        }}
      />{" "}
      <button type="button" disabled={approving} onClick={keep}>
        Keep the record's version
      </button>
    </div>
  );
}
