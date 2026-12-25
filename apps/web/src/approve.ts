import type { PlanItem } from "@kipi/core";
import { useEffect, useState, useSyncExternalStore } from "react";

import { passkey } from "./auth.ts";
import { ask, errorOf, jsonPost } from "./ask.ts";
import type { Waiting } from "./decode.ts";
import { stringField, waitingListOf } from "./decode.ts";
import { useLoad } from "./load.ts";
import { onWaiting } from "./record.ts";

const NO_ANSWER =
  "No passkey answered, so nothing was approved. If this device has none of your Kipi passkeys, add one on your account page.";

export async function sign(
  challenge: string,
): Promise<{ readonly challenge: string } | { readonly error: string }> {
  const checked = await passkey(challenge);
  return checked === true ? { challenge } : { error: checked || NO_ANSWER };
}

async function approve(planHash: string, plan: { items: ReadonlyArray<PlanItem> } | { approvalId: string }) {
  const signed = await sign(planHash);
  if ("error" in signed) return signed;
  const answer = await ask(
    "/api/approve",
    jsonPost({ ...plan, challenge: signed.challenge }),
    stringField("approvalId"),
  );
  if (answer.kind === "offline") return { error: "You're offline, so nothing was approved." };
  if (answer.kind === "refused") return { error: errorOf(answer, "Your passkey's answer didn't check out.") };
  return { approvalId: answer.value };
}

export const approvePlan = (planHash: string, items: ReadonlyArray<PlanItem>) => approve(planHash, { items });

export type { Waiting } from "./decode.ts";

type Plans = Array<Waiting> | "error" | undefined;

// The bar and the page under it ask for the same list, so one copy of it serves them both.
let plans: Plans;
let asked = 0;
let answered = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export async function loadPlans(): Promise<void> {
  const mine = ++asked;
  const answer = await ask("/api/approvals", undefined, waitingListOf);
  if (mine < asked) return;
  answered = mine;
  plans = answer.kind === "ok" ? answer.value : "error";
  for (const listener of listeners) listener();
}
onWaiting(() => void loadPlans());

/** Every plan waiting for the person's passkey. Asked for again when the record says so, or the tab is looked at. */
export function useWaitingPlans(enabled: boolean): Plans {
  useEffect(() => {
    if (!enabled) return;
    const load = () => {
      if (document.visibilityState === "visible" && asked === answered) void loadPlans();
    };
    load();
    document.addEventListener("visibilitychange", load);
    return () => document.removeEventListener("visibilitychange", load);
  }, [enabled]);
  const now = useSyncExternalStore(
    subscribe,
    () => plans,
    () => undefined,
  );
  return enabled ? now : undefined;
}

/** One plan, from the link an agent gave, or every plan. */
export function usePlans(enabled: boolean, approvalId?: string): Plans {
  const all = useWaitingPlans(enabled);
  const one = usePlan(enabled && approvalId !== undefined, approvalId ?? "");
  return approvalId === undefined ? all : one;
}

function usePlan(enabled: boolean, approvalId: string): Plans {
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const shown = () => {
      if (document.visibilityState === "visible") setRefresh((n) => n + 1);
    };
    document.addEventListener("visibilitychange", shown);
    return () => document.removeEventListener("visibilitychange", shown);
  }, [enabled]);
  const query = `?${new URLSearchParams({ id: approvalId })}`;
  return useLoad(
    enabled ? `${query}:${refresh}` : undefined,
    async (signal) => {
      const answer = await ask(`/api/approvals${query}`, { signal }, waitingListOf);
      return answer.kind === "ok" ? answer.value : ("error" as const);
    },
    enabled ? query : undefined,
  );
}

export async function approveWaiting(plan: Pick<Waiting, "approvalId" | "planHash">) {
  const approved = await approve(plan.planHash, { approvalId: plan.approvalId });
  void loadPlans();
  return approved;
}

export async function declineWaiting(approvalId: string): Promise<{ readonly error: string } | undefined> {
  const answer = await ask("/api/approvals/decline", jsonPost({ approvalId }));
  if (answer.kind === "offline") return { error: "You're offline, so nothing was rejected." };
  void loadPlans();
  if (answer.kind === "refused") return { error: errorOf(answer, "That didn't work.") };
  return undefined;
}
