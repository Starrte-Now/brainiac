import type { SyncClient } from "@kipi/sync";
import { Link } from "@tanstack/react-router";
import { useEffect } from "react";
import { TextMorph } from "torph/react";

import { approvePlan } from "../approve.ts";
import { savingOnline } from "../record.ts";
import { track } from "../usage.ts";
import { ApproveButton, Plan } from "./Approval.tsx";

export function SyncState({ client, noteId }: { readonly client: SyncClient; readonly noteId: string }) {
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
          <Link to="/approvals">Review the plan in Approvals</Link>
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
            Another device changed this note. Decide what to keep in <Link to="/proposals">Proposals</Link>.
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
  return (
    <p className="sync-state muted" role="status">
      <TextMorph duration={260} ease="cubic-bezier(0.23, 1, 0.32, 1)">
        {pending ? "Saving…" : "Saved"}
      </TextMorph>
    </p>
  );
}
