import type { Item, QuestionNote } from "@kipi/core";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent } from "react";

import { aiName, briefOf } from "../brief.ts";
import type { Used } from "../brief.ts";
import { dotsFor, HALF, MARK_COUNT, pathOf } from "../dots.ts";
import type { Dots } from "../dots.ts";
import { groupLabel } from "../names.ts";
import type { Ai } from "../offer.ts";
import { shelvesOf } from "../shelves.ts";
import { plural } from "./Rows.tsx";

const HELD = "kipi:held-dots";
/** Whether someone has gone somewhere by holding the disc, and so needn't be told they can. */
const hasHeld = () => {
  try {
    return localStorage.getItem(HELD) !== null;
  } catch {
    return false;
  }
};
const keepHeld = () => {
  try {
    localStorage.setItem(HELD, "1");
  } catch {
    // Told again next time.
  }
};

/** A tick under the finger, on the phones that have one. */
const tick = () => {
  if ("vibrate" in navigator) navigator.vibrate(8);
};

const ofThese = (lit: number, count: number) =>
  lit < count
    ? `${lit} of these ${count}`
    : count === 1
      ? "this one"
      : count === 2
        ? "both of these"
        : `all ${count} of these`;

/** What an AI did with these notes, or what it could. Nothing is claimed until it's known. */
function Said({
  count,
  lit,
  used,
  connected,
  picked,
}: {
  readonly count: number;
  readonly lit: number;
  readonly used: Used | undefined;
  readonly connected: boolean | undefined;
  /** They are the notes of the kind under the finger, which its own row names. */
  readonly picked: boolean;
}) {
  const notes = plural(count, "note", "notes");
  if (used && lit > 0)
    return (
      <>
        {aiName(used.by)} used <b>{picked ? ofThese(lit, count) : `${lit} of your ${notes}`}</b> this week
      </>
    );
  if (picked) return <>{notes}</>;
  if (connected === false) return <>{notes}. The ones your AI uses will light up.</>;
  return <>{notes} in your record</>;
}

const HOLD_MS = 170;
const STRAY = 10;

/**
 * One dot for each note, those of a kind together. Held, it opens the kinds under the finger that holds it, and
 * letting go on one goes there. A tap or a key opens them to be pressed.
 */
