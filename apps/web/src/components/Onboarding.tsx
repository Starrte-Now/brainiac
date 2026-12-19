import NumberFlow from "@number-flow/react";
import {
  CaretRight,
  Compass,
  FileArrowUp,
  ListChecks,
  Minus,
  PlugsConnected,
  SealCheck,
} from "@phosphor-icons/react";
import type { Icon } from "@phosphor-icons/react";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { KuroRocketSticker, PipDetectiveSticker } from "stick-it-up";

import { calm, GLIDE } from "../motion.ts";
import { save, setLive, startTour, tourOpen, stepsOf, tick, useOnboarding } from "../onboarding.ts";
import type { Step, StepId } from "../onboarding.ts";
import { useRecord } from "../record.ts";

const ICONS: Record<StepId, Icon> = {
  tour: Compass,
  connect: PlugsConnected,
  add: FileArrowUp,
  check: SealCheck,
};

/** After a tick draws, the next unfinished row opens. */
const openNext = () => setTimeout(() => setLive({ row: undefined }), calm() ? 0 : 280);

/** What an open row says and offers. Nothing here takes the accent: the page keeps its one. */
function Panel({ step }: { readonly step: Step }) {
  const mark = step.tickable && (
    <button
      type="button"
      className="ghost"
      onClick={() => {
        tick(step.id, !step.done);
        if (step.done) return;
        // This button goes when the row closes, so focus waits on the row, which now reads done.
        document.querySelector<HTMLElement>(`[data-row="${step.id}"] > button`)?.focus();
        openNext();
      }}
    >
      {step.done ? "Mark not done" : "Mark done"}
    </button>
  );
  switch (step.id) {
    case "tour":
      return (
        <>
          <p>Pip points out where your notes, Review and your Claude's questions live.</p>
          <div className="task-acts">
            <button type="button" onClick={startTour}>
              Start tour
            </button>
          </div>
        </>
      );
    case "connect":
      return (
        <>
          <p>
            Connect Claude, Codex, Antigravity, Grok Bot or another MCP client from your account. Mark this
            step done after your agent can describe your record.
          </p>
          <div className="task-acts">
            <a href="/account#connect-agent">Connect an agent</a>
            {mark}
          </div>
        </>
      );
    case "add":
      return (
        <p>
          Drop a CV, transcript or LinkedIn export in Files in the sidebar, or tell your Claude "file my
          inbox". This ticks itself once something is in.
        </p>
      );
    case "check":
      return (
        <>
          <p>
            Review shows the shakiest fact first. Confirm it and give it a source; this ticks itself once an
            item shows as checked.
          </p>
          <div className="task-acts">
            <Link to="/review">Open Review</Link>
          </div>
        </>
      );
  }
}

function Task({ step, open }: { readonly step: Step; readonly open: boolean }) {
  const Glyph = ICONS[step.id];
  return (
    <div className="task" data-open={open || undefined} data-done={step.done || undefined} data-row={step.id}>
      <button type="button" aria-expanded={open} onClick={() => setLive({ row: open ? null : step.id })}>
        <span className="tick" aria-hidden>
          <svg viewBox="0 0 10 10" fill="none">
            <path d="M2 5.2l2 2L8 3" />
          </svg>
        </span>
        <Glyph size={16} weight="duotone" className="task-icon" aria-hidden />
        <span className="task-title">
          {step.title}
          {step.done && <span className="sr-only"> (done)</span>}
        </span>
        {"tag" in step && <span className="badge">{step.tag}</span>}
        <CaretRight size={13} className="chev" aria-hidden />
      </button>
      <div className="panel" inert={!open} aria-hidden={!open}>
        <div>
          <Panel step={step} />
        </div>
      </div>
    </div>
  );
}

