import type { PlanItem } from "@kipi/core";
import type { SyncClient } from "@kipi/sync";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useAutoAnimate } from "@formkit/auto-animate/react";

import { approvePlan } from "../approve.ts";
import { ask, errorOf, jsonPost } from "../ask.ts";
import { acceptedOf, undoneOf } from "../decode.ts";
import { wordsOf } from "../fields.ts";
import { LIST } from "../motion.ts";
import { fieldLabel, folderLabel, kindName } from "../names.ts";
import { loadProposals, useRecord } from "../record.ts";
import type { ProposalItem } from "../record.ts";
import { toast } from "../toast.tsx";
import { ApproveButton, Plan } from "./Approval.tsx";
import { noteTitle } from "./Palette.tsx";
import { Unfold } from "./Unfold.tsx";

type Planned = { readonly planHash: string; readonly items: ReadonlyArray<PlanItem> };
type Answer = { readonly done: true } | { readonly plan: Planned } | { readonly error: string };

async function decide(id: string, decision: "accept" | "reject", approvalId?: string): Promise<Answer> {
  const answer = await ask(`/api/proposals/${id}`, jsonPost({ decision, approvalId }));
  if (answer.kind === "offline") return { error: "You're offline, so nothing was decided." };
  if (answer.kind === "refused" && answer.status === 409 && "planHash" in answer)
    return { plan: { planHash: answer.planHash, items: answer.items } };
  void loadProposals();
  return answer.kind === "ok" ? { done: true } : { error: errorOf(answer, "That didn't go through.") };
}

export function Headline({ items }: { readonly items: ReadonlyArray<PlanItem> }) {
  const { client } = useRecord();
  const [first] = items;
  if (!first) return "A change";
  const open = first.baseRev > 0 && (
    <Link to="/n/$noteId" params={{ noteId: first.noteId }}>
      {noteTitle(client, first.noteId, first.path)}
    </Link>
  );
  const notes = items.length > 1 ? ` and ${items.length - 1} more` : "";
  if (first.baseRev === 0) return `A new note${notes}`;
  return (
    <>
      {first.patch.live?.after === false ? "Delete" : "A change to"} {open}
      {notes}
    </>
  );
}

const when = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** The one value that tells a new thing from the next in a long list. */
const TELLING = ["overall", "cgpa", "date", "issued", "start", "published", "status", "kind", "site"];

const aOrAn = (name: string) => `${/^[aeio]/i.test(name) ? "an" : "a"} ${name}`;

/** Where a note goes, as the person knows its folders. */
const placeOf = (path: string) => {
  const [area = "", ...rest] = path.split("/").slice(0, -1);
  if (area === "unorganized") return "Just arrived";
  return area === "" ? "The top" : folderLabel(rest.at(-1) ?? area);
};

/** One field says what it was and what it would be. Several are named, and the rest is a press away. */
function editsOf({ fields, live, body, path, class: privacy }: PlanItem["patch"]) {
  if (live?.after === false) return "Goes to Recently deleted for 30 days";
  const named = Object.entries(fields).filter(([name]) => name !== "id");
  const [only] = named;
  const moves = path?.before && path.after ? `${placeOf(path.before)} \u2192 ${placeOf(path.after)}` : "";
  const others = [...(privacy ? ["Privacy"] : []), ...(moves ? [moves] : []), ...(body ? ["Text"] : [])];
  if (only && named.length === 1 && others.length === 0) {
    const [name, { before, after }] = only;
    const was = wordsOf(name, before);
    return `${fieldLabel(name)}: ${was ? `${was} \u2192 ` : ""}${wordsOf(name, after) || "nothing"}`;
  }
  return [...others, ...named.map(([name]) => fieldLabel(name))].join(", ");
}

