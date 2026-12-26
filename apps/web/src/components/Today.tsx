import type { Question } from "@kipi/core";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import type { ReactNode } from "react";

import { loadPlans, useWaitingPlans } from "../approve.ts";
import type { Waiting } from "../approve.ts";
import { useKey } from "../keys.ts";
import { useNeeds } from "../needs.ts";
import { loadProposals, useRecord } from "../record.ts";
import type { ProposalItem } from "../record.ts";
import { useWaits } from "../waits.ts";
import { ApprovalCard } from "./Approvals.tsx";
import { Clear } from "./Clear.tsx";
import { PageLoading } from "./Loading.tsx";
import { ProposalCard } from "./Proposals.tsx";
import { QuestionCard } from "./Questions.tsx";
import { Review } from "./Review.tsx";
import { Say } from "./Say.tsx";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { BASE, calm, keyed } from "../motion.ts";

/** What can come before review: things someone is waiting on, whichever page used to hold them. */
type Ask =
  | { readonly kind: "approval"; readonly id: string; readonly plan: Waiting }
  | { readonly kind: "proposal"; readonly id: string; readonly proposal: ProposalItem }
  | { readonly kind: "question"; readonly id: string; readonly question: Question };

function Card({
  ask,
  online,
  onDone,
}: {
  readonly ask: Ask;
  readonly online: boolean;
  readonly onDone: (said?: string) => void;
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

const LEAVES = {
  /** What's put off goes back the way pages come from. What's answered goes on. */
  gone: (left: "answered" | "later") => ({
    opacity: 0,
    x: calm() ? 0 : left === "later" ? -90 : 90,
    rotate: calm() ? 0 : left === "later" ? -2 : 2,
    transition: { duration: keyed() ? 0 : 0.2, ease: BASE.ease },
  }),
};

/** One thing on the page at a time. The one before is on its way out, and can't be pressed any more. */
function Pile({ left, children }: { readonly left: "answered" | "later"; readonly children: ReactNode }) {
  const present = useIsPresent();
  return (
    <motion.ul
      className="one"
      custom={left}
      variants={LEAVES}
      exit="gone"
      inert={!present}
      aria-hidden={!present || undefined}
    >
      {children}
    </motion.ul>
  );
}

function Later({ onPress }: { readonly onPress: () => void }) {
  useKey("s", onPress);
  return (
    <button type="button" className="ghost" onClick={onPress}>
      Later <kbd aria-hidden>s</kbd>
    </button>
  );
}

/** One thing at a time: what someone waits on first, then the record's own checks, then nothing. */
export function Today() {
  const { client, status, proposals: listed } = useRecord();
  const online = status === "live";
  const { proposals, questions, review } = useNeeds();
  const plans = useWaitingPlans(online);
  // What this page can't ask itself: a company's own decisions, invites, edits turned down and files to sort.
  const elsewhere = useWaits().filter(
    ({ key }) => !["approvals", "proposals", "questions", "review"].includes(key),
  );
  const [current, setCurrent] = useState<string>();
  const [settled, setSettled] = useState<ReadonlyMap<string, "answered" | "later">>(new Map());
  const [said, setSaid] = useState<string>();
  const [left, setLeft] = useState<"answered" | "later">("answered");
  const [phase, setPhase] = useState<"asking" | "reviewing" | "reviewed">("asking");
  if (!client)
    return status === "loading" ? (
      <PageLoading label="Opening your record" />
    ) : (
      <Clear title="No record yet" />
    );

  const asks: ReadonlyArray<Ask> = [
    ...(Array.isArray(plans) ? plans : []).map((plan): Ask => ({
      kind: "approval",
      id: plan.approvalId,
      plan,
    })),
    ...proposals.map((proposal): Ask => ({ kind: "proposal", id: proposal.id, proposal })),
    ...questions.map((question): Ask => ({ kind: "question", id: question.id, question })),
  ].filter((ask) => !settled.has(ask.id));
  // Someone may be waiting, and nobody has said yet. Review begun now would hide them until its end, and a card shown now might not be the first.
  const asking = online
    ? listed === undefined || plans === undefined
    : status === "loading" || status === "connecting";
  // What arrives meanwhile waits its turn, so nothing takes a card out of someone's hands.
  const ask = asks.find(({ id }) => id === current) ?? asks[0];
  if (!asking && ask?.id !== current) setCurrent(ask?.id);
  const settle = (id: string, message?: string, how: "answered" | "later" = "answered") => {
    setLeft(how);
    setSettled((before) => new Map([...before, [id, how]]));
    setSaid(message);
  };

  if (phase === "asking" && asking && (!ask || ask.id !== current))
    return <PageLoading label="Opening your record" />;
  // Not hearing is not the same as nothing waiting, so nobody is told they're done.
  if (phase === "asking" && !ask && online && (listed === null || plans === "error"))
    return (
      <Clear title="Some of what waits didn't load.">
        <button
          type="button"
          onClick={() => {
            if (listed === null) void loadProposals();
            if (plans === "error") void loadPlans();
          }}
        >
          Try again
        </button>
      </Clear>
    );
  // Once review has begun it stays until its own end, so a new proposal never takes a card out of someone's hands.
  if (phase === "asking" && !ask && review.length > 0) setPhase("reviewing");
  if (phase === "reviewing") return <Review said={said} onDone={() => setPhase("reviewed")} />;
  if (ask) {
    const after = asks.length - 1 + review.length;
    return (
      <section className="today" data-kind={ask.kind}>
        <h1 className="sr-only">Needs you</h1>
        <AnimatePresence mode="popLayout" initial={false} custom={left}>
          <Pile key={ask.id} left={left}>
            <Card ask={ask} online={online} onDone={(message) => settle(ask.id, message)} />
          </Pile>
        </AnimatePresence>
        <footer className="after">
          <Later onPress={() => settle(ask.id, "It waits for you here.", "later")} />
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
  return (
    <Clear title={elsewhere.length > 0 ? "Nothing more to answer here." : "Nothing needs you."}>
      {elsewhere.length > 0 && <Say>The rest is linked at the top of this page.</Say>}
      {said && <Say>{said}</Say>}
      {([...settled.values()].includes("later") || review.length > 0) && (
        <button
          type="button"
          onClick={() => {
            setSettled(new Map([...settled].filter(([, how]) => how === "answered")));
            setPhase("asking");
          }}
        >
          Show what you put off
        </button>
      )}
      <Link to="/" className="button">
        Back to your data
      </Link>
    </Clear>
  );
}
