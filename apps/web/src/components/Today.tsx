import type { Question } from "@kipi/core";
import { useState } from "react";
import type { ReactNode } from "react";

import { useWaitingPlans } from "../approve.ts";
import type { Waiting } from "../approve.ts";
import { useNeeds } from "../needs.ts";
import { notesOf, useRecord } from "../record.ts";
import type { ProposalItem } from "../record.ts";
import { AddFile } from "./AddFile.tsx";
import { ApprovalCard } from "./Approvals.tsx";
import { Mark } from "./Mark.tsx";
import { Checklist } from "./Onboarding.tsx";
import { ProposalCard } from "./Proposals.tsx";
import { QuestionCard } from "./Questions.tsx";
import { Review } from "./Review.tsx";
import { Say } from "./Say.tsx";

/** What can come before review: things someone is waiting on, whichever page used to hold them. */
type Ask =
  | { readonly kind: "approval"; readonly id: string; readonly plan: Waiting }
  | { readonly kind: "proposal"; readonly id: string; readonly proposal: ProposalItem }
  | { readonly kind: "question"; readonly id: string; readonly question: Question };

function Clear({ title, children }: { readonly title: string; readonly children?: ReactNode }) {
  return (
    <section className="clear">
      <Mark />
      <h1>{title}</h1>
      {children}
    </section>
  );
}

function Card({
  ask,
  online,
  onDone,
}: {
  readonly ask: Ask;
  readonly online: boolean;
  readonly onDone: (said: string) => void;
}) {
  switch (ask.kind) {
    case "approval":
      return <ApprovalCard plan={ask.plan} onDone={onDone} />;
    case "proposal":
      return <ProposalCard proposal={ask.proposal} online={online} />;
    case "question":
      return (
        <QuestionCard
          question={ask.question}
          onSaved={() => onDone("Saved. Your Claude sees it the next time you ask it.")}
        />
      );
    default: {
      const unknown: never = ask;
      return unknown;
    }
  }
}

/** One thing at a time: what someone waits on first, then the record's own checks, then nothing. */
export function Today() {
  const { client, status, files } = useRecord();
  const online = status === "live";
  const { proposals, questions, review } = useNeeds();
  const plans = useWaitingPlans(online);
  const [settled, setSettled] = useState<ReadonlySet<string>>(new Set());
  const [said, setSaid] = useState<string>();
  const [phase, setPhase] = useState<"asking" | "reviewing" | "reviewed">("asking");
  if (!client) return <Clear title={status === "loading" ? "Opening your record" : "No record yet"} />;

  const asks: ReadonlyArray<Ask> = [
    ...(Array.isArray(plans) ? plans : []).map((plan): Ask => ({
      kind: "approval",
      id: plan.approvalId,
      plan,
    })),
    ...proposals.map((proposal): Ask => ({ kind: "proposal", id: proposal.id, proposal })),
    ...questions.map((question): Ask => ({ kind: "question", id: question.id, question })),
  ].filter((ask) => !settled.has(ask.id));
  const [ask] = asks;
  const settle = (id: string, message?: string) => {
    setSettled(new Set([...settled, id]));
    setSaid(message);
  };

  // Once review has begun it stays until its own end, so a new proposal never takes a card out of someone's hands.
  if (phase === "asking" && !ask && review.length > 0) setPhase("reviewing");
  if (phase === "reviewing") return <Review said={said} onDone={() => setPhase("reviewed")} />;
  if (ask) {
    const after = asks.length - 1 + review.length;
    return (
      <section className="today">
        <h1 className="sr-only">Today</h1>
        <ul className="one">
          <Card key={ask.id} ask={ask} online={online} onDone={(message) => settle(ask.id, message)} />
        </ul>
        <footer className="after">
          <button type="button" className="ghost" onClick={() => settle(ask.id, "It waits for you here.")}>
            Later
          </button>
          <span role="status">{said}</span>
          <span>{after === 0 ? "Last one" : `${after} more after this`}</span>
        </footer>
      </section>
    );
  }
  if (!online && status !== "connecting")
    return (
      <Clear title="You're offline.">
        <Say>What needs you shows up here once you're back. Your notes are still on this device.</Say>
      </Clear>
    );
  if (notesOf(client).length === 0 && files.length === 0)
    return online ? (
      <Clear title="Start with one document.">
        <Say>Nothing in your record yet. Ask your Claude to file something, or add a file.</Say>
        <AddFile />
        <Checklist items={[]} files={0} />
      </Clear>
    ) : (
      <Clear title="Opening your record" />
    );
  return (
    <Clear title="Nothing needs you.">
      {said && <Say>{said}</Say>}
      {(settled.size > 0 || review.length > 0) && (
        <button
          type="button"
          onClick={() => {
            setSettled(new Set());
            setPhase("asking");
          }}
        >
          Show what you put off
        </button>
      )}
    </Clear>
  );
}
