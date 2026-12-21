import {
  parseNote,
  patch,
  reviewFields,
  reviewQueue,
  reviewsBody,
  show,
  splitNote,
  verifyOps,
} from "@kipi/core";
import type { Check, Item, PatchOp } from "@kipi/core";
import { Tooltip } from "@base-ui/react/tooltip";
import NumberFlow from "@number-flow/react";
import {
  ArrowUUpLeft,
  Check as CheckMark,
  Info,
  PaperPlaneTilt,
  PencilSimple,
  Question,
  SkipForward,
  Wrench,
} from "@phosphor-icons/react";
import type { Icon } from "@phosphor-icons/react";
import { Link, useNavigate } from "@tanstack/react-router";
import { toast } from "@yusufceng1z/ding-react";
import { AnimatePresence, motion, useMotionValue, useTransform } from "motion/react";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Skeleton, SkeletonBox } from "skullet/react";

import { typeLabel } from "../fields.ts";
import { typeIcon } from "../icons.ts";
import { reviewBase, saveReviewed, useRecord } from "../record.ts";
import { endSession, openSession, overviewOf, sessionFor, SESSION_ITEMS } from "../review.ts";
import { Burst } from "./Burst.tsx";
import { Paste } from "./Drift.tsx";
import { MarkIcon, titleTransition } from "./Overview.tsx";
import { Pip } from "./Pip.tsx";
import { Sources } from "./Sources.tsx";

type Base = { readonly rev: number; readonly raw: string };

/**
 * One step the person took. An edit keeps the text before it, and the revision and text it left, so `u` puts the
 * text back only onto exactly that: an edit made since, anywhere, is a conflict instead of being undone too.
 */
interface Step {
  readonly at: number;
  /** Which way the card left (Fly), so an undo brings it back from that side. */
  readonly dx: 1 | -1;
  readonly edit?: {
    readonly noteId: string;
    readonly before: string;
    readonly other?: string;
    readonly after: Base;
  };
}

const KEYS = [
  ["y", "Correct", CheckMark, "What Correct checks is right, at this version"],
  ["e", "Edit", PencilSimple, "Open the note to change it"],
  ["f", "Apply the fix", Wrench, "Set the value the check suggests"],
  ["?", "Not sure", Question, "Come back to it later"],
  ["s", "Skip", SkipForward, "Next item, nothing saved"],
  ["u", "Undo", ArrowUUpLeft, "Put the last step back"],
] as const satisfies ReadonlyArray<readonly [string, string, Icon, string]>;
type Key = (typeof KEYS)[number][0];

/**
 * Review while the record answers: the top card as still bars over fictional sample text (Skullet never sees the
 * record), with the deck, the progress bar and the keys, which are already known, around it.
 */
function ReviewLoading() {
  return (
    <section className="review">
      <div className="progress-row">
        <span className="muted small progress">
          <SkeletonBox width="4em" />
        </span>
        <span className="progress-bar" />
      </div>
      <div className="deck">
        {/* Outside the skeleton: Skullet draws every bar on one layer, which would put these over the top card. */}
        {[2, 1].map((depth) => (
          <div key={depth} className="card ghost" data-depth={depth} />
        ))}
        <Skeleton loading label="Loading your review">
          <article className="card">
            <header>
              <span className="badge">TestScore</span>
              <h1>English test, academic module</h1>
              <div className="path">facts/tests/sample.md</div>
            </header>
            <ul className="checks">
              <li>
                <strong>score</strong>: the report attached to this note shows a different overall band.
              </li>
            </ul>
            <dl className="values">
              {["overall", "date", "provider", "listening"].map((field) => (
                <div key={field}>
                  <dt>{field}</dt>
                  <dd>Sample value</dd>
                </div>
              ))}
            </dl>
          </article>
        </Skeleton>
      </div>
      <div className="keys">
        {KEYS.map(([key, label, KeyIcon]) => (
          <button key={key} type="button" className={key === "y" ? "primary" : undefined} disabled>
            <KeyIcon size={14} weight={key === "y" ? "bold" : "regular"} />
            {label} <kbd>{key}</kbd>
          </button>
        ))}
      </div>
    </section>
  );
}

/** How far a swipe must travel to count: right is Correct, left is Skip. */
const SWIPE_PX = 80;

/**
 * A card rises out of the stack and leaves the way it was sent: right and tilted for Correct, left for Skip. An
 * undo brings it back in from the side it left by, and the card it covers sinks back into the stack.
 */