/** Getting started on the overview: four steps, ticked from the record where the site can see them. */
export function Checklist({
  items,
  files,
  checked,
}: {
  readonly items: number;
  readonly files: number;
  readonly checked: number;
}) {
  const { status, schemaLoaded } = useRecord();
  const { saved, row, offered } = useOnboarding();
  // A first visit gets the tour's offer; an established record seen on a new device gets neither offer nor checklist.
  const fresh = !saved.tour && !saved.hidden && !saved.dismissed;
  useLayoutEffect(() => {
    // Checked counts need the record's schema, so nothing is decided before it arrives.
    if (status !== "live" || !schemaLoaded || !fresh || offered) return;
    if (checked > 0) save((s) => ({ ...s, dismissed: true, tour: s.tour ?? "skipped" }));
    // ⌘K or the phone's notes drawer got there first: two modals would fight over focus, and the checklist
    // still offers the tour.
    else if (document.querySelector('[role="dialog"]')) setLive({ offered: true });
    else setLive({ tour: "intro", offered: true });
  }, [status, schemaLoaded, fresh, offered, checked]);
  const steps = stepsOf({ items, files, checked, saved });
  const count = steps.filter((step) => step.done).length;
  const all = count === steps.length;
  const open = row === undefined ? steps.find((step) => !step.done)?.id : row;
  const shut = saved.hidden === true || saved.dismissed === true;
  return (
    <div className="fold" data-shut={shut || undefined} inert={shut}>
      <div>
        <section className="checklist" data-tour="checklist" aria-label="Getting started">
          <header>
            <span className="pip-sticker">
              {all ? (
                <KuroRocketSticker size={36} aria-hidden />
              ) : (
                <PipDetectiveSticker size={36} aria-hidden />
              )}
            </span>
            <div className="checklist-head">
              <h2>{all ? "Your record is started" : "Let's fill your record"}</h2>
              <p>
                {all
                  ? "Nothing else to set up. Pip keeps the next step on this page."
                  : "Four small steps. The ones Pip can see tick themselves."}
              </p>
            </div>
            <span className="checklist-count">
              <NumberFlow value={count} /> of {steps.length}
            </span>
            <button
              type="button"
              className="ghost"
              aria-label={all ? undefined : "Hide getting started"}
              title={all ? undefined : "Hide for now"}
              onClick={() => {
                flushSync(() => save((s) => (all ? { ...s, dismissed: true } : { ...s, hidden: true })));
                // The checklist turns inert, so focus follows it to its way back, or to ⌘K on a phone.
                (
                  document.querySelector<HTMLElement>(".checklist-chip:not([inert] *)") ??
                  document.querySelector<HTMLElement>('[data-tour="find"]')
                )?.focus();
              }}
            >
              {all ? "Dismiss" : <Minus size={14} />}
            </button>
          </header>
          <div className="checklist-bar" aria-hidden>
            <i style={{ transform: `scaleX(${count / steps.length})` }} />
          </div>
          {steps.map((step) => (
            <Task key={step.id} step={step} open={open === step.id} />
          ))}
        </section>
      </div>
    </div>
  );
}

/** The hidden checklist's way back, at the foot of the sidebar on every page. */
export function ChecklistChip({ onOpen }: { readonly onOpen: () => void }) {
  const { saved } = useOnboarding();
  const navigate = useNavigate();
  if (!saved.hidden || saved.dismissed) return null;
  return (
    <button
      type="button"
      className="checklist-chip"
      onClick={() => {
        flushSync(() => save((s) => ({ ...s, hidden: false })));
        onOpen();
        // The chip goes as the checklist comes back, so focus moves onto it.
        void navigate({ to: "/" }).then(() =>
          document.querySelector<HTMLElement>('[data-tour="checklist"] header button')?.focus(),
        );
      }}
    >
      <ListChecks size={16} aria-hidden />
      Getting started
    </button>
  );
}

/** The tour's stops, in order; a stop whose target isn't on screen is left out. */
const STOPS = [
  {
    target: "side",
    title: "Your record lives here",
    body: "Each note is one fact about you: a degree, a score, a role. Plain markdown, with the file it came from.",
  },
  {
    target: "stats",
    title: "How healthy it is",
    body: "Every count comes from a stored field. Unchecked means it isn't verified and sourced yet, so it says so.",
  },
  {
    target: "review",
    title: "Start with the shakiest fact",
    body: "Review goes worst first. Confirm it, correct it or flag it, one key each.",
    phone: "Review goes worst first. Confirm it, correct it or flag it, one tap each.",
  },
  {
    target: "nav",
    title: "Where your Claude's work waits",
    body: "Questions it can't answer alone, changes it proposes, and anything risky that needs your passkey.",
  },
  {
    target: "find",
    title: "Jump to any note",
    body: "⌘K finds any note by its title.",
    phone: "The magnifying glass finds any note by its title.",
  },
  {
    target: "checklist",
    title: "Your next steps",
    body: "Pip keeps them here and ticks them off as you go. This tour is already ticked.",
  },
] as const;

const targetOf = (name: string | undefined) =>
  name ? document.querySelector<HTMLElement>(`[data-tour="${name}"]`) : null;
const shown = (name: string) => {
  const element = targetOf(name);
  if (element?.closest("[data-shut]")) return false;
  const box = element?.getBoundingClientRect();
  return box !== undefined && box.width > 0 && box.height > 0;
};

