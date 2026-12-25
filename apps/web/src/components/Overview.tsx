import { reviewQueue } from "@kipi/core";
import type { Item, Mark, Question } from "@kipi/core";
import { Tooltip } from "@base-ui/react/tooltip";
import { useAutoAnimate } from "@formkit/auto-animate/react";
import { ArrowsClockwise, ArrowsLeftRight, Check, Circle, WarningCircle } from "@phosphor-icons/react";
import type { Icon } from "@phosphor-icons/react";
import { Link, useLocation } from "@tanstack/react-router";
import { motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { Skeleton } from "skullet/react";

import { glance, scoreOf } from "../glance.ts";
import { useMedia, WIDE } from "../media.ts";
import { LIST, SPRING } from "../motion.ts";
import { questionsOf } from "../questions.ts";
import { groupLabel, groupRank, nameOf, plainLine } from "../names.ts";
import { arriving, fileOfNote, useRecord } from "../record.ts";
import type { FileItem } from "../record.ts";
import { overviewOf, parsedNotes } from "../review.ts";
import { yearsOf } from "../years.ts";
import { AddFile } from "./AddFile.tsx";
import { CheckProfiles } from "./Drift.tsx";
import { Checklist } from "./Onboarding.tsx";
import { Peek } from "./Peek.tsx";
import { proofOf } from "./Proof.tsx";
import { MissingFromSearch } from "./SearchGap.tsx";
import { Timeline } from "./Timeline.tsx";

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
export const titleTransition = (noteId: string) => ({ viewTransitionName: `n${noteId}` });

/** The note whose title heads the page being left, which is still on screen while the next one first renders. */
const titleLeft = () => document.querySelector("h1")?.style.viewTransitionName;

export function MarkIcon({ mark }: { readonly mark: Mark }) {
  const { icon: Glyph, label } = MARKS[mark];
  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={<span className="mark-icon" role="img" aria-label={label} />}>
        <Glyph size={20} weight={mark === "checked" ? "bold" : "regular"} />
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Positioner sideOffset={6}>
          <Tooltip.Popup className="tip">{label}</Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

function Row({
  item,
  file,
  score,
  asks,
  index,
  hovered,
  cameFrom,
  onHover,
}: {
  readonly item: Item;
  readonly file: FileItem | undefined;
  /** The note's own number, where its headline leaves it out. */
  readonly score: string | undefined;
  readonly asks: ReadonlyArray<Question>;
  readonly index: number;
  readonly hovered: boolean;
  readonly cameFrom: string | undefined;
  readonly onHover: (noteId: string | undefined) => void;
}) {
  const title = titleTransition(item.noteId);
  const goingTo = useLocation({ select: ({ pathname }) => pathname === `/n/${item.noteId}` });
  const flagged = item.mark === "wrong" || item.mark === "conflict";
  const glanced = glance(item.headline);
  const name = nameOf(glanced.name, file);
  const value = glanced.value ?? score;
  const detail =
    name === glanced.name ? glanced.detail : file?.confirmed ? (file.name ?? "") : "Not sorted yet";
  // What proves an item is on its own page. The list keeps only what's off about it.
  const said = item.superseded ? "replaced" : item.aside.startsWith("proof:") ? "" : item.aside;
  // A sentence goes under the name. Only a word or two fits beside the value.
  const long = said.length > 24;
  const aside = long ? "" : said;
  return (
    <li
      className="item"
      data-mark={item.mark}
      data-superseded={item.superseded || undefined}
      style={{ "--i": Math.min(index, 12) }}
      onPointerEnter={() => onHover(item.noteId)}
    >
      {hovered && <motion.span layoutId="row-hover" className="row-hover" transition={SPRING} />}
      <Link
        to="/n/$noteId"
        params={{ noteId: item.noteId }}
        className="headline"
        onFocus={() => onHover(item.noteId)}
        aria-label={name === glanced.name ? item.headline : name}
        // Only the title that travels: Chrome takes five seconds to snapshot a thousand named rows.
        style={goingTo || cameFrom === title.viewTransitionName ? title : undefined}
      >
        {plainLine(name)}
        {detail && <small>{plainLine(detail)}</small>}
        {long && <small className={flagged ? "warn" : undefined}>{said}</small>}
      </Link>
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
      {value !== undefined && <span className="value">{value}</span>}
      {item.superseded ? <span className="mark-icon" /> : <MarkIcon mark={item.mark} />}
    </li>
  );
}

function Group({
  type,
  items,
  asks,
  fileFor,
  scoreFor,
  cameFrom,
  onPoint,
}: {
  readonly cameFrom: string | undefined;
  readonly scoreFor: (noteId: string) => string | undefined;
  readonly onPoint: (noteId: string) => void;
  readonly fileFor: (noteId: string) => FileItem | undefined;
  readonly type: string;
  readonly items: ReadonlyArray<Item>;
  readonly asks: ReadonlyMap<string, ReadonlyArray<Question>>;
}) {
  const [list] = useAutoAnimate<HTMLUListElement>(LIST);
  const [hovered, setHovered] = useState<string | undefined>(undefined);
  return (
    <section className="group">
      <h2>
        {groupLabel(type)}
        {type === "Profile" && (
          <span className="group-action">
            <CheckProfiles />
          </span>
        )}
      </h2>
      <ul ref={list} onPointerLeave={() => setHovered(undefined)}>
        {items.map((item, index) => (
          <Row
            key={item.noteId}
            item={item}
            file={fileFor(item.noteId)}
            score={scoreFor(item.noteId)}
            asks={asks.get(item.noteId) ?? []}
            index={index}
            hovered={hovered === item.noteId}
            cameFrom={cameFrom}
            onHover={(noteId) => {
              setHovered(noteId);
              if (noteId) onPoint(noteId);
            }}
          />
        ))}
      </ul>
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

/** Where the record stands, worst first, in one line. */
function standing({ wrong, conflict, unproven, stale }: ReturnType<typeof overviewOf>["counts"]) {
  if (wrong > 0) return `${plural(wrong, "value looks", "values look")} wrong.`;
  if (conflict > 0) return `${plural(conflict, "note disagrees", "notes disagree")} with another.`;
  if (unproven > 0) return `${plural(unproven, "item isn't", "items aren't")} checked yet.`;
  if (stale > 0) return `${plural(stale, "item needs", "items need")} another look.`;
  return "Everything here is checked.";
}

export function Overview() {
  const { client, manifest, status, schemaLoaded, proposals, files } = useRecord();
  const [now] = useState(Date.now);
  const [cameFrom] = useState(titleLeft);
  const wide = useMedia(WIDE);
  const [pointed, point] = usePointed();
  if (!client) return status === "loading" ? <OverviewLoading /> : <p className="empty">No record yet.</p>;
  const { items, counts } = overviewOf(client, manifest, now, proposals);
  if (items.length === 0 && status !== "live") return <OverviewLoading />;
  const asks = Map.groupBy(questionsOf(client, manifest, now), (q) => q.about ?? q.noteId);
  const fileFor = (noteId: string) => fileOfNote(client, files, noteId);
  const groups = [...Map.groupBy(items, (item) => item.type)].toSorted(
    ([a], [b]) => groupRank(a) - groupRank(b),
  );
  const notes = parsedNotes(client);
  const byId = new Map(notes.map((note) => [note.id, note]));
  const years = yearsOf(items, (noteId) => byId.get(noteId)?.data, now);
  const shown =
    items.find((item) => item.noteId === pointed) ??
    items.find((item) => proofOf(client, files, item.noteId, byId.get(item.noteId)?.data ?? {})) ??
    groups[0]?.[1][0];
  return (
    <section className="overview" data-peek={(wide && shown !== undefined) || undefined}>
      <header className="record-head">
        <h1>Your data</h1>
        <AddFile />
        <p data-tour="stats">
          {arriving(status)
            ? "Getting the latest…"
            : items.length === 0
              ? "Nothing in your record yet."
              : standing(counts)}
          {status === "live" && schemaLoaded && reviewQueue(items).length > 0 && (
            <Link to="/review">Check them, worst first</Link>
          )}
        </p>
        {status === "offline" && (
          <p>This device's copy. The checks and your sensitive notes come in when you're online.</p>
        )}
        <MissingFromSearch online={status === "live"} />
      </header>
      <Checklist items={items} files={files.length} />
      {years && <Timeline years={years} now={now} onPoint={point} />}
      <div className="record-list">
        <Tooltip.Provider delay={450}>
          {groups.map(([type, group]) => (
            <Group
              key={type}
              type={type}
              items={group}
              asks={asks}
              fileFor={fileFor}
              cameFrom={cameFrom}
              scoreFor={(noteId) => scoreOf(byId.get(noteId)?.data)}
              onPoint={point}
            />
          ))}
        </Tooltip.Provider>
      </div>
      {wide && shown && (
        <aside className="peek" aria-hidden inert>
          <Peek client={client} manifest={manifest} files={files} notes={notes} item={shown} now={now} />
        </aside>
      )}
    </section>
  );
}