const CARD = {
  enter: ({ dx, back }: Fly) =>
    back ? { opacity: 0, x: dx * 400, rotate: dx * 12 } : { opacity: 0, y: 10, scale: 0.96 },
  shown: { opacity: 1, x: 0, y: 0, scale: 1, rotate: 0 },
  gone: ({ dx, back }: Fly) =>
    back ? { opacity: 0, y: 10, scale: 0.96 } : { opacity: 0, x: dx * 400, rotate: dx * 12 },
};

/** Which way the last card went (1 right, -1 left), and whether this move is an undo bringing one back. */
interface Fly {
  readonly dx: 1 | -1;
  readonly back: boolean;
}

/**
 * The card on top of the deck. It follows the finger with a tilt, a CORRECT or SKIP stamp fades in with the
 * distance, and past SWIPE_PX letting go counts; short of it, it springs back.
 */
function TopCard({
  item,
  fly,
  onSwipe,
  children,
}: {
  readonly item: Item;
  readonly fly: Fly;
  readonly onSwipe: (key: "y" | "s") => void;
  readonly children: ReactNode;
}) {
  const x = useMotionValue(0);
  const rotate = useTransform(x, [-240, 240], [-10, 10]);
  const yes = useTransform(x, [20, SWIPE_PX], [0, 1]);
  const no = useTransform(x, [-SWIPE_PX, -20], [1, 0]);
  return (
    <motion.article
      key={item.noteId}
      className="card"
      data-mark={item.mark}
      custom={fly}
      variants={CARD}
      initial="enter"
      animate="shown"
      exit="gone"
      style={{ x, rotate }}
      drag="x"
      dragSnapToOrigin
      dragElastic={0.7}
      onDragEnd={(_, { offset }) => {
        if (offset.x > SWIPE_PX) onSwipe("y");
        else if (offset.x < -SWIPE_PX) onSwipe("s");
      }}
    >
      <motion.span className="swipe-stamp yes" style={{ opacity: yes }} aria-hidden>
        CORRECT
      </motion.span>
      <motion.span className="swipe-stamp no" style={{ opacity: no }} aria-hidden>
        SKIP
      </motion.span>
      {children}
    </motion.article>
  );
}

/** The tick beside a value, or the body, the person checked. */
const Checked = () => (
  <svg className="drawn-check" viewBox="0 0 16 16" aria-label="checked" role="img">
    <path d="M3 8.5l3.2 3L13 4.5" />
  </svg>
);

/** What the record kept after a key, said in the toast; skips change nothing, so they say nothing. */
const DONE = { y: "Marked correct", f: "Fix applied" } as const;

const fixOf = (item: Item | undefined): Check | undefined => item?.checks.find((check) => check.fix);

/** Why Correct isn't offered on a note with no value fields and no body: only its title, which it doesn't check. */
const BARE = "Nothing here to check but its title. Add what it says with e.";

/** A note with no value fields and an empty body: Correct would check nothing the person saw (#221). */
const bare = (fields: ReadonlyArray<string>, body: string | undefined) =>
  fields.length === 0 && body?.trim() === "";

/** Where a review stood: its fixed order, the card it was on, its undo history and what was marked not sure. */
interface Paused {
  readonly order: ReadonlyArray<string>;
  readonly at: number;
  readonly steps: ReadonlyArray<Step>;
  readonly unsure: ReadonlyArray<string>;
}
let paused: Paused | undefined;

/**
 * Keeps where a review stood when the person pressed Edit, so coming back from the note resumes there with its undo
 * history instead of starting over. In this tab's memory only.
 */
function pauseReview(review: Paused) {
  paused = review;
}

/** The paused review, taken: the next review to open resumes it, and only that one. */
function resumeReview() {
  const was = paused;
  paused = undefined;
  return was;
}

