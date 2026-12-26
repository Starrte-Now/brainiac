import { useCallback, useEffect, useState } from "react";
import type { CSSProperties } from "react";

import { layOut } from "../years.ts";
import type { Drawn, Laid, Moment, Years } from "../years.ts";
import { NoteLink } from "./Beside.tsx";
import { Hint } from "./Hint.tsx";

const BAR = 34;
const LANE = 38;
/** How far apart things that happened close together stack. */
const LEVEL = 15;
const SMALL = 20;
const SHOWN = 8;

const FONT = '500 14px "Funnel Sans Variable", system-ui, sans-serif';
let ruler: CanvasRenderingContext2D | null | undefined;
function textWidth(text: string) {
  ruler ??= document.createElement("canvas").getContext("2d");
  if (!ruler) return text.length * 8;
  ruler.font = FONT;
  return ruler.measureText(text).width;
}

/** Whether this visit has seen the years drawn. */
let seen = false;
const noteSeen = () => void (seen = true);

/** The first time on a visit the years draw themselves, from the first to today (motion.css). */
export function useDrawing() {
  const [drawing] = useState(() => !seen);
  useEffect(noteSeen, []);
  return drawing;
}

const heightOf = ({ row, lanes }: Laid) =>
  row.of === "place" ? lanes * LANE - (LANE - BAR) : Math.max(BAR, 13 + lanes * LEVEL);

/** When a thing on a row ended. A pile isn't one thing, and says its own. */
const endOf = (drawn: Drawn) => (drawn.as === "pile" ? 0 : drawn.moment.to);

const until = ({ row }: Laid) => Math.max(...row.moments.map(({ to }) => to));

/** The rows that fit. Places left longest ago go first, and what happened is always kept. */
function shortened(rows: ReadonlyArray<Laid>): ReadonlyArray<Laid> {
  if (rows.length <= SHOWN + 1) return rows;
  const oldest = new Set(
    rows
      .filter(({ row }) => row.of === "place")
      .toSorted((a, b) => until(a) - until(b))
      .slice(0, rows.length - SHOWN),
  );
  return rows.filter((row) => !oldest.has(row));
}

function placeOf(drawn: Drawn, kind: Laid["row"]["of"], height: number): CSSProperties {
  const { left, lane } = drawn;
  if (drawn.as === "bar" || drawn.as === "year") return { left, width: drawn.width, top: lane * LANE };
  if (drawn.as === "pile")
    return drawn.size === "dots"
      ? { left, top: 0, height }
      : { left, top: (height - SMALL) / 2, height: SMALL };
  if (drawn.as === "flag") return { left, top: 5 };
  return { left, top: kind === "place" ? lane * LANE + 10 : height - 23 - lane * LEVEL };
}

const said = (name: string, when: string) => (
  <>
    {name}
    <small>{when}</small>
  </>
);

