import { useCallback, useState, useEffect } from "react";

import { lanesOf, yearOf } from "../years.ts";
import type { Years } from "../years.ts";
import { NoteLink } from "./Beside.tsx";

const LANE = 38;
const SHOWN = 5;

const FONT = '500 15px "Funnel Sans Variable", system-ui, sans-serif';
/** Whether this visit has seen the years drawn. */
let drawn = false;
const noteDrawn = () => void (drawn = true);

let ruler: CanvasRenderingContext2D | null | undefined;
function textWidth(text: string) {
  ruler ??= document.createElement("canvas").getContext("2d");
  if (!ruler) return text.length * 8;
  ruler.font = FONT;
  return ruler.measureText(text).width;
}

/** The record laid out in years: what lasted as bars, what happened as points, and what's still to come. */
export function Timeline({
  years,
  now,
  beside,
  open,
  onPoint,
}: {
  readonly years: Years;
  readonly now: number;
  /** Whether a note opens beside the record, and the one that is open there. */
  readonly beside: boolean;
  readonly open: string | undefined;
  readonly onPoint: (noteId: string) => void;
}) {
  const [width, setWidth] = useState(0);
  const [all, setAll] = useState(false);
  const [drawing] = useState(() => !drawn);
  useEffect(noteDrawn, []);
  const measure = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    const sized = new ResizeObserver(([entry]) => entry && setWidth(entry.contentRect.width));
    sized.observe(element);
    return () => sized.disconnect();
  }, []);
  const { from, to } = years;
  const placed = width > 0 ? lanesOf(years, width, textWidth) : [];
  const lanes = Math.max(0, ...placed.map(({ lane }) => lane + 1));
  const shown = all ? lanes : Math.min(lanes, SHOWN);
  const today = ((yearOf(new Date(now).toISOString()) ?? to) - from) / (to - from);
  // As many years as fit are named, always whole steps from the first.
  const step = Math.max(1, Math.ceil(((to - from) * 54) / Math.max(width, 1)));
  const named = Array.from(
    { length: Math.floor((to - from - 0.5) / step) + 1 },
    (_, i) => from + i * step,
  ).filter(
    // A year too near the end to be read in full isn't named.
    (year) => ((to - year) / (to - from)) * width > 40,
  );
  return (
    <section className="timeline" aria-label="Your years">
      <div
        className="timeline-field"
        ref={measure}
        style={{ height: shown * LANE + 34 }}
        data-drawing={drawing || undefined}
      >
        {named.map((year) => (
          <span key={year} className="year" style={{ left: `${((year - from) / (to - from)) * 100}%` }}>
            {year}
          </span>
        ))}
        <span className="now" style={{ left: `${today * 100}%` }} aria-hidden />
        <ul>
          {placed
            .filter(({ lane }) => lane < shown)
            .map(({ moment, name, lane, left, width: size, label, room }) => (
              <li
                key={moment.noteId}
                style={{ left, top: lane * LANE, width: size, "--x": (left / width).toFixed(3) }}
              >
                <NoteLink
                  noteId={moment.noteId}
                  beside={beside}
                  open={open}
                  className="moment"
                  data-kind={moment.kind}
                  data-type={moment.kind === "span" ? moment.type : undefined}
                  data-label={label}
                  onPointerEnter={() => onPoint(moment.noteId)}
                  onFocus={() => onPoint(moment.noteId)}
                >
                  <i aria-hidden />
                  <span style={{ maxWidth: Math.ceil(room) }}>{name}</span>
                </NoteLink>
              </li>
            ))}
        </ul>
      </div>
      {lanes > SHOWN && (
        <button type="button" className="ghost" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : "Show all of it"}
        </button>
      )}
    </section>
  );
}