/** Review mode: one item at a time, worst first; each key press is a change the person signed for. */
export function Review() {
  const { client, manifest, status, schemaLoaded, proposals } = useRecord();
  const navigate = useNavigate();
  const now = Date.now();
  const health = overviewOf(client, manifest, now, proposals);
  const items = new Map(health.items.map((item) => [item.noteId, item]));
  // The order is fixed when review starts, so an item that changes doesn't jump around under the person.
  const [resumed] = useState(() => resumeReview());
  const [order, setOrder] = useState<ReadonlyArray<string> | undefined>(resumed?.order);
  const [at, setAt] = useState(resumed?.at ?? 0);
  const [steps, setSteps] = useState<ReadonlyArray<Step>>(resumed?.steps ?? []);
  const [unsure, setUnsure] = useState<ReadonlyArray<string>>(resumed?.unsure ?? []);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | undefined>(undefined);
  const [fly, setFly] = useState<Fly>({ dx: 1, back: false });
  // Fixed only once the record answered: this device's copy lacks sensitive notes and the schema's checks.
  const ready = status === "live" && schemaLoaded;
  if (order === undefined && client && ready) {
    const queue = reviewQueue(health.items);
    if (queue.length > 0) setOrder(queue.map((item) => item.noteId));
  }
  // A note deleted since the order was fixed (from the card's Edit, or elsewhere) is passed over, not taken as the end.
  if (
    order &&
    ready &&
    at < order.length &&
    (!items.has(order[at] ?? "") || items.get(order[at] ?? "")?.superseded)
  ) {
    const next = order.findIndex((id, index) => index > at && items.has(id) && !items.get(id)?.superseded);
    setAt(next === -1 ? order.length : next);
  }
  const noteId = order?.[at];
  const item = noteId === undefined ? undefined : items.get(noteId);

  /**
   * Saves an edit to `id` made on `from` inside a review session, asking for a signature when none covers it.
   * Always on `from`: if the note moved on while the passkey prompt was open, the record refuses it.
   */
  async function save(id: string, edit: (raw: string) => string, from: Base, other?: string) {
    for (let attempt = 0; attempt < 2; attempt++) {
      let nonce = sessionFor(id);
      if (nonce === undefined || (other && sessionFor(other) !== nonce)) {
        const opened = await openSession([
          ...new Set([id, ...(other ? [other] : []), ...(order ?? []).slice(at, at + SESSION_ITEMS)]),
        ]);
        if (typeof opened !== "string") return opened;
        nonce = opened;
      }
      const saved = await saveReviewed(id, edit, nonce, from);
      if (saved && "ended" in saved) {
        // Ended early (another device, a restart): one new signature, then the same edit once more.
        endSession();
        continue;
      }
      return saved;
    }
    return { error: "Your review session keeps ending. Try again in a moment." };
  }

  /** Back to the step undone, with what's left of the history. */
  function undone(last: Step, rest: ReadonlyArray<Step>) {
    setSteps(rest);
    setUnsure(unsure.filter((id) => id !== order?.[last.at]));
    setFly({ dx: last.dx, back: true });
    setAt(last.at);
  }

  async function act(key: Key, other?: string, decision?: string) {
    if (busy || !order) return;
    setMessage(undefined);
    if (key === "u") {
      const last = steps.at(-1);
      if (!last) return;
      if (last.edit) {
        const { noteId: id, before, after } = last.edit;
        setBusy(true);
        const saved = await save(id, () => before, after, last.edit.other);
        setBusy(false);
        if (saved && "error" in saved) return setMessage(saved.error);
        // The step before left the text this undo restored: it now stands at the undo's revision.
        if (saved) toast.success("Undone");
        if (saved)
          return undone(
            last,
            steps
              .slice(0, -1)
              .map((step) =>
                step.edit?.noteId === id && step.edit.after.raw === before
                  ? { ...step, edit: { ...step.edit, after: saved } }
                  : step,
              ),
          );
      }
      return undone(last, steps.slice(0, -1));
    }
    if (!item || !client) return;
    if (key === "e") {
      pauseReview({ order, at, steps, unsure });
      return void navigate({ to: "/n/$noteId", params: { noteId: item.noteId } });
    }
    if (key === "s" || key === "?") {
      if (key === "?") setUnsure([...unsure, item.noteId]);
      setSteps([...steps, { at, dx: -1 }]);
      setFly({ dx: -1, back: false });
      return setAt(at + 1);
    }
    const fix = fixOf(item)?.fix;
    if (key === "f" && !fix && !other) return setMessage("There's no fix to apply here. Edit it with e.");
    // The text on the card, as the person saw it before any passkey prompt.
    const owner = decision ?? item.noteId;
    const shown = reviewBase(owner);
    if (!shown)
      return setMessage("An edit to this note is still on its way. Check it again once it's saved.");
    if (key === "y" && bare(reviewFields(parseNote(shown.raw).data, manifest), splitNote(shown.raw).body))
      return setMessage(BARE);
    const target = other ? reviewBase(other) : undefined;
    if (other && !target) return setMessage("Wait for the other note to finish saving.");
    const ops: Array<PatchOp> =
      other && target
        ? [
            { op: "set", path: ["supersedes"], value: other },
            { op: "set", path: ["supersedes_rev"], value: target.rev },
          ]
        : key === "f" && fix
          ? [{ op: "set", path: [fix.field], value: fix.value }]
          : verifyOps(parseNote(shown.raw).data, manifest, shown.rev, Date.now());
    setBusy(true);
    const saved = await save(owner, (raw) => patch(raw, ops), shown, other);
    setBusy(false);
    if (saved && "error" in saved) return setMessage(saved.error);
    setSteps([
      ...steps,
      saved
        ? {
            at,
            dx: 1,
            edit: { noteId: owner, before: shown.raw, ...(other && { other }), after: saved },
          }
        : { at, dx: 1 },
    ]);
    toast.success(other ? "Other note marked superseded" : DONE[key]);
    // A fix leaves the item here to check again; Correct moves on.
    if (key === "y") {
      setFly({ dx: 1, back: false });
      setAt(at + 1);
    }
  }

  const latest = useRef(act);
  // oxlint-disable-next-line react/refs -- the latest value for event handlers; render never reads it.
  latest.current = act;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (
        event.target instanceof HTMLElement &&
        event.target.closest("input, textarea, select, [contenteditable]")
      )
        return;
      const key = KEYS.find(([k]) => k === event.key)?.[0];
      if (key === undefined) return;
      event.preventDefault();
      void latest.current(key);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  if (!client) return status === "loading" ? <ReviewLoading /> : <p className="empty">No record yet.</p>;
  if (!order && !ready)
    return status === "offline" ? (
      <p className="empty">Review needs the record: you're offline.</p>
    ) : (
      <ReviewLoading />
    );
  if (!order || order.length === 0)
    return (
      <div className="empty">
        <Pip sticker="coffee" say="Nothing to review. Everything your Claude filed is checked." />
      </div>
    );
  if (!item) {
    const changed = steps.filter((s) => s.edit).length;
    const skipped = Math.max(steps.filter((s) => !s.edit).length - unsure.length, 0);
    // Only a review that settled something earns the celebration; skipping everything just reaches the end.
    const settled = changed > 0 && skipped + unsure.length === 0;
    return (
      <section className="review done">
        {settled && <Burst />}
        {settled ? (
          <Pip sticker="rocket" size={84} say={`All ${order.length} reviewed.`} />
        ) : (
          <Pip sticker="coffee" size={84} say="That's the end of the review." />
        )}
        <p className="progress">
          <NumberFlow value={changed} /> changed, <NumberFlow value={skipped} /> skipped,{" "}
          <NumberFlow value={unsure.length} /> not sure.
        </p>
        <p className="row">
          <button type="button" onClick={() => void act("u")} disabled={steps.length === 0 || busy}>
            <ArrowUUpLeft size={14} /> Undo the last one
          </button>
          <Link to="/" className="stamp">
            Back to the overview
          </Link>
        </p>
        {message && <p role="alert">{message}</p>}
      </section>
    );
  }

  const raw = reviewBase(item.noteId)?.raw ?? client.working(item.noteId) ?? "";
  let data: Readonly<Record<string, unknown>> = {};
  try {
    data = parseNote(raw).data;
  } catch {
    // Shown as a note with no fields; its own pane says why.
  }
  const verified = new Set(item.verified);
  // When Correct checks the body (core `reviewsBody`), the card shows it whole and as written: rendered markdown
  // would hide comments, HTML and link targets the check still covers.
  const fields = reviewFields(data, manifest);
  const body = reviewsBody(data, manifest) ? splitNote(raw).body : undefined;
  const empty = bare(fields, body);
  const checks =
    body === undefined
      ? "every value shown"
      : fields.length === 0
        ? "the body shown"
        : "every value and the body shown";
  const fix = fixOf(item)?.fix;
  const TypeIcon = typeIcon(item.type);
  // The next two items peek out under the card, so the deck reads as a stack.
  const behind = order.slice(at + 1, at + 3).flatMap((id) => items.get(id) ?? []);
  return (
    <section className="review">
      <div className="progress-row">
        <span className="muted small progress">
          <NumberFlow value={at + 1} /> of {order.length}
        </span>
        <span className="progress-bar" aria-hidden>
          <motion.i animate={{ scaleX: at / order.length }} />
        </span>
      </div>
      <div className="deck">
        {behind.map((next, depth) => (
          <div key={next.noteId} className="card ghost" data-depth={depth + 1} aria-hidden>
            <span className="ghost-title">{next.headline}</span>
          </div>
        ))}
        <AnimatePresence mode="popLayout" initial={false} custom={fly}>
          <TopCard key={item.noteId} item={item} fly={fly} onSwipe={(key) => void act(key)}>
            <header>
              <MarkIcon mark={item.mark} />
              <span className="badge">
                {/* oxlint-disable-next-line react/static-components -- typeIcon picks from a fixed map, so it is the same component every render. */}
                <TypeIcon size={12} weight="duotone" /> {typeLabel(item.type)}
              </span>
              {item.usedBy.length > 0 && (
                <span className="badge used">
                  <PaperPlaneTilt size={12} weight="duotone" /> used by an open application
                </span>
              )}
              <h1 style={titleTransition(item.noteId)}>{item.headline}</h1>
              <div className="path">{item.path}</div>
            </header>
            {item.checks.length > 0 && (
              <ul className="checks">
                {item.checks.map((check, i) => (
                  <li key={i}>
                    <strong>{check.field ?? "this item"}</strong>: {check.evidence}
                    {check.proposal && (
                      <>
                        {" "}
                        <Link to="/proposals">Accept or reject the proposal</Link>
                      </>
                    )}
                    {check.question && (
                      <>
                        {" "}
                        <Link to="/questions" hash={check.question}>
                          Answer existing question
                        </Link>
                      </>
                    )}
                    {check.detector === "conflict" &&
                      check.related.map((id) => {
                        const other = items.get(id);
                        const owner = check.decision ?? item.noteId;
                        if (!other) return null;
                        return (
                          <div key={id}>
                            <Link to="/n/$noteId" params={{ noteId: id }}>
                              Open {other.path}
                            </Link>{" "}
                            {(check.decision ? id !== owner : !data["supersedes"]) &&
                              client.state.remote.get(id)?.class ===
                                client.state.remote.get(owner)?.class && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void act("f", id, check.decision)}
                                >
                                  {other.superseded
                                    ? "Confirm superseded revision"
                                    : "Keep this one and mark the other superseded"}
                                </button>
                              )}
                          </div>
                        );
                      })}
                    {check.fix && (
                      <span className="muted">
                        {" "}
                        Fix: set {check.fix.field} to {show(check.fix.value)}.
                      </span>
                    )}
                    {check.paste !== undefined && (
                      <>
                        {" "}
                        <Paste text={check.paste} />
                      </>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {Array.isArray(data["sources"]) && (
              <Sources client={client} noteId={item.noteId} sources={data["sources"]} />
            )}
            {fields.length > 0 && (
              <dl className="values">
                {fields.map((field) => (
                  <div key={field}>
                    <dt>
                      {field}
                      {verified.has(field) && <Checked />}
                    </dt>
                    <dd>{show(data[field])}</dd>
                  </div>
                ))}
              </dl>
            )}
            {body !== undefined && (
              <section className="review-body" aria-label="body">
                <div className="review-body-name">
                  body
                  {item.bodyVerified && <Checked />}
                </div>
                {body.trim() !== "" ? (
                  <p className="text">{body}</p>
                ) : (
                  <p className="muted">{empty ? BARE : "No text."}</p>
                )}
              </section>
            )}
          </TopCard>
        </AnimatePresence>
      </div>
      <Tooltip.Provider delay={450}>
        <div className="keys" role="toolbar" aria-label="Review" data-repeats>
          {KEYS.map(([key, label, KeyIcon, hint]) => (
            <Tooltip.Root key={key}>
              <Tooltip.Trigger
                render={
                  // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- Tooltip.Trigger renders the key's label inside it.
                  <button
                    type="button"
                    data-usage={`review-${label.toLowerCase().replaceAll(" ", "-")}`}
                    className={key === "y" ? "primary" : undefined}
                    onClick={() => void act(key)}
                    disabled={
                      busy ||
                      (key === "f" && !fix) ||
                      (key === "y" && empty) ||
                      (key === "u" && steps.length === 0)
                    }
                  />
                }
              >
                <KeyIcon size={14} weight={key === "y" ? "bold" : "regular"} />
                {label} <kbd>{key}</kbd>
              </Tooltip.Trigger>
              <Tooltip.Portal>
                <Tooltip.Positioner sideOffset={6}>
                  <Tooltip.Popup className="tip">{hint}</Tooltip.Popup>
                </Tooltip.Positioner>
              </Tooltip.Portal>
            </Tooltip.Root>
          ))}
        </div>
      </Tooltip.Provider>
      <p className="muted small rule">
        {!empty && `Correct checks ${checks}, at this version. `}Swipe right to correct, left to skip.
        <Tooltip.Root>
          <Tooltip.Trigger
            render={<button type="button" className="ghost info" aria-label="About the passkey session" />}
          >
            <Info size={14} />
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Positioner sideOffset={6}>
              <Tooltip.Popup className="tip">
                One passkey signature covers the next {SESSION_ITEMS} items for 10 minutes.
              </Tooltip.Popup>
            </Tooltip.Positioner>
          </Tooltip.Portal>
        </Tooltip.Root>
      </p>
      {busy && <p className="muted">Saving…</p>}
      {message && <p role="alert">{message}</p>}
    </section>
  );
}
