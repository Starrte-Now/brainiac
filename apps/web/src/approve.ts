import type { PlanItem } from "@kipi/core";
import { useEffect, useState } from "react";

import { passkey } from "./auth.ts";
import { ask, errorOf, jsonPost } from "./ask.ts";
import type { Waiting } from "./decode.ts";
import { stringField, waitingListOf } from "./decode.ts";
import { useLoad } from "./load.ts";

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

export function useWaitingPlans(enabled: boolean, approvalId?: string) {
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const shown = () => {
      if (document.visibilityState === "visible") setRefresh((n) => n + 1);
    };
    document.addEventListener("visibilitychange", shown);
    return () => document.removeEventListener("visibilitychange", shown);
  }, [enabled]);
  const query = approvalId === undefined ? "" : `?${new URLSearchParams({ id: approvalId })}`;
  return useLoad(
    enabled ? `${query}:${refresh}` : undefined,
    async (signal) => {
      const answer = await ask(`/api/approvals${query}`, { signal }, waitingListOf);
      return answer.kind === "ok" ? answer.value : ("error" as const);
    },
    enabled ? query : undefined,
  );
}

export const approveWaiting = (plan: Pick<Waiting, "approvalId" | "planHash">) =>
  approve(plan.planHash, { approvalId: plan.approvalId });

export async function declineWaiting(approvalId: string): Promise<{ readonly error: string } | undefined> {
  const answer = await ask("/api/approvals/decline", jsonPost({ approvalId }));
  if (answer.kind === "offline") return { error: "You're offline, so nothing was rejected." };
  if (answer.kind === "refused") return { error: errorOf(answer, "That didn't work.") };
  return undefined;
}
