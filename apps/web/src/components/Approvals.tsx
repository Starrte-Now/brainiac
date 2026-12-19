import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { approveWaiting, declineWaiting, useWaitingPlans } from "../approve.ts";
import type { Waiting } from "../approve.ts";
import { useRecord } from "../record.ts";
import { ApproveButton, FIRST_APPROVAL, Plan } from "./Approval.tsx";
import { Pip } from "./Pip.tsx";
import { Headline } from "./Proposals.tsx";

const when = (at: number) =>
  new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** What happens once a plan is signed, by what asked: a device resends on its own, an agent waits to be told. */
const next = ({ from, by }: Waiting) =>
  by === "site"
    ? "Approved. Your tab sends the edit again on its own."
    : by === "laptop"
      ? "Approved. If your laptop's sync asked, it sends the edit again on its own; if an agent there did, tell it to try again."
      : `Approved. Tell your agent (${from}) to send its call again.`;

function Card({ plan, onDone }: { readonly plan: Waiting; readonly onDone: (said: string) => void }) {
  const [error, setError] = useState<string>();
  const sensitive = plan.items.some((item) => item.class === "sensitive");
  return (
    <li className="approval" data-sensitive={sensitive || undefined}>
      <p className="muted small">
        {plan.from} asked on {when(plan.at)}
        {sensitive && <span className="badge sensitive">sensitive</span>}
      </p>
      <p className="what">
        <Headline items={plan.items} />
      </p>
      <Plan items={plan.items} />
      <div className="decide">
        {plan.stale ? (
          <p className="warn small">
            A note here changed since this was asked, so it can't land as shown. Reject it, and ask again if
            it's still wanted.
          </p>
        ) : (
          <ApproveButton
            primary
            approve={async () => {
              const approved = await approveWaiting(plan);
              if ("error" in approved) return approved;
              onDone(next(plan));
              return undefined;
            }}
          />
        )}
        <button
          type="button"
          onClick={() =>
            void declineWaiting(plan.approvalId).then((failed) =>
              failed ? setError(failed.error) : onDone("Rejected. Nothing changed."),
            )
          }
        >
          Reject
        </button>
      </div>
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

/**
 * Changes waiting for your passkey, whoever asked: your agent, your laptop, another tab. Each shows exactly the
 * plan the record keeps and your passkey signs. With `approvalId` (an agent's link), just that one.
 */
export function Approvals({ approvalId }: { readonly approvalId?: string }) {
  const { status } = useRecord();
  // Asked once the record is live, and again each time it comes back, so a reconnect brings them in.
  const plans = useWaitingPlans(status === "live", approvalId);
  const [done, setDone] = useState<ReadonlyMap<string, string>>(new Map());
  if (!Array.isArray(plans))
    return (
      <section className="approvals">
        <header className="pane-head">
          <h1>Approvals</h1>
        </header>
        <p className="empty">
          {status === "offline" ? (
            "Approvals load only while you're online on this device."
          ) : plans === "error" ? (
            <>
              Approvals couldn't load.{" "}
              <button type="button" onClick={() => location.reload()}>
                Try again
              </button>
            </>
          ) : (
            "Loading…"
          )}
        </p>
      </section>
    );
  const open = plans.filter((p) => !done.has(p.approvalId));
  return (
    <section className="approvals">
      <header className="pane-head">
        <h1>Approvals</h1>
        <p className="muted">
          {open.length === 0
            ? approvalId !== undefined && done.size === 0
              ? "This approval isn't waiting any more: it was approved, rejected, or it ended. Ask for it again if it's still wanted."
              : "Nothing waits for your passkey."
            : "Risky changes wait for your passkey: edits to values you checked, making a note normal, deletes, and more. You sign exactly what's shown."}
        </p>
        {open.length > 0 && <p className="muted small">{FIRST_APPROVAL}</p>}
      </header>
      {plans.length === 0 && approvalId === undefined && (
        <div className="empty">
          <Pip
            sticker="coffee"
            say="Risky changes your Claude asks for, like edits to values you checked, show up here."
          />
        </div>
      )}
      <ul>
        {plans.map((plan) =>
          done.has(plan.approvalId) ? (
            <li key={plan.approvalId} className="approval">
              <p role="status">{done.get(plan.approvalId)}</p>
            </li>
          ) : (
            <Card
              key={plan.approvalId}
              plan={plan}
              onDone={(said) => setDone(new Map(done).set(plan.approvalId, said))}
            />
          ),
        )}
      </ul>
      {approvalId !== undefined && (
        <p className="more">
          <Link to="/approvals">See everything waiting</Link>
        </p>
      )}
    </section>
  );
}
