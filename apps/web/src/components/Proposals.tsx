import type { PlanItem } from "@kipi/core";
import { useAutoAnimate } from "@formkit/auto-animate/react";
import { toast } from "@yusufceng1z/ding-react";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { approvePlan } from "../approve.ts";
import { LIST } from "../motion.ts";
import { api, loadProposals, useRecord } from "../record.ts";
import type { ProposalItem } from "../record.ts";
import { ApproveButton, Plan } from "./Approval.tsx";
import { noteTitle } from "./Palette.tsx";
import { Pip } from "./Pip.tsx";

type Answer =
  | { readonly done: true }
  | { readonly plan: { readonly planHash: string; readonly items: ReadonlyArray<PlanItem> } }
  | { readonly error: string };

/**
 * The person accepts or rejects one proposal on the record. One that changes a value they verified comes back with
 * the plan to sign, then goes again with the approval. The socket tells every tab the list changed; this one asks
 * again at once too, so the card leaves without waiting for the push.
 */
async function decide(id: string, decision: "accept" | "reject", approvalId?: string): Promise<Answer> {
  const res = await api(`/api/proposals/${id}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ decision, ...(approvalId !== undefined && { approvalId }) }),
  }).catch(() => undefined);
  if (!res) return { error: "You're offline, so nothing was decided." };
  const body = await res.json().catch(() => ({}));
  if (res.status === 409 && body?.needsApproval)
    return { plan: { planHash: body.planHash, items: body.items } };
  void loadProposals();
  return res.ok ? { done: true } : { error: body?.error ?? "That didn't go through." };
}

/** What a proposal would do, said plainly: what Accept means for this one, naming the note it touches by title. */
export function Headline({
  items,
  conflict = false,
}: {
  readonly items: ReadonlyArray<PlanItem>;
  readonly conflict?: boolean;
}) {
  const { client } = useRecord();
  const [first] = items;
  if (!first) return "A change";
  const open = first.baseRev > 0 && (
    <Link to="/n/$noteId" params={{ noteId: first.noteId }}>
      {noteTitle(client, first.noteId, first.path)}
    </Link>
  );
  if (conflict) return <>Two versions of {open || "this note"} disagree. Pick the one kept out?</>;
  const notes = items.length > 1 ? ` and ${items.length - 1} more` : "";
  if (first.baseRev === 0) return `A new note${notes}`;
  if (first.patch.live?.after === false)
    return (
      <>
        Delete {open}
        {notes}
      </>
    );
  return (
    <>
      A change to {open}
      {notes}
    </>
  );
}

const when = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

function Card({ proposal, online }: { readonly proposal: ProposalItem; readonly online: boolean }) {
  const { client } = useRecord();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [plan, setPlan] = useState<{ readonly planHash: string; readonly items: ReadonlyArray<PlanItem> }>();
  const sensitive = proposal.items.some((item) => item.class === "sensitive");
  const conflict = proposal.kind === "conflict";

  const send = async (decision: "accept" | "reject") => {
    setBusy(true);
    setError(undefined);
    setPlan(undefined);
    const answer = await decide(proposal.id, decision);
    setBusy(false);
    if ("plan" in answer) setPlan(answer.plan);
    if ("error" in answer) setError(answer.error);
    // The card leaves the list, so the toast is what says it went through.
    if ("done" in answer) toast.success(decision === "accept" ? "Accepted" : "Rejected. Nothing changed.");
  };
  const approve = async () => {
    if (!plan) return undefined;
    const approved = await approvePlan(plan.planHash, plan.items);
    if ("error" in approved) return approved;
    const answer = await decide(proposal.id, "accept", approved.approvalId);
    if ("error" in answer) return answer;
    if ("plan" in answer) {
      setPlan(answer.plan);
      return { error: "Review the plan again before approving." };
    }
    setPlan(undefined);
    toast.success("Accepted");
    return undefined;
  };

  return (
    <li className="proposal" data-kind={proposal.kind}>
      <p className="who">
        <span className="by">{proposal.by}</span>
        {conflict ? <span className="badge conflict">conflict</span> : null}
        {sensitive && <span className="badge sensitive">sensitive</span>}
      </p>
      <p className="what">
        <Headline items={proposal.items} conflict={conflict} />
      </p>
      {/* The headline links the first note; any others it changes that are already in the record open here. */}
      {proposal.items.slice(1).some((item) => item.baseRev > 0) && (
        <p className="notes small">
          {proposal.items
            .slice(1)
            .filter((item) => item.baseRev > 0)
            .map((item) => (
              <Link key={item.noteId} to="/n/$noteId" params={{ noteId: item.noteId }}>
                Open {noteTitle(client, item.noteId, item.path)}
              </Link>
            ))}
        </p>
      )}
      <div className="approval">
        <Plan items={proposal.items} />
      </div>
      {proposal.autoApplyAt !== null && (
        <p className="small warn">
          Held: it applies on its own on {when(proposal.autoApplyAt)} unless you decide first.
        </p>
      )}
      <div className="decide">
        <button
          type="button"
          className="primary"
          data-usage="proposal-accept"
          disabled={busy || !online}
          onClick={() => void send("accept")}
        >
          {conflict ? "Use this version" : "Accept"}
        </button>
        <button
          type="button"
          data-usage="proposal-reject"
          disabled={busy || !online}
          onClick={() => void send("reject")}
        >
          {conflict ? "Keep the note as it is" : "Reject"}
        </button>
      </div>
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
      {plan && (
        <div className="approval" role="status">
          <p>
            This changes a value you verified, so it needs your passkey. Approving lets exactly this through:
          </p>
          <Plan items={plan.items} />
          <ApproveButton approve={approve} />
        </div>
      )}
    </li>
  );
}

/**
 * Proposals: every change waiting for the person (an agent at propose level, a held change, an import, a connector
 * like GitHub, a conflict), with what it would do, accepted or rejected in place. They live in the record, so the
 * list needs it online; it follows the record live, so a proposal decided on another device leaves this one.
 */
export function Proposals() {
  const { status, proposals } = useRecord();
  const [list] = useAutoAnimate<HTMLUListElement>(LIST);
  const online = status === "live";
  if (proposals === undefined || proposals === null)
    return (
      <section className="proposals">
        <header className="pane-head">
          <h1>Proposals</h1>
          <p className="muted">
            {status === "offline" || status === "signed-out" ? (
              "Proposals live in your record: they show when you're online."
            ) : proposals === null ? (
              <>
                Proposals couldn't load.{" "}
                <button type="button" onClick={() => void loadProposals()}>
                  Try again
                </button>
              </>
            ) : (
              "Loading…"
            )}
          </p>
        </header>
      </section>
    );
  return (
    <section className="proposals">
      <header className="pane-head">
        <h1>Proposals</h1>
        <p className="muted">
          {proposals.length === 0
            ? "Nothing waits for you."
            : `${proposals.length === 1 ? "1 change waits" : `${proposals.length} changes wait`} for you, oldest first. ${
                proposals.some((proposal) => proposal.autoApplyAt !== null)
                  ? "A held change applies on the date shown unless you reject it; the rest wait for you."
                  : "Nothing here is in your record until you accept it."
              }`}
        </p>
        {!online && <p className="warn small">You're offline: deciding needs the record.</p>}
      </header>
      {proposals.length === 0 && (
        <div className="empty">
          <Pip sticker="coffee" say="What your agents and connectors suggest shows up here." />
        </div>
      )}
      <ul ref={list}>
        {proposals.map((proposal) => (
          <Card key={`${proposal.id} ${proposal.kind}`} proposal={proposal} online={online} />
        ))}
      </ul>
    </section>
  );
}
