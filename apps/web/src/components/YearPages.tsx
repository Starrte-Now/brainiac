import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";

import { calm } from "../motion.ts";
import { dayIn, linesOf, paged } from "../years.ts";
import type { Drawn, Moment, Years } from "../years.ts";
import { NoteLink } from "./Beside.tsx";
import { textWidth, useDrawing } from "./Timeline.tsx";

const LANE = 38;
const LEVEL = 15;
const LINE = 7;
const LISTED = 5;
/** Room for a year's four figures under the picture of the record. */
const FIGURES = 42;

/** A note opens as its own page here, so the year it was opened from is kept for the way back. */
let leftAt: number | undefined;

const linkTo = (moment: Moment) => ({
  noteId: moment.noteId,
  beside: false,
  open: undefined,
  "data-going": moment.going || undefined,
  "data-loose": moment.loose || undefined,
  "data-untitled": moment.untitled || undefined,
});

function placeOf(drawn: Drawn): CSSProperties {
  if (drawn.as === "bar") return { left: drawn.left, width: drawn.width, top: drawn.lane * LANE };
  return { left: drawn.left, top: drawn.lane * LANE + 10 };
}

/** The whole record in small. It says which year is open, and a press on another goes there. */
function RecordMap({
  years,
  year,
  width,
  onYear,
}: {
  readonly years: Years;
  readonly year: number;
  readonly width: number;
  readonly onYear: (year: number) => void;
}) {
  const many = years.to - years.from;
  const across = (t: number) => `${((t - years.from) / many) * 100}%`;
  const lines = linesOf(years);
  const deep = Math.max(...lines.map(({ line }) => line + 1), 0) * LINE;
  // The open year is always named, and the others where they don't run into it or each other.
  const apart = Math.ceil((FIGURES * many) / Math.max(width, 1));
  const named = (one: number) =>
    one === year || ((one - years.from) % apart === 0 && Math.abs(one - year) >= apart);
  return (
    <div className="year-map" style={{ height: deep + 46 }}>
      <span className="year-map-open" style={{ width: `${100 / many}%` }} />
      {lines.map(({ moment, line }) => (
        <i
          key={moment.noteId}
          data-going={moment.going || undefined}
          style={{
            left: across(moment.from),
            "--x": ((moment.from - years.from) / many).toFixed(3),
            width: `calc(${((moment.to - moment.from) / many) * 100}% - ${moment.going ? 0 : 1.5}px)`,
            top: 9 + line * LINE,
          }}
        />
      ))}
      {years.rows
        .filter(({ of }) => of === "kind")
        .flatMap(({ moments }) => moments)
        .map(({ noteId, from, loose }) => (
          <b
            key={noteId}
            style={{
              left: across(loose ? from + 0.5 : from),
              top: 9 + deep,
              "--x": ((from - years.from) / many).toFixed(3),
            }}
          />
        ))}
      {Array.from({ length: many }, (_, i) => years.from + i).map((one) => (
        <button
          key={one}
          type="button"
          aria-pressed={one === year}
          aria-label={`${one}`}
          style={{ left: across(one), width: `${100 / many}%` }}
          onClick={() => onYear(one)}
        >
          {named(one) && one}
        </button>
      ))}
    </div>
  );
}