/** What a suggestion is about, and what it does. One that touches several notes is called by the most it does to any. */
export function linesOf({ kind, items }: ProposalItem, client: SyncClient | undefined) {
  const lead =
    items.find((item) => item.patch.live?.after === false) ??
    items.find((item) => item.baseRev > 0) ??
    items[0];
  if (!lead) return { title: "A change", said: "" };
  const more = items.length > 1 ? ` and ${items.length - 1} more` : "";
  if (kind === "conflict")
    return {
      title: `Two versions of ${lead.baseRev > 0 ? noteTitle(client, lead.noteId, lead.path) : "a note"}`,
      said: "They were changed in two places at once. Which one stays?",
    };
  if (lead.baseRev > 0) {
    const title = noteTitle(client, lead.noteId, lead.path) + more;
    return {
      title: lead.patch.live?.after === false ? `Delete ${title}` : title,
      said: editsOf(lead.patch),
    };
  }
  const { fields } = lead.patch;
  const after = (field: string) => wordsOf(field, fields[field]?.after);
  const telling = TELLING.find((field) => fields[field]?.after !== undefined);
  return {
    title: (after("title") || (lead.path.split("/").at(-1) ?? lead.path)) + more,
    said: `Adds ${aOrAn(kindName(after("type")))}${telling === undefined ? "" : `, ${after(telling)}`}`,
  };
}

/** One suggestion: what it would do in a line, both answers beside it, and every value a press away. */
function Suggestion({
  proposal,
  online,
  why,
  alone,
}: {
  readonly proposal: ProposalItem;
  readonly online: boolean;
  /** Why it stayed when the rest were accepted together. */
  readonly why?: string | undefined;
  /** The only one from its sender, so there is room to show all of it at once. */
  readonly alone: boolean;
}) {
  const { client } = useRecord();
  const [pressed, setPressed] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [failed, setError] = useState<string>();
  const [plan, setPlan] = useState<Planned>();
  const error = failed ?? why;
  const open = pressed ?? (alone || why !== undefined);
  const conflict = proposal.kind === "conflict";
  const { title, said } = linesOf(proposal, client);
  const changed = proposal.items.filter((item) => item.baseRev > 0);
  // A new note's kind and name are its line already.
  const unsaid = proposal.items.map((item) =>
    item.baseRev > 0 || proposal.items.length > 1
      ? item
      : {
          ...item,
          patch: {
            ...item.patch,
            fields: Object.fromEntries(
              Object.entries(item.patch.fields).filter(([name]) => name !== "type" && name !== "title"),
            ),
          },
        },
  );

  const send = async (decision: "accept" | "reject") => {
    setBusy(true);
    setError(undefined);
    setPlan(undefined);
    const answer = await decide(proposal.id, decision);
    setBusy(false);
    if ("plan" in answer) setPlan(answer.plan);
    if ("error" in answer) setError(answer.error);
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
    <li className="asked" data-card data-kind={proposal.kind}>
      <div className="asked-line">
        <button
          type="button"
          className="asked-what"
          data-line
          aria-expanded={open}
          onClick={() => setPressed(!open)}
        >
          <strong>{title}</strong> <small>{said}</small>
        </button>
        <div className="decide">
          <button
            type="button"
            data-usage="proposal-accept"
            // Once it asks for a passkey, that is what `y` presses.
            data-key={plan ? undefined : "y"}
            aria-label={conflict ? undefined : `Accept ${title}`}
            disabled={busy || !online}
            onClick={() => void send("accept")}
          >
            {conflict ? "Use the new one" : "Accept"}
          </button>
          <button
            type="button"
            className="ghost"
            data-usage="proposal-reject"
            data-key="x"
            aria-label={conflict ? undefined : `Reject ${title}`}
            disabled={busy || !online}
            onClick={() => void send("reject")}
          >
            {conflict ? "Keep mine" : "Reject"}
          </button>
        </div>
      </div>
      {proposal.autoApplyAt !== null && (
        <p className="small warn">Goes in by itself on {when(proposal.autoApplyAt)} unless you reject it.</p>
      )}
      <Unfold open={open}>
        <div className="approval">
          <Plan items={unsaid} />
          {changed.length > 0 && (
            <p className="small">
              {changed.map((item) => (
                <Link key={item.noteId} to="/n/$noteId" params={{ noteId: item.noteId }}>
                  Open {noteTitle(client, item.noteId, item.path)}
                </Link>
              ))}
            </p>
          )}
        </div>
      </Unfold>
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
      {plan && (
        <div className="approval" role="status">
          <p>
            This changes a value you checked, so it needs your passkey. Approving lets exactly this through:
          </p>
          <Plan items={plan.items} />
          <ApproveButton approve={approve} primary hotkey />
        </div>
      )}
    </li>
  );
}

