import { useFind } from "@kipi/render/find";
import type { Find } from "@kipi/render/find";
import { CaretDown, CaretUp, MagnifyingGlass, Minus, Plus } from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { printedAs } from "../printed.ts";
import type { FileItem } from "../record.ts";
import { fileLabel } from "./Files.tsx";
import { useGlide } from "../tabrow.ts";

/** What a search across files hands the file it opens. Kept with the page's history, never in its address. */
export interface Asked {
  readonly text: string;
  readonly page?: number | undefined;
}

/** Files drawn as pages, which can be made larger. */
export const DRAWN = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]);
/** What the reader's bar asks of the file under it. */
export interface Look {
  readonly find: Find | undefined;
  /** A value to light where the file prints it. */
  readonly mark: ReadonlyArray<string> | undefined;
  readonly zoom: number;
}

/** A file that is only words, all of them on the screen. */
export function Words({ look, children }: { readonly look: Look; readonly children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  useFind({ root, find: look.find, mark: look.mark });
  return <div ref={root}>{children}</div>;
}

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3] as const;

/** A file's pages in a column of their own, so a value and the page that prints it stay on the screen together. */
export function Reader({
  file,
  mark,
  asked,
  text,
  children,
}: {
  readonly file: FileItem;
  readonly mark: string | undefined;
  /** What someone searched all their files for before they opened this one, and the page it was on. */
  readonly asked: Asked | undefined;
  /** The file as text, where that's another way to see it. */
  readonly text: ((look: Look) => ReactNode) | undefined;
  readonly children: (look: Look) => ReactNode;
}) {
  const [query, setQuery] = useState(asked?.text ?? "");
  // A PDF's pages are the ones that were searched. Word draws its own, which may break elsewhere.
  const [from, setFrom] = useState(file.mime === "application/pdf" ? asked?.page : undefined);
  const [reading, setReading] = useState(false);
  const [at, setAt] = useState(0);
  const [places, setPlaces] = useState<number>();
  const [zoom, setZoom] = useState<(typeof ZOOMS)[number]>(1);
  const box = useRef<HTMLDivElement>(null);
  const pages = useRef<HTMLDivElement>(null);
  const switcher = useRef<HTMLDivElement>(null);
  useGlide(switcher, `as ${file.sha256}`, String(reading));
  const input = useRef<HTMLInputElement>(null);
  const drawn = useRef(zoom);
  useLayoutEffect(() => {
    const node = pages.current;
    if (!node || drawn.current === zoom) return;
    const [grown, high, wide] = [zoom / drawn.current, node.clientHeight / 2, node.clientWidth / 2];
    drawn.current = zoom;
    // What was in the middle stays in the middle.
    node.scrollTo({
      top: (node.scrollTop + high) * grown - high,
      left: (node.scrollLeft + wide) * grown - wide,
    });
  }, [zoom]);
  useEffect(() => {
    const node = box.current;
    // The browser's own find sees only the pages drawn.
    const find = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "f") return;
      event.preventDefault();
      input.current?.select();
    };
    node?.addEventListener("keydown", find);
    return () => node?.removeEventListener("keydown", find);
  }, []);
  const step = (by: 1 | -1) => places && setAt((at + by + places) % places);
  const search = (said: string) => {
    setQuery(said);
    setFrom(undefined);
    setAt(0);
    setPlaces(undefined);
  };
  const resize = (by: 1 | -1) => ZOOMS[ZOOMS.indexOf(zoom) + by];
  const [smaller, larger] = [resize(-1), resize(1)];
  const look: Look = {
    zoom,
    mark: query.trim() === "" && mark !== undefined ? printedAs(mark) : undefined,
    find: {
      query,
      at,
      page: from,
      onFound: (count, first) => {
        setPlaces(count);
        if (from === undefined) return;
        setFrom(undefined);
        setAt(first);
      },
    },
  };
  const show = (as: boolean) => {
    setReading(as);
    setAt(0);
    setPlaces(undefined);
  };
  return (
    <div className="file-view" data-reader ref={box}>
      <div className="reader-bar">
        {text && (
          <div ref={switcher} className="reader-as" role="group" aria-label="See it as">
            <button type="button" aria-pressed={!reading} onClick={() => show(false)}>
              Page
            </button>
            <button type="button" aria-pressed={reading} onClick={() => show(true)}>
              Text
            </button>
          </div>
        )}
        <label className="reader-find">
          <MagnifyingGlass size={18} aria-hidden />
          <input
            ref={input}
            type="search"
            aria-label="Find in this file"
            placeholder="Find in this file"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => search(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") step(event.shiftKey ? -1 : 1);
              if (event.key === "Escape" && query !== "") {
                event.stopPropagation();
                search("");
              }
            }}
          />
          {query.trim() !== "" && places !== undefined && (
            <span role="status">{places === 0 ? "Not in it" : `${at + 1} of ${places}`}</span>
          )}
        </label>
        {places !== undefined && places > 1 && (
          <span className="reader-steps">
            <button type="button" aria-label="Previous place" onClick={() => step(-1)}>
              <CaretUp size={18} aria-hidden />
            </button>
            <button type="button" aria-label="Next place" onClick={() => step(1)}>
              <CaretDown size={18} aria-hidden />
            </button>
          </span>
        )}
        {DRAWN.has(file.mime) && !reading && (
          <span className="reader-zoom">
            <button
              type="button"
              aria-label="Smaller"
              disabled={smaller === undefined}
              onClick={() => smaller !== undefined && setZoom(smaller)}
            >
              <Minus size={18} aria-hidden />
            </button>
            <button type="button" aria-label="Fit the width" onClick={() => setZoom(1)}>
              {`${zoom * 100}%`}
            </button>
            <button
              type="button"
              aria-label="Larger"
              disabled={larger === undefined}
              onClick={() => larger !== undefined && setZoom(larger)}
            >
              <Plus size={18} aria-hidden />
            </button>
          </span>
        )}
      </div>
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- what scrolls has to be reachable by keyboard. */}
      <div className="reader-pages" ref={pages} role="region" aria-label={fileLabel(file)} tabIndex={0}>
        <div key={reading ? "text" : "page"} className="reader-shown">
          {reading && text ? text(look) : children(look)}
        </div>
      </div>
    </div>
  );
}
