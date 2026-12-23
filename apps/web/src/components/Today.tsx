import type { Question } from "@kipi/core";
import { useState } from "react";
import type { ReactNode } from "react";

import { useWaitingPlans } from "../approve.ts";
import type { Waiting } from "../approve.ts";
import { useKey } from "../keys.ts";
import { useNeeds } from "../needs.ts";
import { notesOf, useRecord } from "../record.ts";
import type { FileItem, ProposalItem } from "../record.ts";
import { AddFile, said as adding, useProgress } from "./AddFile.tsx";
import { ApprovalCard } from "./Approvals.tsx";
import { fileLabel } from "./Files.tsx";
import { Mark } from "./Mark.tsx";
import { Checklist } from "./Onboarding.tsx";
import { ProposalCard } from "./Proposals.tsx";
import { Proof } from "./Proof.tsx";
import { QuestionCard } from "./Questions.tsx";
import { Review } from "./Review.tsx";
import { Say } from "./Say.tsx";
import { WhatIsThis } from "./WhatIsThis.tsx";

/** What can come before review: things someone is waiting on, whichever page used to hold them. */
type Ask =
  | { readonly kind: "approval"; readonly id: string; readonly plan: Waiting }
  | { readonly kind: "proposal"; readonly id: string; readonly proposal: ProposalItem }
  | { readonly kind: "file"; readonly id: string; readonly file: FileItem }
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
  waiting,
  onDone,
  onFailed,
}: {
  readonly ask: Ask;
  readonly online: boolean;
  /** How many more files wait to be sorted, drawn as the pile under this one. */
  readonly waiting: number;
  readonly onDone: (said?: string) => void;
  /** The answer didn't save, so it's asked again. */
  readonly onFailed: () => void;
}) {
  switch (ask.kind) {
    case "approval":
      return <ApprovalCard plan={ask.plan} onDone={onDone} />;
    case "proposal":
      return <ProposalCard proposal={ask.proposal} online={online} />;
    case "file":
      return (
        <li className="sorting">
          <Proof proof={{ file: ask.file, page: undefined }} waiting={waiting} />
          <div>
            <h2>What is this?</h2>
            <p>{fileLabel(ask.file)}</p>
            <WhatIsThis file={ask.file} onDone={() => onDone()} onFailed={onFailed} />
          </div>
        </li>
      );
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
  const { client, status, files } = useRecord();
  const online = status === "live";
  const { proposals, questions, unsorted, review } = useNeeds();
  const progress = useProgress();
  const plans = useWaitingPlans(online);
  const [settled, setSettled] = useState<ReadonlyMap<string, "answered" | "later">>(new Map());
  const [said, setSaid] = useState<string>();
  const [phase, setPhase] = useState<"asking" | "reviewing" | "reviewed">("asking");
  // Files that just arrived are asked about at once, even in the middle of a review: someone is adding them now.
  const [known, setKnown] = useState(unsorted.length);
  if (unsorted.length !== known) {
    setKnown(unsorted.length);
    if (unsorted.length > known) setPhase("asking");
  }
  if (!client) return <Clear title={status === "loading" ? "Opening your record" : "No record yet"} />;

  const asks: ReadonlyArray<Ask> = [
    ...(Array.isArray(plans) ? plans : []).map((plan): Ask => ({
      kind: "approval",
      id: plan.approvalId,
      plan,
    })),
    ...proposals.map((proposal): Ask => ({ kind: "proposal", id: proposal.id, proposal })),
    ...unsorted.map((file): Ask => ({ kind: "file", id: file.sha256, file })),
    ...questions.map((question): Ask => ({ kind: "question", id: question.id, question })),
  ].filter((ask) => !settled.has(ask.id));
  const [ask] = asks;
  const settle = (id: string, message?: string, how: "answered" | "later" = "answered") => {
    setSettled((before) => new Map([...before, [id, how]]));
    setSaid(message);
  };

  // Once review has begun it stays until its own end, so a new proposal never takes a card out of someone's hands.
  if (phase === "asking" && !ask && review.length > 0) setPhase("reviewing");
  if (phase === "reviewing") return <Review said={said} onDone={() => setPhase("reviewed")} />;
  if (ask) {
    const after = asks.length - 1 + review.length;
    return (
      <section className="today" data-kind={ask.kind}>
        <h1 className="sr-only">Today</h1>
        <ul className="one">
          <Card
            key={ask.id}
            ask={ask}
            online={online}
            waiting={unsorted.length - 1}
            onDone={(message) => settle(ask.id, message)}
            onFailed={() => setSettled((before) => new Map([...before].filter(([id]) => id !== ask.id)))}
          />
        </ul>
        <footer className="after">
          <Later onPress={() => settle(ask.id, "It waits for you here.", "later")} />
          <span role="status">{said}</span>
          <span>{after === 0 ? "Last one" : `${after} more after this`}</span>
        </footer>
      </section>
    );
  }
  if (progress) return <Clear title={adding(progress)} />;
  if (!online && status !== "connecting")
    return (
      <Clear title="You're offline.">
        <Say>What needs you shows up here once you're back. Your notes are still on this device.</Say>
      </Clear>
    );
  if (notesOf(client).length === 0 && files.length === 0)
    return online ? (
      <Clear title="Start with one document.">
        <Say>A transcript, a test report, an old CV. Or ask your Claude to file something.</Say>
        <AddFile />
        <Checklist items={[]} files={0} quiet />
      </Clear>
    ) : (
      <Clear title="Opening your record" />
    );
  return (
    <Clear title="Nothing needs you.">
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
    </Clear>
  );
}
