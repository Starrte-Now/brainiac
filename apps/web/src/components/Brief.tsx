import type { Item, QuestionNote } from "@kipi/core";
import { Link } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, MouseEvent, PointerEvent } from "react";

import { aiName, briefOf } from "../brief.ts";
import type { Phrase, Used } from "../brief.ts";
import { dotNear, dotsFor, HALF, pathOf } from "../dots.ts";
import type { Dots } from "../dots.ts";
import { glance } from "../glance.ts";
import { calm } from "../motion.ts";
import { groupLabel, kindLabel, kindName, plainLine } from "../names.ts";
import type { Ai } from "../offer.ts";
import { plural } from "./Rows.tsx";

/** What was pressed: one note, or every one of a kind. */
type Chosen = Pick<Phrase, "ids" | "all">;

const same = (a: Chosen | undefined, b: Chosen) => a?.all === b.all && a?.ids[0] === b.ids[0];

/** What an AI did with the record, or what it could. Nothing is claimed until it's known. */
function Said({
  count,
  lit,
  used,
  connected,
}: {
  readonly count: number;
  readonly lit: number;
  readonly used: Used | undefined;
  readonly connected: boolean | undefined;
}) {
  const notes = plural(count, "note", "notes");
  if (used && lit > 0)
    return (
      <>
        {aiName(used.by)} used{" "}
        <b>
          {lit} of your {notes}
        </b>{" "}
        this week
      </>
    );
  if (connected === false) return <>{notes}. The ones your AI uses will light up.</>;
  return <>{notes} in your record</>;
}

/** One dot for each note. Small, it is a picture of the record. Opened, it is read by sliding a finger across it. */
function DotMap({
  dots,
  ids,
  lit,
  newest,
  chosen,
  open,
  onOpen,
  onChoose,
}: {
  readonly dots: Dots;
  readonly ids: ReadonlyArray<string>;
  readonly lit: ReadonlySet<string>;
  readonly newest: number;
  readonly chosen: Chosen | undefined;
  readonly open: boolean;
  readonly onOpen: (open: boolean) => void;
  readonly onChoose: (chosen: Chosen) => void;
}) {
  const [rest, used] = useMemo(() => {
    const at = ids.map((_, i) => i);
    const isLit = (i: number) => lit.has(ids[i] ?? "");
    return [
      pathOf(
        dots,
        at.filter((i) => !isLit(i)),
        newest,
      ),
      pathOf(dots, at.filter(isLit), newest),
    ];
  }, [dots, ids, lit, newest]);
  const picked = useMemo(() => {
    if (!chosen) return undefined;
    const wanted = new Set(chosen.ids);
    const at = ids.flatMap((id, i) => (wanted.has(id) ? [i] : []));
    return {
      rest: pathOf(
        dots,
        at.filter((i) => !lit.has(ids[i] ?? "")),
        newest,
      ),
      used: pathOf(
        dots,
        at.filter((i) => lit.has(ids[i] ?? "")),
        newest,
      ),
    };
  }, [chosen, dots, ids, lit, newest]);
  const read = (event: PointerEvent<HTMLButtonElement>) => {
    if (!open) return;
    const box = event.currentTarget.getBoundingClientRect();
    const across = (at: number, from: number) => ((at - from) / box.width) * 2 * HALF - HALF;
    const near = dotNear(dots, across(event.clientX, box.left), across(event.clientY, box.top));
    const id = near === undefined ? undefined : ids[near];
    if (id !== undefined) onChoose({ ids: [id] });
  };
  const step = (event: KeyboardEvent) => {
    const by = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!open || by === 0) return;
    event.preventDefault();
    const at = chosen?.ids.length === 1 ? ids.indexOf(chosen.ids[0] ?? "") : -1;
    const id = ids[(at + by + ids.length) % ids.length];
    if (id !== undefined) onChoose({ ids: [id] });
  };
  return (
    <button
      type="button"
      className="brief-map"
      data-usage="home-map"
      aria-label="Your notes, one dot each"
      aria-expanded={open}
      onClick={(event) => {
        // A key has no place on the disc to read, so it closes what it opened.
        if (!open || event.detail === 0) onOpen(!open);
      }}
      onPointerDown={read}
      onPointerMove={read}
      onKeyDown={step}
    >
      <svg viewBox={`${-HALF} ${-HALF} ${2 * HALF} ${2 * HALF}`} aria-hidden data-chosen={picked && ""}>
        <path d={rest} />
        <path d={used} data-used />
        {picked && (
          <>
            <path d={picked.rest} data-chosen />
            <path d={picked.used} data-used data-chosen />
          </>
        )}
      </svg>
    </button>
  );
}

