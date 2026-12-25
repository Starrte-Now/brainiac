import type { Item, Mark, Question } from "@kipi/core";
import { useAutoAnimate } from "@formkit/auto-animate/react";
import NumberFlow from "@number-flow/react";
import {
  ArrowLeft,
  ArrowsClockwise,
  ArrowsLeftRight,
  Check,
  Circle,
  WarningCircle,
} from "@phosphor-icons/react";
import type { Icon } from "@phosphor-icons/react";
import { Link, useLocation, useSearch } from "@tanstack/react-router";
import { createElement, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Skeleton } from "skullet/react";

import { aboutOf, glance, isYear, scoreOf, shortDetail } from "../glance.ts";
import { kindIcon } from "../icons.ts";
import { useMedia, WIDE } from "../media.ts";
import { calm, LIST, PHONE } from "../motion.ts";
import { questionsOf } from "../questions.ts";
import { groupLabel, groupRank, nameOf, plainLine } from "../names.ts";
import { fileOfNote, useRecord } from "../record.ts";
import type { FileItem } from "../record.ts";
import { overviewOf, parsedNotes } from "../review.ts";
import { useCurrentInView, useGlide } from "../tabrow.ts";
import { yearsOf } from "../years.ts";
import { AddFile } from "./AddFile.tsx";
import { Beside, NoteLink } from "./Beside.tsx";
import { CheckProfiles } from "./Drift.tsx";
import { Hint } from "./Hint.tsx";
import { Checklist } from "./Onboarding.tsx";
import { NeedsYou, useNeed } from "./NeedsYou.tsx";
import { Peek } from "./Peek.tsx";
import { proofOf } from "./Proof.tsx";
import { MissingFromSearch } from "./SearchGap.tsx";
import { Timeline } from "./Timeline.tsx";
import { YearPages } from "./YearPages.tsx";