/** Where the tour's target is on screen, kept current as it resizes or the page scrolls. */
function useBox(target: string | undefined) {
  const [box, setBox] = useState<DOMRect>();
  useLayoutEffect(() => {
    const element = targetOf(target);
    if (!element) return setBox(undefined);
    element.scrollIntoView({ block: "nearest" });
    const measure = () => setBox(element.getBoundingClientRect());
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    addEventListener("resize", measure);
    addEventListener("scroll", measure, true);
    return () => {
      observer.disconnect();
      removeEventListener("resize", measure);
      removeEventListener("scroll", measure, true);
    };
  }, [target]);
  return box;
}

const CARD = 288;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** The coach card's spot: beside a tall target, else under it, else over it; always on screen. */
function place(box: DOMRect | undefined, height: number) {
  const margin = 12;
  if (!box) return { x: (innerWidth - CARD) / 2, y: (innerHeight - height) / 2 };
  const centre = box.left + box.width / 2 - CARD / 2;
  const [x, y] =
    box.height > innerHeight / 2
      ? [box.right + 16, box.top + 48]
      : box.bottom + 14 + height < innerHeight - margin
        ? [centre, box.bottom + 14]
        : [centre, box.top - 14 - height];
  return {
    x: clamp(x, margin, innerWidth - CARD - margin),
    y: clamp(y, margin, innerHeight - height - margin),
  };
}

/** Finishing ticks the tour and opens the next step left to do. */
const finish = () => {
  save((s) => ({ ...s, tour: "done" }));
  setLive({ tour: undefined, row: undefined });
};

/** The ring around a stop, 6px outside it but never past the window's edge (the sidebar sits flush against it). */
function spotOf(box: DOMRect) {
  const left = Math.max(2, box.left - 6);
  const top = Math.max(2, box.top - 6);
  const right = Math.min(innerWidth - 2, box.right + 6);
  const bottom = Math.min(innerHeight - 2, box.bottom + 6);
  return { left, top, width: right - left, height: bottom - top };
}