/** The years on a phone: one fills the screen, a swipe turns to the next, and what happened in it is named below. */
export function YearPages({ years }: { readonly years: Years }) {
  const [width, setWidth] = useState(0);
  const [year, setYear] = useState(() =>
    leftAt !== undefined && leftAt >= years.from && leftAt < years.to ? leftAt : years.latest,
  );
  const [whole, setWhole] = useState<number>();
  const drawing = useDrawing();
  const section = useRef<HTMLElement>(null);
  const pages = useRef<HTMLDivElement>(null);
  const shown = useRef(year);
  const measure = useCallback((element: HTMLDivElement | null) => {
    pages.current = element;
    if (!element) return;
    setWidth(element.clientWidth);
    const sized = new ResizeObserver(() => setWidth(element.clientWidth));
    sized.observe(element);
    return () => sized.disconnect();
  }, []);
  // On its year before anything is seen, and again when the phone is turned.
  useLayoutEffect(() => {
    if (pages.current) pages.current.scrollLeft = (shown.current - years.from) * width;
    section.current?.style.setProperty("--at", `${shown.current - years.from}`);
  }, [width, years.from]);

  const turned = ({ scrollLeft, clientWidth }: HTMLElement) => {
    if (clientWidth === 0) return;
    const at = scrollLeft / clientWidth;
    section.current?.style.setProperty("--at", `${at}`);
    const now = Math.min(Math.max(years.from + Math.round(at), years.from), years.to - 1);
    if (now === shown.current) return;
    shown.current = now;
    leftAt = now;
    setYear(now);
  };
  const { now, places, dots, levels, counts, listed } = paged(years, year, width, textWidth);
  const many = years.to - years.from;
  const list = whole === year || listed.length === LISTED + 1 ? listed : listed.slice(0, LISTED);
  const [most] = counts;

  return (
    <section className="year-pages" aria-label="Your years" ref={section} data-drawing={drawing || undefined}>
      <RecordMap
        years={years}
        year={year}
        width={width}
        onYear={(one) =>
          pages.current?.scrollTo({
            left: (one - years.from) * width,
            behavior: calm() ? "instant" : "smooth",
          })
        }
      />
      <div className="year-turn" ref={measure} onScroll={({ currentTarget }) => turned(currentTarget)}>
        <div className="year-reel" style={{ width: `${many * 100}%` }}>
          <div className="year-months" aria-hidden>
            {Array.from({ length: many }, (_, i) => (
              <span key={i}>
                {"JFMAMJJASOND".split("").map((month, at) => (
                  <small key={at}>{month}</small>
                ))}
              </span>
            ))}
          </div>
          <ul>
            {width > 0 &&
              places.map(({ row, drawn, lanes, here, unsaid }) => (
                <li key={row.label} data-away={!here || undefined}>
                  <div className="whose">
                    <span>
                      {row.label}
                      {row.moments.some(({ untitled }) => untitled) && <i className="dot" aria-hidden />}
                    </span>
                    {unsaid && unsaid !== row.label && <small>{unsaid}</small>}
                  </div>
                  <div className="lanes" style={{ height: lanes * LANE - 4 }}>
                    {drawn.map((thing) => {
                      if (thing.as === "pile") return undefined;
                      const text = thing.as === "bar" ? thing.text : undefined;
                      return (
                        <NoteLink
                          key={thing.moment.noteId}
                          {...linkTo(thing.moment)}
                          className="moment"
                          data-as={thing.as}
                          data-tight={
                            (thing.as === "bar" && textWidth(text ?? "") > thing.width - 22) || undefined
                          }
                          aria-label={[thing.moment.name, row.label, thing.moment.when].join(", ")}
                          style={placeOf(thing)}
                        >
                          {text !== undefined && <span>{text}</span>}
                        </NoteLink>
                      );
                    })}
                  </div>
                </li>
              ))}
          </ul>
          {/* The list below names these, and is what a screen reader and the keyboard go through. */}
          <div
            className="year-dots"
            style={{ height: levels === 0 ? 0 : 46 + (levels - 1) * LEVEL }}
            aria-hidden
          >
            <p>
              {counts.map(([label, , count]) => (
                <span key={label}>
                  {label} <small>{count}</small>
                </span>
              ))}
            </p>
            {width > 0 &&
              dots.map((thing) =>
                thing.as === "pile" ? undefined : (
                  <NoteLink
                    key={thing.moment.noteId}
                    {...linkTo(thing.moment)}
                    className="moment"
                    data-as={thing.as}
                    tabIndex={-1}
                    style={{ left: thing.left, bottom: (thing.as === "flag" ? 0 : 5) + thing.lane * LEVEL }}
                  />
                ),
              )}
          </div>
          {width > 0 && <span className="year-now" style={{ left: Math.min(now, many * width - 2) }} />}
        </div>
      </div>
      {listed.length > 0 && (
        <ul className="year-list">
          {list.map(({ moment, each }) => (
            <li key={moment.noteId}>
              <NoteLink {...linkTo(moment)}>
                <time>{dayIn(moment)}</time>
                <span>{moment.name}</span>
                {most && each !== most[1] && <small>{each}</small>}
              </NoteLink>
            </li>
          ))}
        </ul>
      )}
      {list.length < listed.length && (
        <button type="button" className="ghost" onClick={() => setWhole(year)}>
          Show {listed.length - list.length} more
        </button>
      )}
      {listed.length === 0 && !places.some(({ here }) => here) && (
        <p className="year-empty">Nothing dated {year}.</p>
      )}
    </section>
  );
}
