import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { approveWaiting, declineWaiting, usePlans } from "../approve.ts";
import type { Waiting } from "../approve.ts";
import { useRecord } from "../record.ts";
import { ApproveButton, FIRST_APPROVAL, Plan } from "./Approval.tsx";
import { Clear } from "./Clear.tsx";
import { ListLoading } from "./Loading.tsx";
import { Say } from "./Say.tsx";
import { Headline } from "./Proposals.tsx";
import { useAutoAnimate } from "@formkit/auto-animate/react";
import { LIST } from "../motion.ts";

const when = (at: number) =>
  new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

const next = ({ from, by }: Waiting) =>
  by === "site"
    ? "Approved. Your tab sends the edit again on its own."
    : by === "laptop"
      ? "Approved. If your laptop's sync asked, it sends the edit again on its own; if an agent there did, tell it to try again."
      : `Approved. Tell your agent (${from}) to send its call again.`;

export function ApprovalCard({
  plan,
  onDone,
}: {
  readonly plan: Waiting;
  readonly onDone: (said: string) => void;
}) {
  const [error, setError] = useState<string>();
  const sensitive = plan.items.some((item) => item.class === "sensitive");
  return (
    <li className="approval" data-card data-sensitive={sensitive || undefined}>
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
            hotkey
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
          data-key="x"
          onClick={() =>
            void declineWaiting(plan.approvalId).then((failed) =>
              failed ? setError(failed.error) : onDone("Rejected. Nothing changed."),
            )
          }
        >
          Reject<kbd aria-hidden>x</kbd>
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

export function Approvals({ approvalId }: { readonly approvalId?: string }) {
  const { status } = useRecord();
  const plans = usePlans(status === "live", approvalId);
  const [done, setDone] = useState<ReadonlyMap<string, string>>(new Map());
  const [list] = useAutoAnimate<HTMLUListElement>(LIST);
  if (plans === undefined || plans === "error")
    return (
      <section className="approvals">
        <header className="pane-head">
          <h1>Approvals</h1>
        </header>
        {status === "offline" ? (
          <p className="empty">Approvals load only while you're online on this device.</p>
        ) : plans === "error" ? (
          <p className="empty">
            Approvals couldn't load.{" "}
            <button type="button" onClick={() => location.reload()}>
              Try again
            </button>
          </p>
        ) : (
          <ListLoading label="Loading approvals" />
        )}
      </section>
    );
  const open = plans.filter((p) => !done.has(p.approvalId));
  if (plans.length === 0 && approvalId === undefined && done.size === 0)
    return (
      <Clear title="Nothing waits for your passkey." art="checked">
        <Say>Risky changes your Claude asks for, like edits to values you checked, show up here.</Say>
      </Clear>
    );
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
      <ul ref={list}>
        {/* A plan leaves the list once decided. What came of it stays to be read. */}
        {[...done].map(([id, said]) => (
          <li key={id} className="approval">
            <p role="status">{said}</p>
          </li>
        ))}
        {open.map((plan) => (
          <ApprovalCard
            key={plan.approvalId}
            plan={plan}
            onDone={(said) => setDone((before) => new Map(before).set(plan.approvalId, said))}
          />
        ))}
      </ul>
      {approvalId !== undefined && (
        <p className="more">
          <Link to="/approvals">See everything waiting</Link>
        </p>
      )}
    </section>
  );
}
