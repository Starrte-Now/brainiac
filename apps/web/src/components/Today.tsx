import { Link, useLocation } from "@tanstack/react-router";
import type { LinkProps } from "@tanstack/react-router";
import { Fragment, useEffect, useState } from "react";
import type { ReactNode } from "react";

import { loadPlans, useWaitingPlans } from "../approve.ts";
import { useNeeds } from "../needs.ts";
import { loadProposals, useRecord } from "../record.ts";
import { pressingOf, useWaits } from "../waits.ts";
import { ApprovalCard } from "./Approvals.tsx";
import { Clear } from "./Clear.tsx";
import { PageLoading } from "./Loading.tsx";
import { Questions } from "./Questions.tsx";
import { Say } from "./Say.tsx";
import { Suggestions } from "./Suggestions.tsx";
import { ToCheck, unchecked, useToCheck } from "./Values.tsx";

/** What this page answers itself. The rest is decided on a page of its own, so it is a line that leads there. */
const HERE: ReadonlySet<string> = new Set(["approvals", "proposals", "questions", "files", "review"]);

/** Something that waits, with the way to it. */
function Leads({
  said,
  press,
  link,
}: {
  readonly said: string;
  readonly press: string;
  readonly link: Pick<LinkProps, "to" | "params" | "search">;
}) {
  return (
    <div className="asked asked-line">
      <strong>{said}</strong>
      <Link {...link} className="button quiet">
        {press}
      </Link>
    </div>
  );
}

/**
 * What came first stays first. Something that arrives meanwhile goes under what is there, so nothing moves from under a
 * finger that is on its way down.
 */
function useInOrder<T extends { readonly id: string }>(
  blocks: ReadonlyArray<T>,
  shown: boolean,
): ReadonlyArray<T> {
  const [seen, setSeen] = useState<ReadonlyArray<string>>([]);
  const fresh = shown ? blocks.filter(({ id }) => !seen.includes(id)) : [];
  if (fresh.length > 0) setSeen([...seen, ...fresh.map(({ id }) => id)]);
  return blocks.toSorted((a, b) => seen.indexOf(a.id) - seen.indexOf(b.id));
}

/** Everything that waits for the person, on one page: what stands still until they answer, then what can wait. */
export function Today() {
  const { client, status, proposals: listed } = useRecord();
  const online = status === "live";
  const { proposals, questions } = useNeeds();
  const plans = useWaitingPlans(online);
  const waits = useWaits();
  const toCheck = useToCheck();
  const [said, setSaid] = useState<string>();
  const hash = useLocation({ select: (location) => location.hash });

  const changes = proposals.filter(({ kind }) => kind === "change");
  // By who sent them, never by name: an agent chooses its own, and could take the laptop's.
  const senders = [...Map.groupBy(changes, ({ from }) => from)];
  const nameOf = (from: string, by: string) =>
    senders.filter(([, theirs]) => theirs[0]?.by === by).length > 1 ? `${by} (${from.slice(-4)})` : by;
  const conflicts = proposals.filter(({ kind }) => kind === "conflict");
  // Someone may be waiting, and nobody has said yet. A line shown now might not be the first.
  const asking = online
    ? listed === undefined || plans === undefined
    : status === "loading" || status === "connecting";
  const waiting: ReadonlyArray<{ readonly id: string; readonly shown: ReactNode }> = [
    ...(Array.isArray(plans) ? plans : []).map((plan) => ({
      id: plan.approvalId,
      shown: (
        <ul className="approvals">
          <ApprovalCard plan={plan} onDone={setSaid} />
        </ul>
      ),
    })),
    ...(conflicts.length > 0
      ? [{ id: "conflicts", shown: <Suggestions proposals={conflicts} online={online} /> }]
      : []),
    ...senders.map(([from, theirs]) => ({
      id: from,
      shown: <Suggestions by={nameOf(from, theirs[0]?.by ?? "")} proposals={theirs} online={online} />,
    })),
    ...(questions.length > 0 ? [{ id: "questions", shown: <Questions onSaved={setSaid} /> }] : []),
    ...waits
      .filter(({ key }) => !HERE.has(key))
      .map(({ key, label, link }) => ({
        id: key,
        shown: <Leads said={label} press="See it" link={link} />,
      })),
  ];
  const blocks = useInOrder(waiting, !asking);
  const files = waits.find(({ key }) => key === "files");
  const count = pressingOf(waits);
  const some = blocks.length > 0 || files !== undefined || unchecked(toCheck.soon) > 0;

  // An email, or an older link, leads to one part of the page, which comes in after the page does.
  const ready = client !== undefined && !asking && (some || toCheck.later.length > 0);
  useEffect(() => {
    if (ready && hash) document.querySelector(`#${CSS.escape(hash)}`)?.scrollIntoView();
  }, [ready, hash]);

  if (!client)
    return status === "loading" ? (
      <PageLoading label="Opening your record" />
    ) : (
      <Clear title="No record yet" />
    );
  if (asking) return <PageLoading label="Opening your record" />;
  if (!online && !some)
    return (
      <Clear title="You're offline.">
        <Say>What needs you shows up here once you're back. Your notes are still on this device.</Say>
      </Clear>
    );
  // Not hearing is not the same as nothing waiting, so nobody is told they're done.
  const unheard = online && (listed === null || plans === "error");
  if (!some && !unheard && toCheck.soon.length + toCheck.later.length === 0)
    return (
      <Clear title="Nothing needs you." art="checked">
        <Say>{said ?? "Suggestions and questions from your AI show up here."}</Say>
        <Link to="/" className="button">
          Back to Home
        </Link>
      </Clear>
    );
  return (
    <section className="needs">
      <header className="pane-head">
        <h1>{some || unheard ? "Needs you" : "Nothing needs you."}</h1>
        {said && (
          <p className="muted" role="status">
            {said}
          </p>
        )}
        {unheard && (
          <p>
            Some of what waits didn't load.{" "}
            <button
              type="button"
              onClick={() => {
                if (listed === null) void loadProposals();
                if (plans === "error") void loadPlans();
              }}
            >
              Try again
            </button>
          </p>
        )}
      </header>
      {blocks.length > 0 && (
        <section aria-labelledby="waiting">
          <h2 id="waiting">
            Waiting for your answer <span className="count">{count}</span>
          </h2>
          {blocks.map(({ id, shown }) => (
            <Fragment key={id}>{shown}</Fragment>
          ))}
        </section>
      )}
      {files && (
        <section aria-labelledby="arrived">
          <h2 id="arrived">Just arrived</h2>
          <Leads
            said={files.label}
            press={files.count === 1 ? "Say what it is" : "Say what they are"}
            link={files.link}
          />
        </section>
      )}
      <ToCheck list={toCheck} open={hash === "to-check"} />
    </section>
  );
}
