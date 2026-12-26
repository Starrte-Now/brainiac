import type { Item } from "@kipi/core";
import { CalendarBlank, CaretRight, Copy, MagnifyingGlass } from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";
import { use, useState } from "react";

import { copy } from "../copy.ts";
import { OpenFind } from "../finding.ts";
import { groupLabel, plainly } from "../names.ts";
import { nextDeadline, shelvesOf } from "../shelves.ts";
import type { AtHand, Shelf } from "../shelves.ts";
import type { parsedNotes } from "../review.ts";
import { previewOf, Rows } from "./Rows.tsx";
import type { Reading } from "./Rows.tsx";
import { Unfold } from "./Unfold.tsx";

/** The page asks before it shows. What someone came for is nearly always one thing. */
export function Ask() {
  const open = use(OpenFind);
  return (
    <button type="button" className="home-ask" data-usage="home-ask" onClick={open}>
      <MagnifyingGlass size={30} weight="bold" aria-hidden />
      <span>What do you need?</span>
      <kbd>⌘K</kbd>
    </button>
  );
}

/** The few facts a form is most likely to want, on paper, each a press from the clipboard. */
export function Slips({ hands }: { readonly hands: ReadonlyArray<AtHand> }) {
  if (hands.length === 0) return null;
  return (
    // A new row for new cards: scores come in after the deadline, and the browser would stay scrolled to that one.
    <ul key={hands.map(({ noteId }) => noteId).join()} className="slips" aria-label="Ready to copy">
      {hands.map(({ noteId, label, value, copies, said }) => (
        <li key={`${noteId}:${label}`} className="slip">
          <Link to="/n/$noteId" params={{ noteId }}>
            <small>{label}</small>
            <strong>{value}</strong>
            <span>{said}</span>
          </Link>
          <button type="button" aria-label={`Copy ${label}, ${copies}`} onClick={() => copy(copies)}>
            <Copy size={16} aria-hidden />
            Copy
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The shelf left open, so coming back from a note finds the page as it was. */
let left: string | undefined;

const saidOf = ({ label, kinds }: Shelf, deadline: string | undefined) =>
  label === "Applying to" && deadline !== undefined
    ? `Next deadline ${plainly(deadline)}`
    : kinds.map(([type, { length }]) => `${groupLabel(type)} ${length}`).join(", ");

export function Shelves({
  items,
  notes,
  now,
  reading,
}: {
  readonly items: ReadonlyArray<Item>;
  readonly notes: ReturnType<typeof parsedNotes>;
  readonly now: number;
  readonly reading: Reading;
}) {
  const [open, setOpen] = useState(left);
  const deadline = nextDeadline(notes, now)?.date;
  return (
    <div className="shelves record-list">
      {shelvesOf(items).map((shelf) => {
        const { label, kinds, count } = shelf;
        const shown = open === label;
        return (
          <section key={label} aria-label={label}>
            <h2>
              <button
                type="button"
                data-line
                aria-expanded={shown}
                onClick={() => {
                  left = shown ? undefined : label;
                  setOpen(left);
                }}
              >
                <span>{label}</span>
                <small>{saidOf(shelf, deadline)}</small>
                <span className="count">{count}</span>
                <CaretRight size={16} aria-hidden />
              </button>
            </h2>
            <Unfold open={shown}>
              <div className="shelf-body">
                <Rows items={previewOf(kinds.flatMap(([, list]) => list))} reading={reading} />
                <nav aria-label={`Everything in ${label}`}>
                  {kinds.map(([type, { length }]) => (
                    <Link key={type} to="/" hash={type}>
                      {groupLabel(type)} <span className="count">{length}</span>
                    </Link>
                  ))}
                </nav>
              </div>
            </Unfold>
          </section>
        );
      })}
    </div>
  );
}

/** The same record laid out other ways, for when the question isn't what but when or where. */
export function OtherWays({ dated }: { readonly dated: boolean }) {
  return (
    <p className="other-ways">
      Also as{" "}
      {dated && (
        <>
          <Link to="/" search={{ view: "timeline" }}>
            a timeline
          </Link>{" "}
          or{" "}
        </>
      )}
      <Link to="/" search={{ view: "folders" }}>
        folders
      </Link>
    </p>
  );
}

/** A phone's way to the diary, whose place in the bar is Add's. */
export function ToDiary() {
  return (
    <Link to="/diary" className="home-more">
      <CalendarBlank size={20} aria-hidden />
      Diary
    </Link>
  );
}
