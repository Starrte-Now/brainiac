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
import type { Check, Fields, Item, PatchOp } from "@kipi/core";
import { Tooltip } from "@base-ui/react/tooltip";
import NumberFlow from "@number-flow/react";
import { ArrowUUpLeft, Info } from "@phosphor-icons/react";
import { Link, useNavigate } from "@tanstack/react-router";
import { toast } from "@yusufceng1z/ding-react";
import { AnimatePresence, motion, useMotionValue, useTransform } from "motion/react";
import { useEffect, useEffectEvent, useState } from "react";
import type { ReactNode } from "react";
import { Skeleton } from "skullet/react";

import { editField, fieldsOf, typeLabel, typeSpec, wordsOf } from "../fields.ts";
import { isShortcut } from "../keys.ts";
import { fieldLabel, plainLine } from "../names.ts";
import { focusOf } from "../glance.ts";
import { calm } from "../motion.ts";
import { sorted } from "../needs.ts";
import { reviewBase, useRecord } from "../record.ts";
import { overviewOf, SESSION_ITEMS } from "../review.ts";
import { saveChecked } from "../reviewing.ts";
import { Paste } from "./Drift.tsx";
import { Clear } from "./Clear.tsx";
import { EditFigure } from "./Figure.tsx";
import { Mark } from "./Mark.tsx";
import { MarkIcon, titleTransition } from "./Overview.tsx";
import { Proof, proofOf } from "./Proof.tsx";
import { Say } from "./Say.tsx";
import { Sources } from "./Sources.tsx";

type Base = { readonly rev: number; readonly raw: string };

interface Step {
  readonly at: number;
  readonly dx: 1 | -1;
  readonly edit?: {
    readonly noteId: string;
    readonly before: string;
    readonly other?: string;
    readonly after: Base;
  };
}

const KEYS = [
  ["y", "Correct", "What Correct checks is right, at this version"],
  ["e", "Edit", "Open the note to change it"],
  ["f", "Apply the fix", "Set the value the check suggests"],
  ["n", "Not sure", "Come back to it later"],
  ["s", "Skip", "Next item, nothing saved"],
  ["u", "Undo", "Put the last step back"],
] as const satisfies ReadonlyArray<readonly [string, string, string]>;
type Key = (typeof KEYS)[number][0];

function ReviewLoading() {
  return (
    <section className="review">
      <div className="deck">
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
        {KEYS.slice(0, 2).map(([key, label]) => (
          <button key={key} type="button" className={key === "y" ? "primary" : undefined} disabled>
            {label} <kbd>{key}</kbd>
          </button>
        ))}
      </div>
    </section>
  );
}

const SWIPE_PX = 80;

const CARD = {
  enter: ({ dx, back }: Fly) =>
    back ? { opacity: 0, x: dx * 400, rotate: dx * 12 } : { opacity: 0, y: 10, scale: 0.96 },
  shown: { opacity: 1, x: 0, y: 0, scale: 1, rotate: 0 },
  gone: ({ dx, back }: Fly) =>
    back ? { opacity: 0, y: 10, scale: 0.96 } : { opacity: 0, x: dx * 400, rotate: dx * 12 },
};

interface Fly {
  readonly dx: 1 | -1;
  readonly back: boolean;
}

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

const Checked = () => (
  <svg className="drawn-check" viewBox="0 0 16 16" aria-label="checked" role="img">
    <path d="M3 8.5l3.2 3L13 4.5" />
  </svg>
);

const DONE = { y: "Marked correct", f: "Fix applied" } as const;

const fixOf = (item: Item | undefined): Check | undefined => item?.checks.find((check) => check.fix);

const BARE = "Nothing here to check but its title. Add what it says with e.";

export const bare = (fields: ReadonlyArray<string>, body: string | undefined) =>
  fields.length === 0 && body?.trim() === "";

interface Paused {
  readonly order: ReadonlyArray<string>;
  readonly at: number;
  readonly steps: ReadonlyArray<Step>;
  readonly unsure: ReadonlyArray<string>;
}
let paused: Paused | undefined;

function pauseReview(review: Paused) {
  paused = review;
}

function resumeReview() {
  const was = paused;
  paused = undefined;
  return was;
}

/** A card picked from the list is where review starts, not where it was left. */
export const forgetReview = () => void (paused = undefined);

