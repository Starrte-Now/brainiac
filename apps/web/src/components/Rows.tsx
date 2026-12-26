import type { Item, Mark, Question } from "@kipi/core";
import { useAutoAnimate } from "@formkit/auto-animate/react";
import { ArrowsClockwise, ArrowsLeftRight, Check, Circle, WarningCircle } from "@phosphor-icons/react";
import type { Icon } from "@phosphor-icons/react";
import { Link, useLocation } from "@tanstack/react-router";
import { useLayoutEffect, useRef } from "react";

import { glance, isYear, shortDetail } from "../glance.ts";
import { LIST } from "../motion.ts";
import { nameOf, plainLine } from "../names.ts";
import type { FileItem } from "../record.ts";
import { NoteLink } from "./Beside.tsx";
import { Hint } from "./Hint.tsx";

const MARKS: Record<Mark, { readonly icon: Icon; readonly label: string }> = {
  checked: { icon: Check, label: "Checked" },
  wrong: { icon: WarningCircle, label: "Looks wrong" },
  unproven: { icon: Circle, label: "Not checked or not proven" },
  stale: { icon: ArrowsClockwise, label: "Checked over a year ago, or expiring soon" },
  conflict: { icon: ArrowsLeftRight, label: "Conflicts with another note" },
};

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** A note's title morphs between pages under this name (styles.css, view transitions). Ids start with a digit. */
export const titleTransition = (noteId: string) => ({
  viewTransitionName: `n${noteId}`,
  viewTransitionClass: "title",
});

/** The note whose title heads the page being left, which is still on screen while the next one first renders. */
export const titleLeft = () => document.querySelector("h1")?.style.viewTransitionName;

/** One drawing before and after, so nothing is swapped: the ring fills, then the check is drawn on it. */
const Tick = ({ done }: { readonly done: boolean }) => (
  <svg className="settling" viewBox="0 0 20 20" data-done={done || undefined} aria-hidden>
    <circle className="ring" cx="10" cy="10" r="8" />
    <circle className="fill" cx="10" cy="10" r="9" />
    <path d="M6.2 10.4 8.9 13 13.9 7.6" pathLength={1} />
  </svg>
);

/** `settles`: where a value is being checked, so being right is something that happens in front of someone. */
export function MarkIcon({ mark, settles = false }: { readonly mark: Mark; readonly settles?: boolean }) {
  const { icon: Glyph, label } = MARKS[mark];
  const settling = settles && (mark === "unproven" || mark === "checked");
  return (
    <Hint hint={label} render={<span className="mark-icon" role="img" aria-label={label} />}>
      {settling ? (
        <Tick done={mark === "checked"} />
      ) : (
        <Glyph size={20} weight={mark === "checked" ? "bold" : "regular"} />
      )}
    </Hint>
  );
}

/** To the fraction: offsetHeight rounds, and the rows below would shift by what it drops. */
const heightOf = (row: HTMLElement) => row.getBoundingClientRect().height;

/** Opens a row's cut-off words over the row below. The list keeps its height, so no row moves from under the pointer. */
function openRow(row: HTMLElement) {
  const closed = heightOf(row);
  row.dataset["open"] = "";
  const grown = heightOf(row) - closed;
  row.style.marginBottom = `${-grown}px`;
  if (grown > 0) row.dataset["covers"] = "";
}

function closeRow(row: HTMLElement) {
  delete row.dataset["open"];
  delete row.dataset["covers"];
  row.style.marginBottom = "";
}

/**
 * The one box behind a list that follows the pointer from row to row. It's moved here rather than by a render: the page
 * beside the list renders while the box is on its way, and would hold it up.
 */
function useHighlight() {
  const box = useRef<HTMLSpanElement>(null);
  const lit = useRef<HTMLElement>(undefined);
  const place = () => {
    const at = box.current;
    const row = lit.current;
    if (!at || !row) return;
    const arriving = at.dataset["on"] === undefined;
    // It comes up where the pointer is, not from where it last was.
    if (arriving) at.style.transition = "none";
    at.style.transform = `translateY(${row.offsetTop}px)`;
    at.style.height = `${heightOf(row)}px`;
    if (!arriving) return;
    at.getBoundingClientRect();
    at.style.transition = "";
    at.dataset["on"] = "";
  };
  const show = (row: HTMLElement | undefined) => {
    if (row === lit.current) return;
    if (lit.current) closeRow(lit.current);
    lit.current = row;
    if (row) openRow(row);
    else delete box.current?.dataset["on"];
    place();
  };
  // A change synced in can move the row, or take it away.
  useLayoutEffect(() => {
    if (lit.current?.isConnected === false) show(undefined);
    else place();
  });
  return [box, show] as const;
}

