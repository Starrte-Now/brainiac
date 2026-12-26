import { headline, parseRequirement, requirementsOf } from "@kipi/core";
import type { Manifest, ReviewNote } from "@kipi/core";
import type { SyncClient } from "@kipi/sync";
import { CheckCircle, Circle } from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";
import { Fragment, useState } from "react";

import { commitEdit, tickRequirement } from "../fields.ts";
import { arriving, saveOnline } from "../record.ts";
import type { Status } from "../record.ts";
import { gapOf } from "../gaps.ts";
import { nameAndValue } from "../glance.ts";
import { timeLeft } from "../names.ts";
import { parsedNotes } from "../review.ts";
import { Tickbox } from "./Pick.tsx";

export function Requirements({
  client,
  manifest,
  application,
  status,
  disabled,
}: {
  readonly client: SyncClient;
  readonly manifest: Manifest | null;
  readonly application: ReviewNote;
  readonly status: Status;
  readonly disabled: boolean;
}) {
  const [now] = useState(Date.now);
  const [issue, setIssue] = useState<string>();
  const notes = parsedNotes(client);
  const items = [application.data["requirements"] ?? []].flat();
  const byId = new Map(notes.map((note) => [note.id, note]));
  const judged = requirementsOf(application, notes, now);
  const met = judged.filter((r) => r.status === "met").length;
  const { deadline } = application.data;
  const left = typeof deadline === "string" ? timeLeft(deadline, now) : undefined;
  if (items.length === 0 && left === undefined) return null;
  // What's missing comes first, and the first of it is what to do next. Each keeps its place in the note for ticking.
  const ordered = judged
    .map((requirement, i) => ({ requirement, i }))
    .toSorted((a, b) => Number(a.requirement.status === "met") - Number(b.requirement.status === "met"));
  const next = ordered.find(({ requirement }) => requirement.status !== "met")?.i;
  const tick = async (index: number, need: string, done: boolean) => {
    setIssue(
      await commitEdit(client, application.id, (raw) => tickRequirement(raw, index, need, done), saveOnline),
    );
  };
  return (
    <section className="requirements" aria-label="Requirements">
      <h2>
        {left && <strong>{left}</strong>}
        {items.length > 0 && (
          <span>
            {/* Before the record has arrived, what it lacks isn't known. */}
            {arriving(status) ? "Checking…" : `${met} of ${judged.length} met`}
          </span>
        )}
      </h2>
      {items.length > 0 && (
        <ul>
          {ordered.map(({ requirement, i }) => {
            const parsed = parseRequirement(items[i]);
            const manual = !("invalid" in parsed) && parsed.check === "manual";
            const isMet = requirement.status === "met";
            return (
              <li key={i} className={isMet ? "met" : "missing"} data-next={i === next || undefined}>
                {manual ? (
                  <Tickbox
                    checked={isMet}
                    disabled={disabled}
                    label={`${requirement.need}: done`}
                    onTick={(done) => void tick(i, requirement.need, done)}
                  />
                ) : isMet ? (
                  <CheckCircle size={15} weight="fill" aria-label="Met" />
                ) : (
                  <Circle size={15} aria-label="Missing" />
                )}
                <div>
                  <div>{requirement.need}</div>
                  <div className="why">
                    {isMet && requirement.by.length > 0 && (
                      <>
                        Met by{" "}
                        {requirement.by.map((id, j) => {
                          const note = byId.get(id);
                          return (
                            <Fragment key={id}>
                              {j > 0 && ", "}
                              <Link to="/n/$noteId" params={{ noteId: id }}>
                                {note ? nameAndValue(headline(note, manifest)) : id}
                              </Link>
                            </Fragment>
                          );
                        })}
                      </>
                    )}
                    {isMet && manual && "Ticked by you."}
                    {!isMet && manual && "Tick it once it's done."}
                    {!isMet && !manual && !arriving(status) && gapOf(requirement, items[i])}
                    {!isMet && !manual && status === "offline" && (
                      <span className="warn">
                        {" "}
                        Offline, this tab may not hold every note, so one it lacks may meet it.
                      </span>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {issue && (
        <p className="error small" role="alert">
          {issue}
        </p>
      )}
    </section>
  );
}
