import { CaretDown, CaretLeft, CaretRight } from "@phosphor-icons/react";
import { Fragment, useCallback, useLayoutEffect, useRef, useState } from "react";

import { calm } from "../motion.ts";
import { dayIn, paged } from "../years.ts";
import type { Moment, Years } from "../years.ts";
import { NoteLink } from "./Beside.tsx";
import { useDrawing } from "./Timeline.tsx";

/** A track, and the air before the next. */
const LANE = 13;
const TRACK = 8;
const LEVEL = 15;

/** A note opens as its own page here, so the year it was opened from is kept for the way back, as it was left. */
let leftAt: number | undefined;
let leftNamed = false;

const linkTo = (moment: Moment) => ({
  noteId: moment.noteId,
  beside: false,
  open: undefined,
  "data-going": moment.going || undefined,
  "data-loose": moment.loose || undefined,
  "data-untitled": moment.untitled || undefined,
});

/** The years on a phone: one at a time in a panel of its own, a swipe or a press from the next. */
export function YearPages({ years }: { readonly years: Years }) {
  const [width, setWidth] = useState(0);
  const [year, setYear] = useState(() =>
    leftAt !== undefined && leftAt >= years.from && leftAt < years.to ? leftAt : years.latest,
  );
  const [named, setNamed] = useState(leftNamed);
  const drawing = useDrawing();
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
  }, [width, years.from]);

  const turned = ({ scrollLeft, clientWidth }: HTMLElement) => {
    if (clientWidth === 0) return;
    const at = years.from + Math.round(scrollLeft / clientWidth);
    const now = Math.min(Math.max(at, years.from), years.to - 1);
    if (now === shown.current) return;
    shown.current = now;
    leftAt = now;
    setYear(now);
  };
  const turnTo = (one: number) =>
    pages.current?.scrollTo({ left: (one - years.from) * width, behavior: calm() ? "instant" : "smooth" });
  const { places, dots, levels, counts, listed } = paged(years, year, width);
  const many = years.to - years.from;
  const [most] = counts;
  /** How far into its own year something begins, which is when it's drawn (motion.css). */
  const into = (left: number) => ((left % width) / width).toFixed(3);

  return (
    <section className="year-pages" aria-label="Your years" data-drawing={drawing || undefined}>
      <header>
        <h2 aria-live="polite">{year}</h2>
        <button
          type="button"
          className="ghost"
          aria-label="The year before"
          disabled={year === years.from}
          onClick={() => turnTo(year - 1)}
        >
          <CaretLeft size={20} weight="bold" aria-hidden />
        </button>
        <button
          type="button"
          className="ghost"
          aria-label="The year after"
          disabled={year === years.to - 1}
          onClick={() => turnTo(year + 1)}
        >
          <CaretRight size={20} weight="bold" aria-hidden />
        </button>
      </header>
      <div className="year-turn" ref={measure} onScroll={({ currentTarget }) => turned(currentTarget)}>
        <div className="year-reel" style={{ width: `${many * 100}%` }}>
          <ul>
            {width > 0 &&
              places.map(({ row, drawn, lanes, here }) => (
                <li key={row.label} data-away={here.length === 0 || undefined}>
                  <p className="whose" data-one={here.length === 1 || undefined}>
                    <b>{row.label}</b>
                    {here.map((moment, index) => (
                      <Fragment key={moment.noteId}>
                        {index > 0 && " · "}
                        <NoteLink
                          {...linkTo(moment)}
                          aria-label={[moment.name, row.label, moment.when].join(", ")}
                        >
                          {moment.untitled && <i className="dot" aria-hidden />}
                          {/* A place that is its own name, such as a course, isn't said twice. */}
                          {moment.name === row.label ? moment.when : moment.name}
                        </NoteLink>
                      </Fragment>
                    ))}
                  </p>
                  <div className="lanes" style={{ height: lanes * LANE - (LANE - TRACK) }} aria-hidden>
                    {drawn.map((thing) =>
                      thing.as === "pile" ? undefined : (
                        <i
                          key={thing.moment.noteId}
                          data-as={thing.as}
                          data-going={thing.moment.going || undefined}
                          style={{
                            left: thing.left,
                            "--x": into(thing.left),
                            top: thing.lane * LANE,
                            width: "width" in thing ? thing.width : undefined,
                          }}
                        />
                      ),
                    )}
                  </div>
                </li>
              ))}
          </ul>
          {/* The list below names these, and is what a screen reader and the keyboard go through. */}
          <div
            className="year-dots"
            style={{ height: levels === 0 ? 0 : 50 + (levels - 1) * LEVEL }}
            aria-hidden
          >
            <p className="whose">
              <b>{counts.map(([label, , count]) => `${label} ${count}`).join(", ")}</b>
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
                    style={{
                      left: thing.left,
                      "--x": into(thing.left),
                      bottom: (thing.as === "flag" ? 0 : 5) + thing.lane * LEVEL,
                    }}
                  />
                ),
              )}
          </div>
          <div className="year-months" aria-hidden>
            {Array.from({ length: many }, (_, i) => (
              <span key={i}>
                {"JFMAMJJASOND".split("").map((month, at) => (
                  <small key={at}>{month}</small>
                ))}
              </span>
            ))}
          </div>
        </div>
      </div>
      {listed.length === 0 && !places.some(({ here }) => here.length > 0) && (
        <p className="year-empty">Nothing dated {year}.</p>
      )}
      {named && listed.length > 0 && (
        <ul className="year-list">
          {listed.map(({ moment, each }) => (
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
      {listed.length > 0 && (
        <button
          type="button"
          className="panel-foot"
          aria-expanded={named}
          onClick={() => {
            leftNamed = !named;
            setNamed(leftNamed);
          }}
        >
          {named ? "Hide" : listed.length === 1 ? "Name it" : `Name all ${listed.length}`}
          <CaretDown size={16} weight="bold" aria-hidden />
        </button>
      )}
    </section>
  );
}
