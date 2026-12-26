import type { PlanItem } from "@kipi/core";
import { useAutoAnimate } from "@formkit/auto-animate/react";
import { toast } from "../toast.tsx";
import { Link } from "@tanstack/react-router";
import { CaretRight } from "@phosphor-icons/react";
import { useState } from "react";

import { approvePlan } from "../approve.ts";
import { LIST } from "../motion.ts";
import { ask, errorOf, jsonPost } from "../ask.ts";
import { acceptedOf, undoneOf } from "../decode.ts";
import { wordsOf } from "../fields.ts";
import { loadProposals, useRecord } from "../record.ts";
import type { ProposalItem } from "../record.ts";
import { fieldLabel } from "../names.ts";
import { ApproveButton, Plan } from "./Approval.tsx";
import { Clear } from "./Clear.tsx";
import { ListLoading } from "./Loading.tsx";
import { noteTitle } from "./Palette.tsx";
import { Say } from "./Say.tsx";
import { Unfold } from "./Unfold.tsx";

type Answer =
  | { readonly done: true }
  | { readonly plan: { readonly planHash: string; readonly items: ReadonlyArray<PlanItem> } }
  | { readonly error: string };

async function decide(id: string, decision: "accept" | "reject", approvalId?: string): Promise<Answer> {
  const answer = await ask(`/api/proposals/${id}`, jsonPost({ decision, approvalId }));
  if (answer.kind === "offline") return { error: "You're offline, so nothing was decided." };
  if (answer.kind === "refused" && answer.status === 409 && "planHash" in answer)
    return { plan: { planHash: answer.planHash, items: answer.items } };
  void loadProposals();
  return answer.kind === "ok" ? { done: true } : { error: errorOf(answer, "That didn't go through.") };
}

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

export function ProposalCard({
  proposal,
  online,
  why,
}: {
  readonly proposal: ProposalItem;
  readonly online: boolean;
  /** Why it stayed when the rest were accepted together. */
  readonly why?: string | undefined;
}) {
  const { client } = useRecord();
  const [busy, setBusy] = useState(false);
  const [failed, setError] = useState<string>();
  const error = failed ?? why;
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
    <div className="proposal" data-card data-kind={proposal.kind}>
      <p className="who">
        <span className="by">{proposal.by}</span>
        {conflict ? <span className="badge conflict">conflict</span> : null}
        {sensitive && <span className="badge sensitive">sensitive</span>}
      </p>
      <p className="what">
        <Headline items={proposal.items} conflict={conflict} />
      </p>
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
          // Once it asks for a passkey, that is what `y` presses.
          data-key={plan ? undefined : "y"}
          disabled={busy || !online}
          onClick={() => void send("accept")}
        >
          {conflict ? "Use this version" : "Accept"}
          <kbd aria-hidden>y</kbd>
        </button>
        <button
          type="button"
          data-usage="proposal-reject"
          data-key="x"
          disabled={busy || !online}
          onClick={() => void send("reject")}
        >
          {conflict ? "Keep the note as it is" : "Reject"}
          <kbd aria-hidden>x</kbd>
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
          <ApproveButton approve={approve} hotkey />
        </div>
      )}
    </div>
  );
}

/** The one value that tells a change from the next in a long list. */
const TELLING = ["overall", "cgpa", "date", "issued", "start", "published", "status", "kind", "site"];

/** A line for a change. One that touches several notes is called by the most it does to any of them. */
function lineOf({ items }: ProposalItem, client: ReturnType<typeof useRecord>["client"]) {
  const lead =
    items.find((item) => item.patch.live?.after === false) ??
    items.find((item) => item.baseRev > 0) ??
    items[0];
  if (!lead) return { type: "", title: "A change", value: "" };
  const { fields, live, body, path, class: privacy } = lead.patch;
  const after = (field: string) => wordsOf(field, fields[field]?.after);
  const more = items.length > 1 ? ` and ${items.length - 1} more` : "";
  if (lead.baseRev > 0)
    return {
      type: live?.after === false ? "Delete" : "Change",
      title: noteTitle(client, lead.noteId, lead.path) + more,
      value: [
        ...(privacy ? ["Privacy"] : []),
        ...(path?.before && path.after ? [`${placeOf(path.before)} \u2192 ${placeOf(path.after)}`] : []),
        ...Object.keys(fields).map((field) => fieldLabel(field)),
        ...(body ? ["Text"] : []),
      ].join(", "),
    };
  const telling = TELLING.find((field) => fields[field]?.after !== undefined);
  return {
    type: after("type"),
    title: (after("title") || (lead.path.split("/").at(-1) ?? lead.path)) + more,
    value: telling === undefined ? "" : after(telling),
  };
}