function Coach({ intro, phone }: { readonly intro: boolean; readonly phone: boolean }) {
  // Measured when the tour leaves the intro, so parts of the overview that render late still count.
  const [stops, setStops] = useState<ReadonlyArray<(typeof STOPS)[number]>>([]);
  const measure = () => STOPS.filter((stop) => shown(stop.target));
  const [at, setAt] = useState(intro ? -1 : 0);
  const [tuck, setTuck] = useState<{ x: number; y: number }>();
  const [height, setHeight] = useState(180);
  const card = useRef<HTMLDivElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const stop = stops[at];
  const box = useBox(stop?.target);
  const spot = box ? spotOf(box) : { left: innerWidth / 2, top: innerHeight / 2, width: 0, height: 0 };
  const pos = phone ? { x: 0, y: 0 } : place(box, height);

  // Focus goes back where it was when the tour ends, or to the tour's row if that place is gone or inert.
  const [before] = useState(() => document.activeElement);
  // oxlint-disable-next-line react/exhaustive-deps -- measures the card after every render, as its content changes.
  useLayoutEffect(() => setHeight(card.current?.offsetHeight ?? 180));
  useLayoutEffect(() => {
    if (!intro) setStops(measure());
    // Only on mount: a tour started without the intro measures straight away.
    // oxlint-disable-next-line react/exhaustive-deps
  }, []);
  useEffect(() => primary.current?.focus({ preventScroll: true }), [at]);
  useEffect(
    () => () => {
      if (
        before instanceof HTMLElement &&
        before !== document.body &&
        before.isConnected &&
        !before.closest("[inert]")
      )
        before.focus({ preventScroll: true });
      else
        (
          document.querySelector<HTMLElement>('[data-row="tour"]:not([inert] *) > button') ??
          document.querySelector<HTMLElement>('[data-tour="find"]')
        )?.focus({ preventScroll: true });
    },
    [before],
  );

  // Leaving early tucks the card into the checklist's tour row, so it's clear where the tour went.
  const skip = () => {
    if (tuck) return;
    save((s) => ({ ...s, tour: s.tour === "done" ? "done" : "skipped" }));
    const element = document.querySelector('[data-row="tour"]');
    const row = element?.getBoundingClientRect();
    const from = card.current?.getBoundingClientRect();
    // With nowhere visible to tuck into, the card just fades.
    if (
      !row ||
      !from ||
      row.height === 0 ||
      element?.closest("[data-shut]") ||
      row.bottom < 0 ||
      row.top > innerHeight
    )
      return setLive({ tour: undefined, row: "tour" });
    setTuck({
      x: pos.x + row.left + 60 - (from.left + from.width / 2),
      y: pos.y + row.top + row.height / 2 - (from.top + from.height / 2),
    });
  };
  const go = (next: number) => {
    const list = at < 0 ? measure() : stops;
    if (at < 0) setStops(list);
    if (next >= list.length) return finish();
    if (list[next]?.target === "checklist") {
      // Rows fold so the spotlight lands on the checklist at rest, with the tour already ticked.
      save((s) => ({ ...s, tour: "done" }));
      setLive({ row: null });
    }
    setAt(next);
  };

  const latest = useRef(skip);
  // oxlint-disable-next-line react/refs -- the latest value for event handlers; render never reads it.
  latest.current = skip;
  // Modal: Escape skips, and Tab cycles through the card's buttons only.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !tourOpen()) return;
      if (event.key === "Escape") return latest.current();
      if (event.key !== "Tab") return;
      const buttons = [...(card.current?.querySelectorAll("button") ?? [])];
      if (buttons.length === 0) return;
      event.preventDefault();
      // oxlint-disable-next-line unicorn/prefer-array-index-of -- indexOf won't take activeElement's wider Element | null.
      const index = buttons.findIndex((button) => button === document.activeElement);
      const next = index < 0 ? 0 : (index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    };
    const onFocus = (event: FocusEvent) => {
      if (tourOpen() && event.target instanceof Node && !card.current?.contains(event.target))
        primary.current?.focus({ preventScroll: true });
    };
    addEventListener("keydown", onKey);
    addEventListener("focusin", onFocus);
    return () => {
      removeEventListener("keydown", onKey);
      removeEventListener("focusin", onFocus);
    };
  }, []);
  const glide = calm() ? { duration: 0 } : GLIDE;

  const title = stop?.title ?? "Welcome. I'm Pip.";
  const body =
    (stop && phone && "phone" in stop ? stop.phone : stop?.body) ??
    `Want a 30-second look at where everything lives?${shown("checklist") ? " It'll wait in your checklist if not." : ""}`;
  return (
    <div className="tour">
      <motion.div
        className="tour-spot"
        initial={{ opacity: 0, ...spot }}
        animate={{ opacity: tuck ? 0 : 1, ...spot }}
        exit={{ opacity: 0 }}
        transition={glide}
      />
      <motion.div
        ref={card}
        inert={tuck !== undefined}
        className={phone ? "coach sheet" : "coach"}
        role="dialog"
        aria-modal="true"
        aria-labelledby="coach-title"
        initial={{ opacity: 0, x: pos.x, y: pos.y + 8, scale: 0.98 }}
        animate={
          tuck
            ? { opacity: 0, x: tuck.x, y: tuck.y, scale: 0.2 }
            : { opacity: 1, x: pos.x, y: pos.y, scale: 1 }
        }
        exit={{ opacity: 0, scale: 0.98 }}
        // The card trails the spotlight a beat.
        transition={{ ...glide, delay: tuck || calm() ? 0 : 0.04 }}
        onAnimationComplete={() => tuck && setLive({ tour: undefined, row: "tour" })}
      >
        <div className="coach-who">
          <PipDetectiveSticker size={38} aria-hidden className="pip-sticker" />
          {/* The live region stays mounted so each stop's new text is announced; only its content is keyed. */}
          <div aria-live="polite">
            <motion.div key={at} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }}>
              <h2 id="coach-title">{title}</h2>
              <p>{body}</p>
            </motion.div>
          </div>
        </div>
        <footer>
          {at >= 0 && (
            <span className="tour-steps" aria-label={`Stop ${at + 1} of ${stops.length}`}>
              {stops.map((s, index) => (
                <i key={s.target} data-on={index <= at || undefined} />
              ))}
            </span>
          )}
          <span className="grow" />
          {/* The last stop has nothing left to skip: Got it ends the tour. */}
          {(at < 0 || at < stops.length - 1) && (
            <button type="button" className="ghost" onClick={skip}>
              {at < 0 ? "Not now" : "Skip"}
            </button>
          )}
          {at > 0 && (
            <button type="button" className="ghost" onClick={() => setAt(at - 1)}>
              Back
            </button>
          )}
          <button ref={primary} type="button" className="primary" onClick={() => go(at + 1)}>
            {at < 0 ? "Show me around" : at === stops.length - 1 ? "Got it" : "Next"}
          </button>
        </footer>
      </motion.div>
    </div>
  );
}

/**
 * The tour: the page dims around one part at a time while Pip says what it is. Offered once on a first visit to
 * a new record's overview (the checklist decides); the checklist and ⌘K start it again.
 */
export function Tour({ phone }: { readonly phone: boolean }) {
  const { tour } = useOnboarding();
  const home = useLocation({ select: (location) => location.pathname === "/" });
  useEffect(() => {
    if (tour && !home) setLive({ tour: undefined });
  }, [tour, home]);
  return (
    <AnimatePresence>
      {tour && home && <Coach key="tour" intro={tour === "intro"} phone={phone} />}
    </AnimatePresence>
  );
}
