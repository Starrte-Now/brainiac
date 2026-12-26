import type { PlanItem } from "@kipi/core";
import type { SyncClient } from "@kipi/sync";
import { Link } from "@tanstack/react-router";
import type { LinkProps } from "@tanstack/react-router";

import { useWaitingPlans } from "../approve.ts";
import { useCompanies } from "../companies.ts";
import { plainLine } from "../names.ts";
import { useNeeds } from "../needs.ts";
import { reachable, useRecord } from "../record.ts";
import { pressingOf, refusedEdits, useWaits } from "../waits.ts";
import { noteTitle } from "./Palette.tsx";
import { linesOf } from "./Suggestions.tsx";

interface Need {
  readonly about: string;
  readonly said: string;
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

/** The one thing someone waits on, by what it is. */
function useOnly(): Need | undefined {
  const { client, status } = useRecord();
  const { proposals, questions } = useNeeds();
  const plans = useWaitingPlans(reachable(status));
  const listed = useCompanies(reachable(status));
  if (Array.isArray(plans) && plans.length > 0)
    return {
      about: "Waits for your passkey",
      said: changeOf(client, plans[0]?.items),
      press: "See it",
      link: { to: "/today" },
    };
  const [proposal] = proposals;
  if (proposal)
    return {
      about: proposal.kind === "conflict" ? "Which one stays?" : `${proposal.by} suggests`,
      said: linesOf(proposal, client).title,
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
  return undefined;
}

/**
 * Home's one line of it. A single thing says what it is. Several are counted, as the bar counts them, and files that
 * arrived come up once nobody waits.
 */
export function FirstNeed() {
  const only = useOnly();
  const waits = useWaits();
  const pressing = waits.filter((wait) => wait.pressing);
  const count = pressingOf(waits);
  const files = waits.find(({ key }) => key === "files");
  const first: Need | undefined =
    count > 1
      ? {
          about: pressing.map(({ label }) => label).join(", "),
          said: `${count} things wait for your answer`,
          press: "Answer them",
          link: { to: "/today" },
        }
      : count === 1
        ? only
        : files && {
            about: "Just arrived",
            said: files.label,
            press: files.count === 1 ? "Sort it" : "Sort them",
            link: files.link,
          };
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
        <strong>{need.said}</strong>
      </p>
      <Link {...need.link} className="button">
        {need.press}
      </Link>
    </>
  );
}
