import { useSyncExternalStore } from "react";

import type { Activity } from "./decode.ts";
import { jsonObject } from "./decode.ts";
import { remembered } from "./record.ts";

const STEPS = [
  { id: "tour", title: "Take the 30-second tour", tag: "30s" },
  { id: "connect", title: "Connect an agent" },
  { id: "add", title: "Save one project" },
  { id: "check", title: "Check one fact" },
  { id: "reuse", title: "Ask in a fresh chat" },
] as const;
export type StepId = (typeof STEPS)[number]["id"];

export interface Saved {
  /** The guide was shown while the record was empty, so what is added after that doesn't put it away. */
  readonly begun?: boolean;
  readonly tour?: "done" | "skipped";
  readonly hidden?: boolean;
  readonly dismissed?: boolean;
  readonly confirmed?: string;
}

export type { Activity } from "./decode.ts";

export function stepsOf({
  saved,
  activity,
  checked,
}: {
  readonly saved: Saved;
  readonly activity?: Activity | undefined;
  readonly checked: boolean;
}) {
  const project = activity?.project;
  const revision = project && `${project.id}@${project.rev}`;
  const done: Record<StepId, boolean> = {
    tour: saved.tour === "done",
    connect: activity?.connected === true,
    add: !!project,
    check: !!project && checked,
    reuse: !!revision && checked && activity.connected && activity.observed && saved.confirmed === revision,
  };
  return STEPS.map((step) => ({ ...step, done: done[step.id], tickable: step.id === "reuse", revision }));
}
export type Step = ReturnType<typeof stepsOf>[number];

const EMPTY: Saved = {};
const keyOf = (user: string | undefined) => `kipi:onboarding:${user ?? ""}`;
const memory = new Map<string, string>();
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};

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
    const data = jsonObject(JSON.parse(raw));
    if (!data) return EMPTY;
    const { begun, tour, hidden, dismissed, confirmed } = data;
    return {
      begun: begun === true,
      ...((tour === "done" || tour === "skipped") && { tour }),
      hidden: hidden === true,
      dismissed: dismissed === true,
      ...(typeof confirmed === "string" && { confirmed }),
    };
  } catch {
    return EMPTY;
  }
};

// useSyncExternalStore needs the same object back while nothing changed.
let last: { key: string; raw: string | undefined; saved: Saved } | undefined;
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
    memory.set(key, raw);
  }
  changed();
}

export const reopenChecklist = () =>
  save((s) => ({ ...s, hidden: false, dismissed: false, tour: s.tour ?? "skipped" }));

interface Live {
  readonly tour: "intro" | "run" | undefined;
  readonly row: StepId | null | undefined;
}
let live: Live = { tour: undefined, row: undefined };
export const setLive = (change: Partial<Live>) => {
  live = { ...live, ...change };
  changed();
};
export const startTour = () => setLive({ tour: "run" });
export const tourOpen = () => live.tour !== undefined;

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    removeEventListener("storage", listener);
  };
};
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
