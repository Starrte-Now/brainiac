import type { SyncClient } from "@kipi/sync";
import type { LinkProps } from "@tanstack/react-router";

import { useWaitingPlans } from "./approve.ts";
import { useCompanies } from "./companies.ts";
import { useHanded } from "./handed.ts";
import { useNeeds } from "./needs.ts";
import { reachable, useRecord } from "./record.ts";

export interface Wait {
  readonly key: string;
  readonly label: string;
  readonly count: number;
  readonly link: Pick<LinkProps, "to" | "params" | "search">;
  /** Something stands still until the person answers. Sorting files and checking values can always go on later. */
  readonly pressing: boolean;
}

/** Edits the record turned down for good. One that needs a passkey, or a choice between two versions, is listed as that. */
export const refusedEdits = (client: SyncClient | undefined): Array<string> =>
  [...(client?.state.blocked ?? [])].flatMap(([noteId, list]) => {
    const latest = list.at(-1);
    return latest && !latest.needsApproval && !latest.proposalId && client?.working(noteId) !== undefined
      ? [noteId]
      : [];
  });

/** Checks the address where it is written, inside a list too. */
const go = (link: Wait["link"]) => link;

const some = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Everything that waits for the person, wherever it is decided, most pressing first. Nothing waits that isn't here. */
export function useWaits(): ReadonlyArray<Wait> {
  const { client, status } = useRecord();
  const online = reachable(status);
  const { proposals, questions, unsorted, review } = useNeeds();
  const plans = useWaitingPlans(online);
  const listed = useCompanies(online);
  const handed = useHanded();
  const approvals = Array.isArray(plans) ? plans.length : 0;
  const refused = refusedEdits(client);
  // What the person's agent is putting away waits for the agent.
  const files = unsorted.filter(({ sha256 }) => !handed.has(sha256)).length;
  const waits: ReadonlyArray<Wait> = [
    {
      key: "approvals",
      label: some(approvals, "change that needs your passkey", "changes that need your passkey"),
      count: approvals,
      link: go({ to: "/today" }),
      pressing: true,
    },
    {
      key: "proposals",
      label: some(proposals.length, "suggestion"),
      count: proposals.length,
      link: go({ to: "/today" }),
      pressing: true,
    },
    {
      key: "questions",
      label: some(questions.length, "question"),
      count: questions.length,
      link: go({ to: "/today" }),
      pressing: true,
    },
    ...refused.slice(0, 1).map((noteId) => ({
      key: "refused",
      label: `${some(refused.length, "edit")} not saved`,
      count: refused.length,
      link: go({ to: "/n/$noteId", params: { noteId } }),
      pressing: true,
    })),
    ...(listed?.invites ?? []).map(({ id, company }) => ({
      key: `invite ${id}`,
      label: `Invite to ${company}`,
      count: 1,
      link: go({ to: "/join", search: { invite: id } }),
      pressing: true,
    })),
    ...(listed?.companies ?? []).map(({ id, name, waiting = 0 }) => ({
      key: `company ${id}`,
      label: `${waiting} at ${name}`,
      count: waiting,
      link: go({ to: "/c/$companyId", params: { companyId: id } }),
      pressing: true,
    })),
    {
      key: "files",
      label: `${some(files, "file")} to sort`,
      count: files,
      link: go({ to: "/files" }),
      pressing: false,
    },
    {
      key: "review",
      label: `${review.length} not checked`,
      count: review.length,
      link: go({ to: "/today" }),
      pressing: false,
    },
  ];
  return waits.filter(({ count }) => count > 0);
}

export const pressingOf = (waits: ReadonlyArray<Wait>) =>
  waits.reduce((sum, { pressing, count }) => sum + (pressing ? count : 0), 0);
