import { reviewQueue } from "@kipi/core";
import type { Item, Mark, Question } from "@kipi/core";
import { Tooltip } from "@base-ui/react/tooltip";
import { useAutoAnimate } from "@formkit/auto-animate/react";
import NumberFlow from "@number-flow/react";
import {
  ArrowsClockwise,
  ArrowsLeftRight,
  ChatCircleDots,
  Fingerprint,
  Question as QuestionMark,
  SealCheck,
  Stack,
  Tray,
  WarningCircle,
} from "@phosphor-icons/react";
import type { Icon } from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";
import { motion } from "motion/react";
import { useState } from "react";
import { Skeleton, SkeletonBox } from "skullet/react";

import { useWaitingPlans } from "../approve.ts";
import { typeLabel } from "../fields.ts";
import { typeIcon } from "../icons.ts";
import { LIST, SPRING } from "../motion.ts";
import { questionsOf } from "../questions.ts";
import { useRecord } from "../record.ts";
import { overviewOf } from "../review.ts";
import { CheckProfiles } from "./Drift.tsx";
import { Checklist } from "./Onboarding.tsx";
import { Pip } from "./Pip.tsx";

const MARKS: Record<Mark, { readonly icon: Icon; readonly label: string }> = {
  checked: { icon: SealCheck, label: "Checked" },
  wrong: { icon: WarningCircle, label: "Looks wrong" },
  unproven: { icon: QuestionMark, label: "Not checked or not proven" },
  stale: { icon: ArrowsClockwise, label: "Checked over a year ago, or expiring soon" },
  conflict: { icon: ArrowsLeftRight, label: "Conflicts with another note" },
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const STATS = [
  { label: "items", count: "items", icon: Stack },
  { label: "checked", count: "checked", icon: SealCheck, tone: "ok" },
  { label: "look wrong", count: "wrong", icon: WarningCircle, tone: "error" },
  { label: "stale", count: "stale", icon: ArrowsClockwise, tone: "warn" },
  { label: "conflicts", count: "conflict", icon: ArrowsLeftRight, tone: "error" },
  { label: "unchecked", count: "unproven", icon: QuestionMark, tone: "warn" },
] as const;

const SAMPLE = [
  ["Application", ["Graduate application, autumn intake"]],
  ["Education", ["Bachelor of Science, Example University", "Higher secondary certificate"]],
  ["TestScore", ["English test, academic module", "Graduate admissions test"]],
] as const;

function OverviewLoading() {
  return (
    <section className="overview">
      <header className="pane-head health">
        <h1>Your record</h1>
        <dl className="stats">
          {STATS.map(({ label, icon: StatIcon }) => (
            <div key={label}>
              <dt>
                <StatIcon size={13} aria-hidden />
                {label}
              </dt>
              <dd>
                <SkeletonBox width="1.2em" />
              </dd>
            </div>
          ))}
        </dl>
        <div className="health-actions">
          <Link to="/review" className="stamp">
            Review, worst first
          </Link>
          <Pip sticker="thinking" size={44} say="Loading your record…" />
        </div>
      </header>
      <Skeleton loading label="Loading your record">
        {SAMPLE.map(([type, headlines]) => (
          <section key={type} className="group">
            <h2>
              {type}
              <span className="count">{headlines.length}</span>
            </h2>
            <ul>
              {headlines.map((headline) => (
                <li key={headline} className="item">
                  <span className="mark">
                    <SealCheck size={15} weight="fill" />
                  </span>
                  <Stack size={15} weight="duotone" className="row-type" />
                  <span className="headline">{headline}</span>
                  <span className="aside path">facts/sample/note.md</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </Skeleton>
    </section>
  );
}

/** A note's title morphs between pages under this name (styles.css, view transitions). Ids start with a digit. */
export const titleTransition = (noteId: string) => ({ viewTransitionName: `n${noteId}` });

export function MarkIcon({ mark }: { readonly mark: Mark }) {
  const { icon: Glyph, label } = MARKS[mark];
  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={<span className="mark" role="img" aria-label={label} />}>
        <Glyph size={15} weight="fill" />
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Positioner sideOffset={6}>
          <Tooltip.Popup className="tip">{label}</Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

function Row({
  item,
  asks,
  index,
  hovered,
  onHover,
}: {
  readonly item: Item;
  readonly asks: ReadonlyArray<Question>;
  readonly index: number;
  readonly hovered: boolean;
  readonly onHover: (noteId: string | undefined) => void;
}) {
  const flagged = item.mark === "wrong" || item.mark === "conflict";
  const TypeIcon = typeIcon(item.type);
  const quiet = asks.length === 0 && !item.aside;
  return (
    <li
      className="item"
      data-mark={item.mark}
      data-superseded={item.superseded || undefined}
      style={{ "--i": Math.min(index, 12) }}
      onPointerEnter={() => onHover(item.noteId)}
    >
      {hovered && <motion.span layoutId="row-hover" className="row-hover" transition={SPRING} />}
      {item.superseded ? <span className="mark" /> : <MarkIcon mark={item.mark} />}
      {/* oxlint-disable-next-line react/static-components -- typeIcon picks from a fixed map, so it is the same component every render. */}
      <TypeIcon size={15} weight="duotone" className="row-type" aria-hidden />
      <Link
        to="/n/$noteId"
        params={{ noteId: item.noteId }}
        className="headline"
        style={titleTransition(item.noteId)}
      >
        {item.headline}
      </Link>
      {}
      {quiet ? (
        <span className="aside path" translate="no">
          {item.path}
        </span>
      ) : (
        <span className={flagged ? "aside warn" : "aside muted"}>
          {asks.length > 0 ? (
            <Link to="/questions" className="ask" title={asks.map((q) => q.text).join("\n")}>
              {plural(asks.length, "question", "questions")}
            </Link>
          ) : null}
          {asks.length > 0 && item.aside ? " · " : ""}
          {item.aside}
        </span>
      )}
    </li>
  );
}

function Group({
  type,
  items,
  asks,
}: {
  readonly type: string;
  readonly items: ReadonlyArray<Item>;
  readonly asks: ReadonlyMap<string, ReadonlyArray<Question>>;
}) {
  const [list] = useAutoAnimate<HTMLUListElement>(LIST);
  const [hovered, setHovered] = useState<string | undefined>(undefined);
  return (
    <section className="group">
      <h2>
        {typeLabel(type)}
        <span className="count">{items.length}</span>
        {type === "Profile" && (
          <span className="group-action">
            <CheckProfiles />
          </span>
        )}
      </h2>
      <ul ref={list} onPointerLeave={() => setHovered(undefined)}>
        {items.map((item, index) => (
          <Row
            key={item.noteId}
            item={item}
            asks={asks.get(item.noteId) ?? []}
            index={index}
            hovered={hovered === item.noteId}
            onHover={setHovered}
          />
        ))}
      </ul>
    </section>
  );
}

function nextStep(counts: ReturnType<typeof overviewOf>["counts"], questions: number) {
  if (counts.wrong > 0)
    return `${plural(counts.wrong, "value looks", "values look")} wrong. Worth a look first.`;
  if (counts.conflict > 0)
    return `${plural(counts.conflict, "note disagrees", "notes disagree")} with another.`;
  if (counts.unproven > 0) return `${plural(counts.unproven, "item isn't", "items aren't")} checked yet.`;
  if (questions > 0) return `Your Claude has ${plural(questions, "question", "questions")} for you.`;
  return "Everything here is checked. Nice.";
}

export function Overview() {
  const { client, manifest, status, schemaLoaded, proposals, files } = useRecord();
  const waiting = proposals?.length ?? 0;
  const plans = useWaitingPlans(status === "live");
  const approvals = Array.isArray(plans) ? plans.length : 0;
  if (!client) return status === "loading" ? <OverviewLoading /> : <p className="empty">No record yet.</p>;
  const now = Date.now();
  const health = overviewOf(client, manifest, now, proposals);
  const questions = questionsOf(client, manifest, now);
  const asks = Map.groupBy(questions, (q) => q.about ?? q.noteId);
  if (health.items.length === 0)
    return status === "live" ? (
      <div className="empty">
        {waiting > 0 ? (
          <>
            <Pip
              sticker="detective"
              say={`Nothing in your record yet, but ${plural(waiting, "proposal waits", "proposals wait")} for you.`}
            />
            <Link to="/proposals" className="stamp">
              See proposals
            </Link>
          </>
        ) : (
          <Pip
            sticker="coffee"
            say="Nothing in your record yet. Ask your Claude to file something, or add a file."
          />
        )}
        <Checklist items={health.items} files={files.length} />
      </div>
    ) : (
      <OverviewLoading />
    );
  const groups = Map.groupBy(health.items, (item) => item.type);
  const { counts } = health;
  return (
    <section className="overview">
      <header className="pane-head health">
        <h1>Your record</h1>
        <dl className="stats" data-tour="stats">
          {STATS.map((stat) => {
            const value = counts[stat.count];
            const tone = "tone" in stat && value > 0 ? stat.tone : undefined;
            const StatIcon = stat.icon;
            return (
              <div key={stat.label} className={tone}>
                <dt>
                  <StatIcon size={13} weight={tone ? "fill" : "regular"} aria-hidden />
                  {stat.label}
                </dt>
                <dd>
                  <NumberFlow value={value} />
                </dd>
              </div>
            );
          })}
        </dl>
        {(waiting > 0 || questions.length > 0 || approvals > 0) && (
          <p className="waiting">
            Waiting for you:
            {approvals > 0 && (
              <Link to="/approvals">
                <Fingerprint size={13} weight="fill" aria-hidden />
                {plural(approvals, "approval", "approvals")}
              </Link>
            )}
            {waiting > 0 && (
              <Link to="/proposals">
                <Tray size={13} weight="fill" aria-hidden />
                {plural(waiting, "proposal", "proposals")}
              </Link>
            )}
            {questions.length > 0 && (
              <Link to="/questions">
                <ChatCircleDots size={13} weight="fill" aria-hidden />
                {plural(questions.length, "question", "questions")}
              </Link>
            )}
          </p>
        )}
        {(status !== "live" || !schemaLoaded) && (
          <p className="warn small">
            This device's copy: the checks and your sensitive notes come in when you're online, and Review
            opens then.
          </p>
        )}
        <div className="health-actions">
          {}
          {status === "live" && schemaLoaded && reviewQueue(health.items).length > 0 && (
            <Link to="/review" className="stamp" data-tour="review">
              Review, worst first
            </Link>
          )}
          <Pip sticker="detective" size={44} say={nextStep(counts, questions.length)} />
        </div>
      </header>
      <Checklist items={health.items} files={files.length} />
      <Tooltip.Provider delay={450}>
        {[...groups].map(([type, items]) => (
          <Group key={type} type={type} items={items} asks={asks} />
        ))}
      </Tooltip.Provider>
    </section>
  );
}
