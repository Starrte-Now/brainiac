import type { PlanItem } from "@kipi/core";
import type { SyncClient } from "@kipi/sync";
import { Link } from "@tanstack/react-router";
import type { LinkProps } from "@tanstack/react-router";

import { useWaitingPlans } from "../approve.ts";
import { useCompanies } from "../companies.ts";
import { glance } from "../glance.ts";
import { plainLine } from "../names.ts";
import { useNeeds } from "../needs.ts";
import { reachable, useRecord } from "../record.ts";
import { refusedEdits, useWaits } from "../waits.ts";
import { noteTitle } from "./Palette.tsx";
import { WaitLinks } from "./Waits.tsx";

interface Need {
  readonly about: string;
  readonly said: string;
  /** A value to check is shown as large as one. */
  readonly value?: boolean;
  readonly press: string;
  readonly link: Pick<LinkProps, "to" | "params" | "search">;
}

/** One change in a few words, so a delete never reads like an edit. */
function changeOf(client: SyncClient | undefined, items: ReadonlyArray<PlanItem> = []) {
  const [first] = items;
  if (!first || items.length > 1 || first.baseRev === 0) return "A change to your record";
  const title = plainLine(noteTitle(client, first.noteId, first.path));
  return first.patch.live?.after === false ? `Delete ${title}` : `A change to ${title}`;
}

/** The first thing someone waits on, then a value to check. What just arrived is asked about before any value. */
export function useNeed(arrived: boolean): Need | undefined {
  const { client, status } = useRecord();
  const { proposals, questions, review } = useNeeds();
  const plans = useWaitingPlans(reachable(status));
  const listed = useCompanies(reachable(status));
  if (Array.isArray(plans) && plans.length > 0)
    return {
      about: "Waits for your passkey",
      said: plans.length > 1 ? `${plans.length} changes to your record` : changeOf(client, plans[0]?.items),
      press: "See it",
      link: { to: "/today" },
    };
  const [proposal] = proposals;
  const theirs = proposals.filter(({ by, kind }) => kind === "change" && by === proposal?.by).length;
  // An import is a list to read down, not a hundred cards to press through.
  if (proposal?.kind === "change" && theirs > 1)
    return {
      about: `${proposal.by} suggests`,
      said: `${theirs} changes to your record`,
      press: "See them",
      link: { to: "/proposals" },
    };
  if (proposal)
    return {
      about: proposal.kind === "conflict" ? "Two versions of a note" : `${proposal.by} suggests`,
      said:
        proposal.kind === "conflict"
          ? "Which one is right?"
          : proposal.items.length === 1
            ? changeOf(client, proposal.items)
            : `${proposal.items.length} changes to your record`,
      press: "See it",
      link: { to: "/today" },
    };
  const [question] = questions;
  if (question)
    return { about: "A question for you", said: question.text, press: "Answer", link: { to: "/today" } };
  const [refused] = refusedEdits(client);
  if (refused !== undefined)
    return {
      about: "Not saved",
      said: "Your record turned down an edit",
      press: "See why",
      link: { to: "/n/$noteId", params: { noteId: refused } },
    };
  const invite = listed?.invites[0];
  if (invite)
    return {
      about: "You're invited",
      said: `Join ${invite.company}`,
      press: "See it",
      link: { to: "/join", search: { invite: invite.id } },
    };
  const company = listed?.companies.find(({ waiting = 0 }) => waiting > 0);
  if (company)
    return {
      about: company.name,
      said: company.waiting === 1 ? "A decision for an owner" : `${company.waiting} decisions for an owner`,
      press: "See them",
      link: { to: "/c/$companyId", params: { companyId: company.id } },
    };
  const [item] = arrived ? [] : review;
  if (!item) return undefined;
  const { name, value } = glance(item.headline);
  return {
    about: value === undefined ? "Is this right?" : plainLine(name),
    said: value ?? plainLine(name),
    value: value !== undefined,
    press: "Check it",
    link: { to: "/review" },
  };
}

/** The first thing that waits, then the way to every other kind. */
export function NeedsYou({
  need,
  here,
}: {
  readonly need: Need | undefined;
  /** The kind the page it stands on already shows. */
  readonly here: "files";
}) {
  const waits = useWaits().filter(({ key }) => key !== here);
  const rest = need && waits.length === 1 && waits[0]?.count === 1 ? [] : waits;
  if (!need && rest.length === 0) return null;
  return (
    <section className="needs-you" aria-label="Needs you">
      {need && <First need={need} />}
      {rest.length > 0 && (
        <nav className="waits" aria-label="Everything that needs you">
          <WaitLinks waits={rest} />
        </nav>
      )}
    </section>
  );
}

/**
 * Home's one line of it: the first thing that waits, or else files that arrived. How many more there are is in the bar,
 * and values to check can always wait.
 */
export function FirstNeed() {
  const need = useNeed(true);
  const files = useWaits().find(({ key }) => key === "files");
  const first: Need | undefined =
    need ??
    (files && {
      about: "Just arrived",
      said: files.label,
      press: files.count === 1 ? "Sort it" : "Sort them",
      link: files.link,
    });
  if (!first) return null;
  return (
    <section className="needs-you" aria-label="Needs you">
      <First need={first} />
    </section>
  );
}

function First({ need }: { readonly need: Need }) {
  return (
    <>
      <i className="dot" aria-hidden />
      <p key={need.said}>
        <small>{need.about}</small>
        <strong data-value={need.value || undefined}>{need.said}</strong>
      </p>
      <Link {...need.link} className="button">
        {need.press}
      </Link>
    </>
  );
}