/** The record laid out in years: what lasted as bars, what happened as dots, and what's still to come. */
export function Timeline({
  years,
  open,
  onPoint,
}: {
  readonly years: Years;
  /** The note open beside the record. */
  readonly open: string | undefined;
  readonly onPoint: (noteId: string) => void;
}) {
  const [width, setWidth] = useState(0);
  const [all, setAll] = useState(false);
  const [picked, setPicked] = useState<number>();
  const drawing = useDrawing();
  const measure = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    // Now, and not only when the observer says so: that is a frame later, and the list below would jump down.
    setWidth(element.getBoundingClientRect().width);
    const sized = new ResizeObserver(([entry]) => entry && setWidth(entry.contentRect.width));
    sized.observe(element);
    return () => sized.disconnect();
  }, []);
  const year = picked !== undefined && picked >= years.from && picked < years.to ? picked : years.latest;
  const laid = layOut(years, year, width, textWidth);
  const fewer = shortened(laid.rows);
  const rows = width === 0 ? [] : all ? laid.rows : fewer;
  const opened = laid.years.find((one) => one.year === year);
  // Beside the year's own name, if there's room for both.
  const sayToday = opened !== undefined && laid.now - opened.left > 110 && Math.floor(years.now) === year;

  const link = (moment: Moment, label: string) => ({
    noteId: moment.noteId,
    beside: true,
    open,
    className: "moment",
    "data-going": moment.going || undefined,
    "data-loose": moment.loose || undefined,
    "data-untitled": moment.untitled || undefined,
    "aria-label": [moment.name, label, moment.when].join(", "),
    onPointerEnter: () => onPoint(moment.noteId),
    onFocus: () => onPoint(moment.noteId),
  });

  return (
    <section
      className="timeline"
      aria-label="Your years"
      data-slides={picked !== undefined || undefined}
      data-drawing={(drawing && picked === undefined) || undefined}
      data-all={all || undefined}
    >
      <div className="charted">
        <div className="years" ref={measure}>
          {width > 0 &&
            laid.years.map((one) => (
              <button
                key={one.year}
                type="button"
                className="year"
                aria-pressed={one.year === year}
                aria-label={`${one.year}`}
                style={{ left: one.left, width: one.width }}
                onClick={() => setPicked(one.year)}
              >
                {one.named && one.year}
              </button>
            ))}
        </div>
        <ul>
          {rows.map((one) => {
            const { row, drawn } = one;
            const height = heightOf(one);
            const last = drawn.toSorted((a, b) => endOf(a) - endOf(b)).at(-1);
            // A name is said once: beside the row only when it isn't on what's drawn there.
            const unsaid = last?.as === "bar" && last.text === undefined;
            const sum = unsaid ? last.moment.name : last?.as === "year" && drawn.length === 1 ? "" : row.sum;
            return (
              <li key={`${row.of} ${row.label}`}>
                <div className="whose">
                  <span>
                    {row.label}
                    {row.moments.some(({ untitled }) => untitled) && <i className="dot" aria-hidden />}
                  </span>
                  {sum && sum !== row.label && <small>{sum}</small>}
                </div>
                <div className="lanes" style={{ height }}>
                  {drawn.map((thing) => {
                    const style = {
                      ...placeOf(thing, row.of, height),
                      "--x": (thing.left / width).toFixed(3),
                    };
                    if (thing.as === "pile")
                      return (
                        <Hint
                          key={thing.year}
                          hint={said(
                            `${row.label} in ${thing.year}`,
                            thing.moments.map(({ name }) => name).join(", "),
                          )}
                          render={
                            <button
                              type="button"
                              className="pile-of"
                              data-size={thing.size}
                              style={style}
                              aria-label={`${row.label} in ${thing.year}: ${thing.moments.length}`}
                              onClick={() => setPicked(thing.year)}
                            />
                          }
                        >
                          {thing.size !== "count" &&
                            thing.moments
                              .slice(0, thing.size === "dots" ? 3 : 1)
                              .map(({ noteId }) => <i key={noteId} />)}
                          {thing.size !== "dot" && thing.moments.length}
                        </Hint>
                      );
                    const { moment } = thing;
                    const text = "text" in thing ? thing.text : undefined;
                    return (
                      <Hint
                        // A band and a dot are two things: one stretched into the other is an oval on the way.
                        key={`${moment.noteId} ${thing.as}`}
                        hint={said(moment.name, moment.when)}
                        render={
                          <NoteLink
                            {...link(moment, row.label)}
                            data-as={thing.as}
                            data-tight={
                              ("width" in thing && textWidth(text ?? "") > thing.width - 22) || undefined
                            }
                            style={style}
                          />
                        }
                      >
                        {text !== undefined && <span>{text}</span>}
                      </Hint>
                    );
                  })}
                </div>
              </li>
            );
          })}
        </ul>
        <div className="timeline-now" aria-hidden>
          {width > 0 && (
            <span style={{ left: Math.min(laid.now, width - 2) }}>{sayToday && <b>Today</b>}</span>
          )}
        </div>
      </div>
      {fewer.length < laid.rows.length && (
        <button type="button" className="ghost" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : "Show all of it"}
        </button>
      )}
    </section>
  );
}