/** Takes back everything one press accepted. */
async function undo(runs: ReadonlyArray<string>) {
  const answer = await ask("/api/proposals/undo", jsonPost({ runs }), undoneOf);
  if (answer.kind !== "ok")
    return toast.error(
      answer.kind === "offline"
        ? "You're offline, so nothing was undone."
        : errorOf(answer, "That couldn't be undone."),
    );
  const { undone, left } = answer.value;
  if (left === 0) return toast.success("Undone. Everything is as it was.");
  return toast.error(
    `${undone} undone, ${left} stayed: something changed since, or undoing would delete too many notes at once.`,
  );
}

/** As many as one request takes (`ACCEPT_ITEMS`, apps/worker/src/site.ts). */
const TOGETHER = 500;

/** What one agent, laptop or connector suggests. Accepting it all together never takes in what another one did. */
export function Suggestions({
  by,
  proposals,
  online,
}: {
  /** Who sent them, or nobody for two versions of a note, which are the person's own. */
  readonly by?: string;
  readonly proposals: ReadonlyArray<ProposalItem>;
  readonly online: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [left, setLeft] = useState<ReadonlyMap<string, string>>(new Map());
  const [list] = useAutoAnimate<HTMLUListElement>(LIST);
  const several = by !== undefined && proposals.length > 1;
  const acceptAll = async () => {
    setBusy(true);
    setError(undefined);
    // One press is one request: the record's limit on what one press may change holds for all of it.
    const ids = proposals.slice(0, TOGETHER).map(({ id }) => id);
    const answer = await ask("/api/proposals/accept", jsonPost({ ids }), acceptedOf);
    if (answer.kind !== "ok") {
      setBusy(false);
      return setError(
        answer.kind === "offline"
          ? "You're offline, so these still wait."
          : errorOf(answer, "That didn't go through, so these still wait."),
      );
    }
    const { accepted, runs } = answer.value;
    const kept = new Map(answer.value.left.map(({ id, why }) => [id, why]));
    setLeft(kept);
    await loadProposals();
    setBusy(false);
    if (accepted > 0 || kept.size > 0)
      toast.success(
        kept.size === 0 ? `${accepted} accepted` : `${accepted} accepted, ${kept.size} still need you`,
        runs.length > 0 ? { action: { label: "Undo", onClick: () => void undo(runs) } } : undefined,
      );
  };
  return (
    <section className="asked-by" aria-label={by === undefined ? "Two versions" : `From ${by}`}>
      {by !== undefined && (
        <header>
          <h3>From {by}</h3>
          {several && (
            <button
              type="button"
              className="primary"
              data-usage="proposal-accept-all"
              disabled={busy || !online}
              onClick={() => void acceptAll()}
            >
              {busy
                ? "Accepting…"
                : proposals.length > TOGETHER
                  ? `Accept the first ${TOGETHER}`
                  : proposals.length === 2
                    ? "Accept both"
                    : `Accept all ${proposals.length}`}
            </button>
          )}
        </header>
      )}
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
      <ul ref={list}>
        {proposals.map((proposal) => (
          <Suggestion
            key={proposal.id}
            proposal={proposal}
            online={online}
            why={left.get(proposal.id)}
            alone={!several}
          />
        ))}
      </ul>
    </section>
  );
}