export function Review({
  from,
  said,
  onDone,
}: {
  /** What the last answer before review did. */
  readonly said?: string | undefined;
  readonly onDone?: () => void;
  /** The item to start at. The others follow in their order. */
  readonly from?: string | undefined;
} = {}) {
  const { client, manifest, status, schemaLoaded, proposals, files } = useRecord();
  const navigate = useNavigate();
  const [now] = useState(Date.now);
  const health = overviewOf(client, manifest, now, proposals);
  const items = new Map(health.items.map((item) => [item.noteId, item]));
  const [resumed] = useState(() => resumeReview());
  const [order, setOrder] = useState<ReadonlyArray<string> | undefined>(resumed?.order);
  const [at, setAt] = useState(resumed?.at ?? 0);
  const [steps, setSteps] = useState<ReadonlyArray<Step>>(resumed?.steps ?? []);
  const [unsure, setUnsure] = useState<ReadonlyArray<string>>(resumed?.unsure ?? []);
  const [busy, setBusy] = useState(false);
  const [settled, setSettled] = useState(false);
  // What was checked before Correct was pressed: the mark at the top is the one tick, not every row at once.
  const [before, setBefore] = useState<Pick<Item, "verified" | "bodyVerified">>();
  const [message, setMessage] = useState<string | undefined>(undefined);
  const [fly, setFly] = useState<Fly>({ dx: 1, back: false });
  const ready = status === "live" && schemaLoaded;
  if (order === undefined && client && ready) {
    const queue = sorted(client, reviewQueue(health.items));
    const ids = queue.map((item) => item.noteId);
    const start = Math.max(ids.indexOf(from ?? ""), 0);
    if (ids.length > 0) setOrder([...ids.slice(start), ...ids.slice(0, start)]);
  }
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

  const save = (id: string, edit: (raw: string) => string, from: Base, other?: string) =>
    saveChecked(id, edit, from, (order ?? []).slice(at, at + SESSION_ITEMS), other);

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
    if (key === "s" || key === "n") {
      if (key === "n") setUnsure([...unsure, item.noteId]);
      setSteps([...steps, { at, dx: -1 }]);
      setFly({ dx: -1, back: false });
      return setAt(at + 1);
    }
    const fix = fixOf(item)?.fix;
    if (key === "f" && !fix && !other) return setMessage("There's no fix to apply here. Edit it with e.");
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
    if (key === "y") setBefore(item);
    const saved = await save(owner, (raw) => patch(raw, ops), shown, other);
    setBusy(false);
    if (saved && "error" in saved) {
      setBefore(undefined);
      return setMessage(saved.error);
    }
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
    // The ring fills and its check is drawn before the page leaves the pile. Nothing waits on it with motion off.
    if (key === "y" && !calm()) {
      setSettled(true);
      await new Promise((resolve) => void setTimeout(resolve, 480));
      setSettled(false);
    }
    if (key === "y") {
      setBefore(undefined);
      setFly({ dx: 1, back: false });
      setAt(at + 1);
    }
  }

  /** Sets the large value from what was typed over it. Undo puts it back, as with any answer here. */
  async function change(field: string, typed: string) {
    const shown = item && reviewBase(item.noteId);
    if (!shown || busy) return;
    const spec = fieldsOf(parseNote(shown.raw).data, manifest).find((f) => f.name === field);
    const edited = spec && editField(shown.raw, manifest, spec, typed);
    if (!edited) return;
    if ("issue" in edited) return setMessage(edited.issue);
    if (edited.raw === shown.raw) return;
    setMessage(undefined);
    setBusy(true);
    const saved = await save(item.noteId, () => edited.raw, shown);
    setBusy(false);
    if (saved && "error" in saved) return setMessage(saved.error);
    if (!saved) return;
    setSteps([...steps, { at, dx: 1, edit: { noteId: item.noteId, before: shown.raw, after: saved } }]);
    toast.success(`${fieldLabel(field)} is now ${typed.trim()}`);
  }

  const onAction = useEffectEvent(act);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Held down, a key would answer one card after another.
      if (event.repeat || !isShortcut(event)) return;
      const key = KEYS.find(([k]) => k === event.key)?.[0];
      if (key === undefined) return;
      event.preventDefault();
      void onAction(key);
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
      <Clear title="Everything is checked." art="checked">
        <Say>Nothing to review. Everything your Claude filed is checked.</Say>
      </Clear>
    );
  if (!item) {
    const changed = steps.filter((s) => s.edit).length;
    const skipped = Math.max(steps.filter((s) => !s.edit).length - unsure.length, 0);
    const settled = changed > 0 && skipped + unsure.length === 0;
    return (
      <section className="review done">
        <Mark />
        <h1>{settled ? `All ${order.length} reviewed.` : "That's the last one."}</h1>
        <p className="progress">
          <NumberFlow value={changed} /> changed, <NumberFlow value={skipped} /> skipped,{" "}
          <NumberFlow value={unsure.length} /> not sure.
        </p>
        <p className="row">
          <button type="button" onClick={() => void act("u")} disabled={steps.length === 0 || busy}>
            <ArrowUUpLeft size={14} /> Undo the last one
          </button>
          {onDone ? (
            <button type="button" className="primary" onClick={onDone}>
              Done
            </button>
          ) : (
            <Link to="/" className="button">
              Back to your data
            </Link>
          )}
        </p>
        {message && <p role="alert">{message}</p>}
      </section>
    );
  }

  const raw = reviewBase(item.noteId)?.raw ?? client.working(item.noteId) ?? "";
  let data: Fields = {};
  try {
    data = parseNote(raw).data;
  } catch {}
  const { verified: fieldsVerified, bodyVerified } = before ?? item;
  const verified = new Set(fieldsVerified);
  const spec = typeSpec(manifest, data["type"]);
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
  const focus = focusOf(item, data, fields);
  const listed = fields.filter((field) => field !== focus?.field);
  const proof = proofOf(client, files, item.noteId, data, focus?.field);
  const after = order.length - at - 1;
  const [title, ...rest] = item.headline.split(" · ");
  return (
    <section className="review" data-proof={proof !== undefined || undefined}>
      <div className="deck">
        <AnimatePresence mode="popLayout" initial={false} custom={fly}>
          <TopCard key={item.noteId} item={item} fly={fly} onSwipe={(key) => void act(key)}>
            {proof && <Proof proof={proof} value={focus?.value} waiting={after} />}
            <div className="ask">
              <header>
                <p className="kind">
                  <MarkIcon mark={settled ? "checked" : item.mark} settles />
                  {typeLabel(item.type)}
                  {item.usedBy.length > 0 && ", used by an open application"}
                </p>
                <h1 style={titleTransition(item.noteId)}>
                  {plainLine(title ?? "")}
                  {rest.length > 0 && (
                    <small>
                      <span className="sr-only"> · </span>
                      {plainLine(rest.join(" · "))}
                    </small>
                  )}
                </h1>
              </header>
              {focus && (
                <p className="focus" data-settled={settled || undefined}>
                  <EditFigure
                    key={`${item.noteId} ${focus.value}`}
                    value={focus.value}
                    label={fieldLabel(focus.field)}
                    disabled={busy}
                    onChange={(typed) => void change(focus.field, typed)}
                  />
                  <span>
                    {fieldLabel(focus.field)}
                    {verified.has(focus.field) && <Checked />}
                  </span>
                </p>
              )}
              {item.checks.length > 0 && (
                <ul className="checks">
                  {item.checks.map((check, i) => (
                    <li key={i}>
                      <strong>{check.field ? fieldLabel(check.field) : "This item"}</strong>: {check.evidence}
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
                                {/* Two notes about one thing can share every word of their names. */}
                                Open{" "}
                                {other.headline === item.headline ? other.path : plainLine(other.headline)}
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
              {listed.length > 0 && (
                <dl className="values">
                  {listed.map((field) => (
                    <div key={field}>
                      <dt>
                        {fieldLabel(field)}
                        {verified.has(field) && <Checked />}
                      </dt>
                      <dd>{wordsOf(field, data[field], spec?.fields[field])}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {body !== undefined && (
                <section className="review-body" aria-label="body">
                  <div className="review-body-name">
                    Text
                    {bodyVerified && <Checked />}
                  </div>
                  {body.trim() !== "" ? (
                    <p className="text">{body}</p>
                  ) : (
                    <p className="muted">{empty ? BARE : "No text."}</p>
                  )}
                </section>
              )}
            </div>
          </TopCard>
        </AnimatePresence>
      </div>
      <Tooltip.Provider delay={450}>
        <div className="keys" role="toolbar" aria-label="Review" data-repeats>
          {KEYS.filter(([key]) => (key !== "f" || fix) && (key !== "u" || steps.length > 0)).map(
            ([key, label, hint]) => (
              <Tooltip.Root key={key}>
                <Tooltip.Trigger
                  render={
                    // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- Tooltip.Trigger renders the key's label inside it.
                    <button
                      type="button"
                      data-usage={`review-${label.toLowerCase().replaceAll(" ", "-")}`}
                      className={
                        key === (fix ? "f" : "y")
                          ? "primary"
                          : key === "y" || key === "e"
                            ? undefined
                            : "ghost"
                      }
                      onClick={() => void act(key)}
                      disabled={busy || (key === "y" && empty)}
                    />
                  }
                >
                  {label} <kbd>{key}</kbd>
                </Tooltip.Trigger>
                <Tooltip.Portal>
                  <Tooltip.Positioner sideOffset={6}>
                    <Tooltip.Popup className="tip">{hint}</Tooltip.Popup>
                  </Tooltip.Positioner>
                </Tooltip.Portal>
              </Tooltip.Root>
            ),
          )}
        </div>
      </Tooltip.Provider>
      <p className="after">
        <span>{after === 0 ? "Last one" : `${after} more after this`}</span>
        {said && steps.length === 0 && <span role="status">{said}</span>}
      </p>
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
