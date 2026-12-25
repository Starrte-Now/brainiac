import { Link } from "@tanstack/react-router";

import { useWaitingPlans } from "../approve.ts";
import { glance } from "../glance.ts";
import { plainLine } from "../names.ts";
import { useNeeds } from "../needs.ts";
import { useRecord } from "../record.ts";

interface Need {
  readonly about: string;
  readonly said: string;
  /** A value to check is shown as large as one. */
  readonly value?: boolean;
  readonly press: string;
  readonly to: "/today" | "/review" | "/proposals";
}

/** The first thing someone waits on, then a value to check. What just arrived is asked about before any value. */
export function useNeed(arrived: boolean): Need | undefined {
  const { status } = useRecord();
  const { proposals, questions, review } = useNeeds();
  const plans = useWaitingPlans(status === "live");
  if (Array.isArray(plans) && plans.length > 0)
    return {
      about: "Waits for your passkey",
      said: "A change to your record",
      press: "See it",
      to: "/today",
    };
  const [proposal] = proposals;
  const theirs = proposals.filter(({ by, kind }) => kind === "change" && by === proposal?.by).length;
  // An import is a list to read down, not a hundred cards to press through.
  if (proposal?.kind === "change" && theirs > 1)
    return {
      about: `${proposal.by} suggests`,
      said: `${theirs} changes to your record`,
      press: "See them",
      to: "/proposals",
    };
  if (proposal)
    return {
      about: proposal.kind === "conflict" ? "Two versions of a note" : `${proposal.by} suggests`,
      said:
        proposal.kind === "conflict"
          ? "Which one is right?"
          : proposal.items.length === 1
            ? "A change to your record"
            : `${proposal.items.length} changes to your record`,
      press: "See it",
      to: "/today",
    };
  const [question] = questions;
  if (question) return { about: "A question for you", said: question.text, press: "Answer", to: "/today" };
  const [item] = arrived ? [] : review;
  if (!item) return undefined;
  const { name, value } = glance(item.headline);
  return {
    about: value === undefined ? "Is this right?" : plainLine(name),
    said: value ?? plainLine(name),
    value: value !== undefined,
    press: "Check it",
    to: "/review",
  };
}

export function NeedsYou({ need }: { readonly need: Need }) {
  return (
    <section className="needs-you" aria-label="Needs you">
      <i className="dot" aria-hidden />
      <p>
        <small>{need.about}</small>
        <strong data-value={need.value || undefined}>{need.said}</strong>
      </p>
      <Link to={need.to} className="button">
        {need.press}
      </Link>
    </section>
  );
}