function Row({
  item,
  file,
  score,
  about,
  asks,
  index,
  marks,
  cameFrom,
  beside,
  open,
  onHover,
}: {
  readonly item: Item;
  readonly file: FileItem | undefined;
  /** The note's own number, where its headline leaves it out. */
  readonly score: string | undefined;
  /** What the note says it is, for a kind whose headline is only its title. */
  readonly about: string | undefined;
  readonly asks: ReadonlyArray<Question>;
  readonly index: number;
  /** Some row of its list shows a mark, so the rest keep room for one. */
  readonly marks: boolean;
  readonly cameFrom: string | undefined;
  readonly open: string | undefined;
  readonly beside: boolean;
  readonly onHover: (row: HTMLElement, noteId: string) => void;
}) {
  const row = useRef<HTMLLIElement>(null);
  const hover = () => row.current && onHover(row.current, item.noteId);
  const title = titleTransition(item.noteId);
  const goingTo = useLocation({ select: ({ pathname }) => pathname === `/n/${item.noteId}` });
  const flagged = item.mark === "wrong" || item.mark === "conflict";
  const glanced = glance(item.headline);
  const name = nameOf(glanced.name, file);
  const value = glanced.value ?? score;
  const detail =
    name === glanced.name ? glanced.detail || about : file?.confirmed ? (file.name ?? "") : "Not sorted yet";
  // What proves an item is on its own page. The list keeps only what's off about it.
  const said = item.superseded ? "replaced" : item.aside.startsWith("proof:") ? "" : item.aside;
  // A sentence goes under the name. Only a word or two fits beside the value.
  const long = said.length > 24;
  const aside = long ? "" : said;
  return (
    <li
      ref={row}
      className="item"
      data-mark={item.mark}
      data-superseded={item.superseded || undefined}
      style={{ "--i": Math.min(index, 12) }}
      // A finger that lands on a row is most often scrolling past it.
      onPointerEnter={({ pointerType }) => pointerType !== "touch" && hover()}
    >
      <NoteLink
        noteId={item.noteId}
        beside={beside}
        open={open}
        className="headline"
        data-line
        onFocus={hover}
        aria-label={name === glanced.name ? item.headline : name}
        // Only the title that travels: Chrome takes five seconds to snapshot a thousand named rows.
        // While the note is open beside the list, its title there is the one that does.
        style={open !== item.noteId && (goingTo || cameFrom === title.viewTransitionName) ? title : undefined}
      >
        <span className="name">{plainLine(name)}</span>
        {detail && <small>{plainLine(shortDetail(detail))}</small>}
        {long && <small className={flagged ? "warn" : undefined}>{said}</small>}
      </NoteLink>
      {(asks.length > 0 || aside) && (
        <span className={flagged ? "aside warn" : "aside"}>
          {asks.length > 0 ? (
            <Link to="/today" hash="questions" className="ask" title={asks.map((q) => q.text).join("\n")}>
              {plural(asks.length, "question", "questions")}
            </Link>
          ) : null}
          {asks.length > 0 && aside ? " · " : ""}
          {aside}
        </span>
      )}
      {value !== undefined && (
        <span className={isYear(value) && score === undefined ? "when" : "value"}>{value}</span>
      )}
      {silent(item) ? marks && <span className="mark-icon" /> : <MarkIcon mark={item.mark} />}
      {item.mark === "checked" && !item.superseded && (
        <span className="sr-only" role="img" aria-label="Checked" />
      )}
    </li>
  );
}

/** Checked is how things should be, so only what isn't gets a mark. */
const quiet = ({ mark, superseded }: Item) => superseded || mark === "checked";

/** Not looked at yet is no fault of a line's. How many are is said once, at the top of the page. */
const silent = (item: Item) => quiet(item) || item.mark === "unproven";

/** How far a whole list can be trusted, in words. */
export const trustOf = (items: ReadonlyArray<Item>) => {
  const left = items.filter((item) => !quiet(item)).length;
  return left === 0 ? "All checked" : left === items.length ? "None checked yet" : `${left} not checked`;
};

const PREVIEW = 4;

/** The first few, what looks wrong before the rest and what was replaced after it. Nothing wrong is ever left out, nor a
 * single last item. */
export function previewOf(items: ReadonlyArray<Item>): ReadonlyArray<Item> {
  const flagged = items.filter(({ mark }) => mark === "wrong" || mark === "conflict");
  const rest = items
    .filter((item) => !flagged.includes(item))
    .toSorted((a, b) => Number(a.superseded) - Number(b.superseded));
  if (items.length <= PREVIEW + 1) return [...flagged, ...rest];
  return [...flagged, ...rest.slice(0, Math.max(PREVIEW - flagged.length, 0))];
}

/** What every row of a list is read with. */
export interface Reading {
  readonly fileFor: (noteId: string) => FileItem | undefined;
  /** A note's own number, where its headline leaves it out. */
  readonly scoreFor: (noteId: string) => string | undefined;
  /** What a note says it is, for a kind whose headline is only its title. */
  readonly aboutFor: (noteId: string) => string | undefined;
  readonly asks: ReadonlyMap<string, ReadonlyArray<Question>>;
  readonly cameFrom: string | undefined;
  /** Whether a note opens beside the list, and which one is open there. */
  readonly beside: boolean;
  readonly open: string | undefined;
  readonly onPoint: (noteId: string) => void;
}

export function Rows({
  items,
  reading: { fileFor, scoreFor, aboutFor, asks, cameFrom, beside, open, onPoint },
}: {
  readonly items: ReadonlyArray<Item>;
  readonly reading: Reading;
}) {
  const [list] = useAutoAnimate<HTMLUListElement>(LIST);
  const [box, highlight] = useHighlight();
  return (
    <div className="rows" onPointerLeave={() => highlight(undefined)}>
      <span ref={box} className="row-hover" aria-hidden />
      <ul ref={list}>
        {items.map((item, index) => (
          <Row
            key={item.noteId}
            item={item}
            file={fileFor(item.noteId)}
            score={scoreFor(item.noteId)}
            about={aboutFor(item.noteId)}
            asks={asks.get(item.noteId) ?? []}
            index={index}
            marks={!items.every(silent)}
            cameFrom={cameFrom}
            beside={beside}
            open={open}
            onHover={(row, noteId) => {
              highlight(row);
              onPoint(noteId);
            }}
          />
        ))}
      </ul>
    </div>
  );
}
