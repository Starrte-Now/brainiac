import { useSyncExternalStore } from "react";

import { remembered } from "./record.ts";

/** The getting-started steps, in the order the checklist shows them. */
const STEPS = [
  { id: "tour", title: "Take the 30-second tour", tag: "30s" },
  { id: "connect", title: "Connect your Claude" },
  { id: "add", title: "Put something in your record" },
  { id: "check", title: "Check one fact" },
] as const;
export type StepId = (typeof STEPS)[number]["id"];

/** What this device remembers about the person's onboarding. */
export interface Saved {
  readonly tour?: "done" | "skipped";
  readonly hidden?: boolean;
  readonly dismissed?: boolean;
  /** Steps the person ticked themselves: the site can't see their connections. */
  readonly ticked: readonly StepId[];
}

/** Steps the site can't see happen, so only the person's own tick marks them done. */
const TICKABLE: ReadonlySet<StepId> = new Set(["connect"]);

/**
 * Each step and whether it's done, from true sources only: the record's own items, files and checks, the tour as
 * finished on this device, and the person's ticks for what the site can't see.
 */
export function stepsOf({
  items,
  files,
  checked,
  saved,
}: {
  readonly items: number;
  readonly files: number;
  readonly checked: number;
  readonly saved: Saved;
}) {
  const done: Record<StepId, boolean> = {
    tour: saved.tour === "done",
    connect: saved.ticked.includes("connect"),
    add: items > 0 || files > 0,
    check: checked > 0,
  };
  return STEPS.map((step) => ({ ...step, done: done[step.id], tickable: TICKABLE.has(step.id) }));
}
export type Step = ReturnType<typeof stepsOf>[number];

const EMPTY: Saved = { ticked: [] };
const keyOf = (user: string | undefined) => `brainiac:onboarding:${user ?? ""}`;
// Where it lives when localStorage throws (private windows, blocked storage): this visit only.
const memory = new Map<string, string>();
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};

// A write that threw wins: localStorage may still hold the older value (quota, blocked storage).
function readRaw(key: string) {
  if (memory.has(key)) return memory.get(key);
  try {
    return localStorage.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

const parse = (raw: string | undefined): Saved => {
  if (!raw) return EMPTY;
  try {
    const data: unknown = JSON.parse(raw);
    if (typeof data !== "object" || data === null) return EMPTY;
    const { tour, hidden, dismissed, ticked } = data as Record<string, unknown>;
    return {
      ...(tour === "done" || tour === "skipped" ? { tour } : {}),
      hidden: hidden === true,
      dismissed: dismissed === true,
      ticked: Array.isArray(ticked) ? [...TICKABLE].filter((id) => ticked.includes(id)) : [],
    };
  } catch {
    return EMPTY;
  }
};

// useSyncExternalStore needs the same object back while nothing changed.
let last: { key: string; raw: string | undefined; saved: Saved } | undefined;
/** This device's onboarding for `user` (the signed-in account by default). */
export function savedFor(user = remembered()): Saved {
  const key = keyOf(user);
  const raw = readRaw(key);
  if (last?.key !== key || last.raw !== raw) last = { key, raw, saved: parse(raw) };
  return last.saved;
}

export function save(change: (saved: Saved) => Saved, user = remembered()) {
  const key = keyOf(user);
  const raw = JSON.stringify(change(savedFor(user)));
  try {
    localStorage.setItem(key, raw);
    memory.delete(key);
  } catch {
    // Kept in memory for this visit; it just isn't remembered.
    memory.set(key, raw);
  }
  changed();
}

/** Ticks or unticks a step the person marks themselves. */
export const tick = (id: StepId, on: boolean, user = remembered()) =>
  save(
    (saved) => ({ ...saved, ticked: [...saved.ticked.filter((t) => t !== id), ...(on ? [id] : [])] }),
    user,
  );

/** This visit only: whether the tour is showing, and which checklist row is open (`undefined`: the next to do). */
interface Live {
  readonly tour: "intro" | "run" | undefined;
  readonly row: StepId | null | undefined;
  /** The first-visit offer was made this visit. */
  readonly offered: boolean;
}
let live: Live = { tour: undefined, row: undefined, offered: false };
export const setLive = (change: Partial<Live>) => {
  live = { ...live, ...change };
  changed();
};
export const startTour = () => setLive({ tour: "run", offered: true });
/** Whether the tour is showing; it is modal, so other shortcuts wait. */
export const tourOpen = () => live.tour !== undefined;

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
/** The signed-in person's onboarding on this device, and this visit's tour and open row. */
export function useOnboarding() {
  const saved = useSyncExternalStore(subscribe, savedFor, () => EMPTY);
  return {
    saved,
    ...useSyncExternalStore(
      subscribe,
      () => live,
      () => live,
    ),
  };
}