const MARKS: Record<Mark, { readonly icon: Icon; readonly label: string }> = {
  checked: { icon: Check, label: "Checked" },
  wrong: { icon: WarningCircle, label: "Looks wrong" },
  unproven: { icon: Circle, label: "Not checked or not proven" },
  stale: { icon: ArrowsClockwise, label: "Checked over a year ago, or expiring soon" },
  conflict: { icon: ArrowsLeftRight, label: "Conflicts with another note" },
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const SAMPLE = [
  ["Application", ["Graduate application, autumn intake"]],
  ["Education", ["Bachelor of Science, Example University", "Higher secondary certificate"]],
  ["TestScore", ["English test, academic module", "Graduate admissions test"]],
] as const;

function OverviewLoading() {
  return (
    <section className="overview">
      <header className="record-head">
        <h1>Your data</h1>
      </header>
      <Skeleton loading label="Loading your record">
        {SAMPLE.map(([type, headlines]) => (
          <section key={type} className="group">
            <h2>{type}</h2>
            <ul>
              {headlines.map((headline) => (
                <li key={headline} className="item">
                  <span className="headline">{headline}</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </Skeleton>
    </section>
  );
}

/** A note's title morphs between pages under this name (styles.css, view transitions). Ids start with a digit. */
export const titleTransition = (noteId: string) => ({
  viewTransitionName: `n${noteId}`,
  viewTransitionClass: "title",
});

/** The note whose title heads the page being left, which is still on screen while the next one first renders. */
const titleLeft = () => document.querySelector("h1")?.style.viewTransitionName;

/** One drawing before and after, so nothing is swapped: the ring fills, then the check is drawn on it. */
export const Tick = ({ done }: { readonly done: boolean }) => (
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
  first,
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
  /** The first kind on the page: the tour shows what a mark is on its first row. */
  readonly first: boolean;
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
      data-tour={first && index === 0 ? "marks" : undefined}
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
            <Link to="/questions" className="ask" title={asks.map((q) => q.text).join("\n")}>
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
      {quiet(item) ? marks && <span className="mark-icon" /> : <MarkIcon mark={item.mark} />}
      {item.mark === "checked" && !item.superseded && (
        <span className="sr-only" role="img" aria-label="Checked" />
      )}
    </li>
  );
}

/** Checked is how things should be, so only what isn't gets a mark. */
const quiet = ({ mark, superseded }: Item) => superseded || mark === "checked";

const countOf = (items: ReadonlyArray<Item>) =>
  `${items.length}${items.every(quiet) ? " · all checked" : ""}`;

const PREVIEW = 4;

/** The first few of a kind, what looks wrong before the rest. Nothing wrong is ever left out, nor a single last item. */
function previewOf(items: ReadonlyArray<Item>): ReadonlyArray<Item> {
  if (items.length <= PREVIEW + 1) return items;
  const flagged = items.filter(({ mark }) => mark === "wrong" || mark === "conflict");
  const rest = items.filter((item) => !flagged.includes(item));
  return [...flagged, ...rest.slice(0, Math.max(PREVIEW - flagged.length, 0))];
}

/** Every kind has the same path, so the hash decides which is the one shown. */
const ONE = { exact: true, includeHash: true, includeSearch: false };

/** One kind at a time, or a little of each. Its place is in the address, so Back and a reload keep it. */
function Kinds({ groups }: { readonly groups: ReadonlyArray<readonly [string, ReadonlyArray<Item>]> }) {
  const hash = useLocation({ select: (location) => location.hash });
  const row = useCurrentInView(hash, groups.length);
  useGlide(row, "kinds", hash);
  return (
    <nav ref={row} className="kind-tabs" data-tabs aria-label="Kinds of data">
      <Link to="/" activeOptions={ONE}>
        Overview
      </Link>
      {groups.map(([type, items]) => (
        <Link key={type} to="/" hash={type} activeOptions={ONE}>
          {createElement(kindIcon(type), { size: 18, "aria-hidden": true })}
          {groupLabel(type)}{" "}
          <span className="count">
            <NumberFlow value={items.length} />
          </span>
        </Link>
      ))}
    </nav>
  );
}

/** A kind is the one being read once it starts this far up: a little under the bar and the row, which both stay. */
const UNDER = 190;

/** On a phone the row goes to a kind further down the page, stays in sight, and says which one is being read. */
function KindJumps({ groups }: { readonly groups: ReadonlyArray<readonly [string, ReadonlyArray<Item>]> }) {
  const [at, setAt] = useState(groups[0]?.[0]);
  const here = groups.some(([type]) => type === at) ? at : groups[0]?.[0];
  const row = useCurrentInView(here, groups.length);
  // A short kind near the end can't reach the top, so the one pressed stays the one lit until a finger scrolls on.
  const pressed = useRef(false);
  useEffect(() => {
    const read = () => {
      if (pressed.current) return;
      const passed = [...document.querySelectorAll<HTMLElement>(".group[data-kind]")].filter(
        (group) => group.getBoundingClientRect().top < UNDER,
      );
      setAt(passed.at(-1)?.dataset["kind"]);
    };
    const free = () => {
      pressed.current = false;
    };
    addEventListener("scroll", read, { passive: true });
    addEventListener("touchmove", free, { passive: true });
    addEventListener("wheel", free, { passive: true });
    return () => {
      removeEventListener("scroll", read);
      removeEventListener("touchmove", free);
      removeEventListener("wheel", free);
    };
  }, []);
  return (
    <nav ref={row} className="kind-tabs" data-tabs aria-label="Kinds of data">
      {groups.map(([type, items]) => (
        <button
          key={type}
          type="button"
          aria-current={type === here ? "location" : undefined}
          onClick={() => {
            pressed.current = true;
            setAt(type);
            document
              .querySelector(`.group[data-kind="${CSS.escape(type)}"]`)
              ?.scrollIntoView({ behavior: calm() ? "instant" : "smooth" });
          }}
        >
          {groupLabel(type)} <span className="count">{items.length}</span>
        </button>
      ))}
    </nav>
  );
}

function Group({
  type,
  items,
  first,
  whole,
  titled,
  asks,
  fileFor,
  scoreFor,
  aboutFor,
  cameFrom,
  beside,
  open,
  onPoint,
}: {
  readonly open: string | undefined;
  readonly beside: boolean;
  readonly cameFrom: string | undefined;
  readonly scoreFor: (noteId: string) => string | undefined;
  readonly aboutFor: (noteId: string) => string | undefined;
  readonly onPoint: (noteId: string) => void;
  readonly fileFor: (noteId: string) => FileItem | undefined;
  readonly type: string;
  readonly items: ReadonlyArray<Item>;
  readonly first: boolean;
  /** Every item, rather than the first few and a way to the rest. */
  readonly whole: boolean;
  /** Unless the page it's alone on is already named after it. */
  readonly titled: boolean;
  readonly asks: ReadonlyMap<string, ReadonlyArray<Question>>;
}) {
  const [list] = useAutoAnimate<HTMLUListElement>(LIST);
  const [box, highlight] = useHighlight();
  const listed = whole ? items : previewOf(items);
  const check = type === "Profile" && (
    <span className="group-action">
      <CheckProfiles />
    </span>
  );
  return (
    <section className="group" data-kind={type}>
      {titled && (
        <h2>
          {!beside && createElement(kindIcon(type), { size: 22, "aria-hidden": true })}
          {groupLabel(type)} <span className="count">{countOf(items)}</span>
          {beside && check}
        </h2>
      )}
      {!beside && check}
      <div className="rows" onPointerLeave={() => highlight(undefined)}>
        <span ref={box} className="row-hover" aria-hidden />
        <ul ref={list}>
          {listed.map((item, index) => (
            <Row
              key={item.noteId}
              item={item}
              file={fileFor(item.noteId)}
              score={scoreFor(item.noteId)}
              about={aboutFor(item.noteId)}
              asks={asks.get(item.noteId) ?? []}
              index={index}
              first={first}
              marks={!listed.every(quiet)}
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
      {listed.length < items.length && (
        <Link
          to="/"
          hash={type}
          className="show-all"
          aria-label={`Show all ${items.length}: ${groupLabel(type)}`}
        >
          Show all {items.length}
        </Link>
      )}
    </section>
  );
}

const POINT_MS = 90;

/** The row whose page is shown beside the list. Moving across rows on the way to one doesn't open each of them. */
function usePointed() {
  const [pointed, setPointed] = useState<string>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const point = (noteId: string) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setPointed(noteId), POINT_MS);
  };
  return [pointed, point] as const;
}

/** What disagrees, if anything does. That much is left to check is no news: the bar's dot says it on every page. */
function trouble({ wrong, conflict }: ReturnType<typeof overviewOf>["counts"]) {
  if (wrong > 0) return plural(wrong, "value looks wrong", "values look wrong");
  if (conflict > 0) return `${plural(conflict, "note disagrees", "notes disagree")} with another`;
  return undefined;
}

export function Overview() {
  const { client, manifest, status, schemaLoaded, proposals, files } = useRecord();
  const [now] = useState(Date.now);
  const [cameFrom] = useState(titleLeft);
  const wide = useMedia(WIDE);
  const [pointed, point] = usePointed();
  const { note: openNote } = useSearch({ strict: false });
  const beside = !useMedia(PHONE);
  // Values to check are marked on their own rows here.
  const need = useNeed(true);
  const hash = useLocation({ select: (location) => location.hash });
  const shownHash = useRef(hash);
  useEffect(() => {
    if (hash === shownHash.current) return;
    shownHash.current = hash;
    // A list opened from halfway down the page starts at its own top.
    scrollTo({ top: 0 });
  }, [hash]);
  if (!client) return status === "loading" ? <OverviewLoading /> : <p className="empty">No record yet.</p>;
  const { items, counts } = overviewOf(client, manifest, now, proposals);
  if (items.length === 0 && status !== "live") return <OverviewLoading />;
  const off = trouble(counts);
  const asks = Map.groupBy(questionsOf(client, manifest, now), (q) => q.about ?? q.noteId);
  const fileFor = (noteId: string) => fileOfNote(client, files, noteId);
  const groups = [...Map.groupBy(items, (item) => item.type)].toSorted(
    ([a], [b]) => groupRank(a) - groupRank(b),
  );
  const kind = groups.find(([type]) => type === hash)?.[0];
  const open = kind === undefined ? groups : groups.filter(([type]) => type === kind);
  const inView = kind === undefined ? items : items.filter((item) => item.type === kind);
  // A phone gives a kind a page of its own, with the way back above it.
  const alone = !beside && kind !== undefined ? groupLabel(kind) : undefined;
  const notes = parsedNotes(client);
  const byId = new Map(notes.map((note) => [note.id, note]));
  const years = yearsOf(items, (noteId) => byId.get(noteId)?.data, now);
  const shown =
    inView.find((item) => item.noteId === pointed) ??
    inView.find((item) => proofOf(client, files, item.noteId, byId.get(item.noteId)?.data ?? {})) ??
    open[0]?.[1][0];
  return (
    <section className="overview" data-peek={(wide && shown !== undefined) || undefined}>
      {alone && (
        <Link to="/" className="back">
          <ArrowLeft size={18} weight="bold" aria-hidden />
          Your data
        </Link>
      )}
      <header className="record-head">
        <h1>{alone ?? "Your data"}</h1>
        <AddFile />
        {alone && <p>{countOf(inView)}</p>}
        {items.length === 0 && <p>Nothing in your record yet.</p>}
        {status === "live" && schemaLoaded && off && (
          <p>
            <Link to="/values" className="warn">
              {off}
            </Link>
          </p>
        )}
        <MissingFromSearch online={status === "live"} />
      </header>
      {kind === undefined && <NeedsYou need={need} here="review" />}
      {beside && groups.length > 1 && <Kinds groups={groups} />}
      {kind === undefined && <Checklist items={items} files={files.length} />}
      {kind === undefined &&
        years &&
        (beside ? <Timeline years={years} open={openNote} onPoint={point} /> : <YearPages years={years} />)}
      {!beside && kind === undefined && groups.length > 1 && <KindJumps groups={groups} />}
      <div className="record-list">
        {open.map(([type, group], index) => (
          <Group
            key={type}
            type={type}
            items={group}
            first={index === 0}
            whole={kind !== undefined}
            titled={alone === undefined}
            asks={asks}
            fileFor={fileFor}
            cameFrom={cameFrom}
            beside={beside}
            open={openNote}
            scoreFor={(noteId) => scoreOf(byId.get(noteId)?.data)}
            aboutFor={(noteId) => aboutOf(byId.get(noteId)?.data)}
            onPoint={point}
          />
        ))}
      </div>
      {wide && shown && openNote === undefined && (
        <aside className="peek" aria-hidden inert>
          <Peek
            key={shown.noteId}
            client={client}
            manifest={manifest}
            files={files}
            notes={notes}
            item={shown}
            now={now}
          />
        </aside>
      )}
      <Beside noteId={openNote} label={items.find(({ noteId }) => noteId === openNote)?.headline} />
    </section>
  );
}