/** What is going on in the record: a dot for each note and a few sentences, each showing where the other is. */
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
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<Chosen>();
  const root = useRef<HTMLDivElement>(null);
  const slip = useRef<HTMLElement>(null);

  const { ids, newest, dots } = useMemo(() => {
    const all = items.map(({ noteId }) => noteId);
    const last = all.reduce((a, b) => (a > b ? a : b), "");
    // Seven are the mark, whose large dot is its last.
    const order = all.length === 7 ? [...all.filter((id) => id !== last), last] : all;
    return { ids: order, newest: order.indexOf(last), dots: dotsFor(order.length) };
  }, [items]);
  const lit = useMemo(() => {
    const mine = new Set(ids);
    return new Set(used?.notes.flatMap(({ id }) => (mine.has(id) ? [id] : [])));
  }, [ids, used]);
  const sentences = useMemo(() => briefOf(items, notes, used, now), [items, notes, used, now]);

  // A press anywhere else puts it all back. On the click, so nothing moves from under a finger on its way down.
  useEffect(() => {
    if (!open && !chosen) return;
    const away = ({ target }: globalThis.MouseEvent) => {
      if (!(target instanceof Element) || target.closest(".brief-slip, .brief-map, .brief-lines a")) return;
      setChosen(undefined);
      setOpen(false);
    };
    const escape = ({ key }: globalThis.KeyboardEvent) => {
      if (key !== "Escape") return;
      setChosen(undefined);
      setOpen(false);
    };
    document.addEventListener("click", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("click", away);
      document.removeEventListener("keydown", escape);
    };
  }, [open, chosen]);
  // The slip never covers the words it is about.
  useLayoutEffect(() => {
    const words = root.current?.querySelector(".brief-lines a[data-chosen]");
    if (!chosen || open || !words || !slip.current) return;
    const under = words.getBoundingClientRect().bottom + 16 - slip.current.offsetTop;
    if (under > 0) scrollBy({ top: under, behavior: calm() ? "auto" : "smooth" });
  }, [chosen, open]);

  const press = (event: MouseEvent, phrase: Phrase) => {
    // A key, a screen reader, a new tab, or a second press goes straight there.
    if (event.detail === 0 || event.metaKey || event.ctrlKey || event.shiftKey || same(chosen, phrase))
      return;
    event.preventDefault();
    setChosen(phrase);
  };
  const item = chosen && items.find(({ noteId }) => noteId === chosen.ids[0]);
  const times = used?.notes.find(({ id }) => id === item?.noteId)?.times;
  return (
    <div ref={root} className="brief" data-open={open || undefined}>
      <DotMap
        dots={dots}
        ids={ids}
        lit={lit}
        newest={newest}
        chosen={chosen}
        open={open}
        onOpen={(next) => {
          setChosen(undefined);
          setOpen(next);
        }}
        onChoose={(next) => setChosen((was) => (same(was, next) ? was : next))}
      />
      <p className="brief-said">
        <span>
          <Said count={ids.length} lit={lit.size} used={used} connected={ai?.connected} />
        </span>
      </p>
      <div className="brief-lines">
        {sentences.map((parts) => (
          <p key={parts.map((part) => (typeof part === "string" ? part : part.text)).join("")}>
            {parts.map((part) => {
              if (typeof part === "string") return part;
              const [noteId = ""] = part.ids;
              const shared = {
                "data-used": (part.all === undefined && lit.has(noteId)) || undefined,
                "data-chosen": same(chosen, part) || undefined,
                onClick: (event: MouseEvent) => press(event, part),
              };
              return part.all === undefined ? (
                <Link key={noteId} to="/n/$noteId" params={{ noteId }} {...shared}>
                  {part.text}
                </Link>
              ) : (
                <Link key={part.all} to="/" hash={part.all} {...shared}>
                  {part.text}
                </Link>
              );
            })}
          </p>
        ))}
      </div>
      {chosen && item && (
        <aside ref={slip} className="brief-slip" aria-label="What you pressed">
          {chosen.all === undefined ? (
            <>
              <small>
                {kindLabel(kindName(item.type))}
                {times !== undefined && `, used ${times === 1 ? "once" : `${times} times`} this week`}
              </small>
              <strong>{plainLine(glance(item.headline).name)}</strong>
              <Link to="/n/$noteId" params={{ noteId: item.noteId }}>
                Open
              </Link>
            </>
          ) : (
            <>
              <small>All in your record</small>
              <strong>
                {chosen.ids.length} {groupLabel(chosen.all).toLowerCase()}
              </strong>
              <Link to="/" hash={chosen.all}>
                See them all
              </Link>
            </>
          )}
        </aside>
      )}
    </div>
  );
}