function Row({
  proposal,
  online,
  why,
}: {
  readonly proposal: ProposalItem;
  readonly online: boolean;
  readonly why: string | undefined;
}) {
  const { client } = useRecord();
  const [pressed, setPressed] = useState<boolean>();
  const open = pressed ?? why !== undefined;
  const { type, title, value } = lineOf(proposal, client);
  return (
    <li data-open={open || undefined} data-card>
      <button type="button" className="line" data-line aria-expanded={open} onClick={() => setPressed(!open)}>
        <span className="type">{type}</span>{" "}
        <span className="title">
          {title}
          {proposal.items.some((item) => item.class === "sensitive") && (
            <span className="badge sensitive"> sensitive</span>
          )}
        </span>{" "}
        <span className="value">{value}</span>
        <CaretRight size={15} aria-hidden />
      </button>
      <Unfold open={open}>
        <ProposalCard proposal={proposal} online={online} why={why} />
      </Unfold>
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

/** Where a note goes, as the person knows its folders. */
const placeOf = (path: string) => {
  const [area = "", ...rest] = path.split("/").slice(0, -1);
  if (area === "unorganized") return "Just arrived";
  if (area === "") return "The top";
  const name = (rest.at(-1) ?? area).replaceAll("-", " ");
  return name.charAt(0).toUpperCase() + name.slice(1);
};

/** What one agent, laptop or connector suggests. Accepting it all together never takes in what another one did. */
function Group({
  by,
  proposals,
  online,
}: {
  readonly by: string;
  readonly proposals: ReadonlyArray<ProposalItem>;
  readonly online: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [left, setLeft] = useState<ReadonlyMap<string, string>>(new Map());
  const [lines] = useAutoAnimate<HTMLUListElement>(LIST);
  const [only] = proposals;
  const files = proposals.every(({ items }) => items.some((item) => item.patch.path !== undefined));
  if (only && proposals.length === 1)
    return (
      <li>
        <ProposalCard proposal={only} online={online} why={left.get(only.id)} />
      </li>
    );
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
    <li className="group-by">
      <header>
        <div>
          <h2>{by}</h2>
          <p className="muted small">
            {files ? `Wants to file ${proposals.length} things` : `${proposals.length} changes`}
          </p>
        </div>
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
              : `Accept all ${proposals.length}`}
        </button>
      </header>
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
      <ul ref={lines} className="lines">
        {proposals.map((proposal) => (
          <Row key={proposal.id} proposal={proposal} online={online} why={left.get(proposal.id)} />
        ))}
      </ul>
    </li>
  );
}

/** As many as one request takes (`ACCEPT_ITEMS`, apps/worker/src/site.ts). */
const TOGETHER = 500;

export function Proposals() {
  const { status, proposals } = useRecord();
  const [list] = useAutoAnimate<HTMLUListElement>(LIST);
  const online = status === "live";
  if (proposals === undefined || proposals === null) {
    const away = status === "offline" || status === "signed-out";
    return (
      <section className="proposals">
        <header className="pane-head">
          <h1>Proposals</h1>
          {away ? (
            <p className="muted">Proposals live in your record: they show when you're online.</p>
          ) : (
            proposals === null && (
              <p className="muted">
                Proposals couldn't load.{" "}
                <button type="button" onClick={() => void loadProposals()}>
                  Try again
                </button>
              </p>
            )
          )}
        </header>
        {!away && proposals === undefined && <ListLoading label="Loading proposals" />}
      </section>
    );
  }
  // Two versions of a note are the person's to pick between, one at a time, so they come first and in no group.
  const changes = proposals.filter(({ kind }) => kind === "change");
  // By who sent them, never by name: an agent chooses its own, and could take the laptop's.
  const groups = [...Map.groupBy(changes, ({ from }) => from)];
  const nameOf = (theirs: ReadonlyArray<ProposalItem>) => {
    const [first] = theirs;
    const shared = groups.filter(([, other]) => other[0]?.by === first?.by).length > 1;
    return first ? `${first.by}${shared ? ` (${first.from.slice(-4)})` : ""}` : "";
  };
  if (proposals.length === 0)
    return (
      <Clear title="Nothing waits for you." art="checked">
        <Say>What your agents and connectors suggest shows up here.</Say>
        {!online && <p className="warn small">You're offline: deciding needs the record.</p>}
      </Clear>
    );
  return (
    <section className="proposals">
      <header className="pane-head">
        <h1>Proposals</h1>
        <p className="muted">
          {`${proposals.length === 1 ? "1 change waits" : `${proposals.length} changes wait`} for you, oldest first. ${
            proposals.some((proposal) => proposal.autoApplyAt !== null)
              ? "A held change applies on the date shown unless you reject it; the rest wait for you."
              : "Nothing here is in your record until you accept it."
          }`}
        </p>
        {!online && <p className="warn small">You're offline: deciding needs the record.</p>}
      </header>
      <ul ref={list}>
        {proposals
          .filter(({ kind }) => kind === "conflict")
          .map((proposal) => (
            <li key={proposal.id}>
              <ProposalCard proposal={proposal} online={online} />
            </li>
          ))}
        {groups.map(([from, theirs]) => (
          <Group key={from} by={nameOf(theirs)} proposals={theirs} online={online} />
        ))}
      </ul>
    </section>
  );
}