function DotMap({
  dots,
  ids,
  lit,
  large,
  picked,
  open,
  onOpen,
  onClose,
  onSlide,
  onLetGo,
}: {
  readonly dots: Dots;
  readonly ids: ReadonlyArray<string>;
  readonly lit: ReadonlySet<string>;
  readonly large: number | undefined;
  readonly picked: ReadonlySet<string> | undefined;
  readonly open: boolean;
  readonly onOpen: (held: boolean) => void;
  readonly onClose: () => void;
  readonly onSlide: (y: number) => void;
  readonly onLetGo: (y: number) => void;
}) {
  const paths = useMemo(
    () =>
      [true, false].flatMap((bright) =>
        [false, true].map((used) => ({
          bright,
          used,
          d: pathOf(
            dots,
            ids.flatMap((id, i) => ((picked?.has(id) ?? true) === bright && lit.has(id) === used ? [i] : [])),
            large,
          ),
        })),
      ),
    [dots, ids, lit, large, picked],
  );
  const press = useRef<{ x: number; y: number; held: boolean; timer: ReturnType<typeof setTimeout> }>(
    undefined,
  );
  // Letting go is followed by a click, which isn't a tap.
  const letGo = useRef(false);
  useEffect(() => () => clearTimeout(press.current?.timer), []);
  const hold = () => {
    if (!press.current || press.current.held) return;
    clearTimeout(press.current.timer);
    press.current.held = true;
    onOpen(true);
  };
  const end = () => {
    const held = press.current?.held ?? false;
    clearTimeout(press.current?.timer);
    press.current = undefined;
    return held;
  };
  return (
    <button
      type="button"
      className="brief-map"
      data-usage="home-map"
      aria-label="Your notes, one dot each. Go to a kind"
      aria-expanded={open}
      onClick={() => {
        if (letGo.current) letGo.current = false;
        else if (open) onClose();
        else onOpen(false);
      }}
      onContextMenu={(event) => event.preventDefault()}
      onPointerDown={(event: PointerEvent<HTMLButtonElement>) => {
        letGo.current = false;
        if (!event.isPrimary || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        press.current = { x: event.clientX, y: event.clientY, held: false, timer: setTimeout(hold, HOLD_MS) };
      }}
      onPointerMove={(event) => {
        const from = press.current;
        if (!from || !event.isPrimary) return;
        if (!from.held && Math.hypot(event.clientX - from.x, event.clientY - from.y) < STRAY) return;
        hold();
        onSlide(event.clientY);
      }}
      onPointerUp={(event) => {
        if (!event.isPrimary || !end()) return;
        letGo.current = true;
        onLetGo(event.clientY);
      }}
      onPointerCancel={(event) => {
        if (event.isPrimary && end()) onClose();
      }}
    >
      <svg viewBox={`${-HALF} ${-HALF} ${2 * HALF} ${2 * HALF}`} aria-hidden>
        {paths.map(({ bright, used, d }) => (
          <path
            key={`${bright} ${used}`}
            d={d}
            data-used={used || undefined}
            data-dim={!bright || undefined}
          />
        ))}
      </svg>
    </button>
  );
}

/** What is going on in the record: a dot for each note, which is also the way to any kind, and a few sentences. */
export function Brief({
  items,
  notes,
  now,
  ai,
}: {
  readonly items: ReadonlyArray<Item>;
  readonly notes: ReadonlyArray<QuestionNote>;
  readonly now: number;
  readonly ai: Ai;
}) {
  const used = ai?.used;
  const navigate = useNavigate();
  /** Where the kinds start, just under what is said, and whether a finger is still down on them. */
  const [open, setOpen] = useState<{ readonly top: number; readonly held: boolean }>();
  const [picked, setPicked] = useState<string>();
  const [told, setTold] = useState(hasHeld);
  const said = useRef<HTMLParagraphElement>(null);
  const list = useRef<HTMLDivElement>(null);

  const kinds = useMemo(() => shelvesOf(items).flatMap((shelf) => shelf.kinds), [items]);
  const { ids, large, dots } = useMemo(() => {
    const all = kinds.flatMap(([, mine]) => mine.map(({ noteId }) => noteId));
    const places = dotsFor(all.length);
    // Seven are the mark, whose last dot is its large one.
    return { ids: all, large: all.length === MARK_COUNT ? MARK_COUNT - 1 : undefined, dots: places };
  }, [kinds]);
  const lit = useMemo(() => {
    const mine = new Set(ids);
    return new Set(used?.notes.flatMap(({ id }) => (mine.has(id) ? [id] : [])));
  }, [ids, used]);
  const sentences = useMemo(() => briefOf(items, notes, used, now), [items, notes, used, now]);
  const mine = useMemo(() => {
    const kind = kinds.find(([type]) => type === picked);
    return kind && new Set(kind[1].map(({ noteId }) => noteId));
  }, [kinds, picked]);

  const close = () => {
    setOpen(undefined);
    setPicked(undefined);
  };
  /** Only how far down the finger is counts, so it can slide beside the words and not over them. */
  const kindAt = (y: number) => {
    const at = [...(list.current?.children ?? [])].findIndex((row) => {
      const { top, bottom } = row.getBoundingClientRect();
      return y >= top && y < bottom;
    });
    return kinds[at]?.[0];
  };

  useEffect(() => {
    if (!open) return;
    const away = ({ target }: MouseEvent) => {
      if (target instanceof Element && target.closest(".brief-map, .brief-kinds a")) return;
      setOpen(undefined);
      setPicked(undefined);
    };
    const escape = ({ key }: KeyboardEvent) => {
      if (key !== "Escape") return;
      setOpen(undefined);
      setPicked(undefined);
    };
    document.addEventListener("click", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("click", away);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  return (
    <div className="brief">
      <DotMap
        dots={dots}
        ids={ids}
        lit={lit}
        large={large}
        picked={mine}
        open={open !== undefined}
        onOpen={(held) => {
          setOpen({ top: said.current?.getBoundingClientRect().bottom ?? 0, held });
          if (held) tick();
        }}
        onClose={close}
        onSlide={(y) => {
          const next = kindAt(y);
          if (next === picked) return;
          setPicked(next);
          if (next !== undefined) tick();
        }}
        onLetGo={(y) => {
          const type = kindAt(y);
          close();
          if (type === undefined) return;
          keepHeld();
          setTold(true);
          void navigate({ to: "/", hash: type });
        }}
      />
      {open && (
        <nav className="brief-kinds" aria-label="Kinds" style={{ top: open.top, "--kinds": kinds.length }}>
          <div ref={list}>
            {kinds.map(([type, { length }]) => (
              <Link
                key={type}
                to="/"
                hash={type}
                data-picked={type === picked || undefined}
                onFocus={() => setPicked(type)}
              >
                {groupLabel(type)} <span>{length}</span>
              </Link>
            ))}
          </div>
        </nav>
      )}
      <p ref={said} className="brief-said">
        <span>
          <span>
            {open?.held && !mine ? (
              "Slide down to a kind"
            ) : (
              <Said
                count={mine?.size ?? ids.length}
                lit={mine ? [...mine].filter((id) => lit.has(id)).length : lit.size}
                used={used}
                connected={ai?.connected}
                picked={mine !== undefined}
              />
            )}
          </span>
          {!told && (
            <small>
              {open?.held
                ? mine
                  ? "Let go to open"
                  : "Let go here to stay"
                : "Hold the circle to go to a kind"}
            </small>
          )}
        </span>
      </p>
      <div className="brief-lines">
        {sentences.map((parts) => (
          <p key={parts.map((part) => (typeof part === "string" ? part : part.text)).join("")}>
            {parts.map((part) => {
              if (typeof part === "string") return part;
              const [noteId = ""] = part.ids;
              return part.all === undefined ? (
                <Link
                  key={noteId}
                  to="/n/$noteId"
                  params={{ noteId }}
                  data-used={lit.has(noteId) || undefined}
                >
                  {part.text}
                </Link>
              ) : (
                <Link key={part.all} to="/" hash={part.all}>
                  {part.text}
                </Link>
              );
            })}
          </p>
        ))}
      </div>
    </div>
  );
}
