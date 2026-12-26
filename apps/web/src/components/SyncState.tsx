import type { SyncClient } from "@kipi/sync";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { TextMorph } from "torph/react";

import { approvePlan } from "../approve.ts";
import { savingOnline } from "../record.ts";
import { track } from "../usage.ts";
import { ApproveButton, Plan } from "./Approval.tsx";
import { WORDS } from "../motion.ts";

export function SyncState({ client, noteId }: { readonly client: SyncClient; readonly noteId: string }) {
  const [touched, setTouched] = useState(false);
  const blocked = client.state.blocked.get(noteId);
  const waiting = blocked?.at(-1);
  const plan = waiting?.needsApproval;
  const held = plan ? "passkey" : waiting?.proposalId ? "conflict" : waiting ? "refused" : undefined;
  useEffect(() => {
    if (held) track("sync", { state: held });
  }, [held]);
  if (plan)
    return (
      <div className="sync-state warn approval" role="status">
        <p>Not synced: this change needs your passkey. Approving lets exactly this through:</p>
        {plan.items.length > 0 ? (
          <>
            <Plan items={plan.items} />
            <ApproveButton
              approve={async () => {
                const approved = await approvePlan(plan.planHash, plan.items);
                if ("error" in approved) return approved;
                client.approved(noteId, plan.planHash, approved.approvalId);
                return undefined;
              }}
            />
          </>
        ) : (
          <Link to="/today">See it in Needs you</Link>
        )}{" "}
        <button type="button" onClick={() => client.dismiss(noteId)}>
          Keep the record's version
        </button>
      </div>
    );
  if (blocked?.length)
    return (
      <p className="sync-state warn" role="status">
        {waiting?.proposalId ? (
          <>
            Another device changed this note. Decide what to keep in <Link to="/today">Needs you</Link>.
          </>
        ) : (
          <>Not synced: {waiting?.reason}.</>
        )}{" "}
        <button type="button" onClick={() => client.dismiss(noteId)}>
          Keep the record's version
        </button>
      </p>
    );
  const pending = savingOnline(noteId) || client.state.pending.some((p) => p.noteId === noteId);
  // Only worth a place on the page once something was changed here.
  if (pending && !touched) setTouched(true);
  return (
    <p className={touched || pending ? "sync-state muted" : "sr-only"} role="status">
      <TextMorph {...WORDS}>{pending ? "Saving…" : "Saved"}</TextMorph>
    </p>
  );
}
