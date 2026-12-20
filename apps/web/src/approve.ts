import type { PlanItem } from "@kipi/core";
import { useEffect, useState } from "react";

import { passkey } from "./auth.ts";
import { api } from "./record.ts";

const NO_ANSWER =
  "No passkey answered, so nothing was approved. If this device has none of your Kipi passkeys, add one on your account page.";

export async function sign(
  challenge: string,
): Promise<{ readonly challenge: string } | { readonly error: string }> {
  const checked = await passkey(challenge);
  return checked === true ? { challenge } : { error: checked || NO_ANSWER };
}

export async function approvePlan(
  planHash: string,
  items: ReadonlyArray<PlanItem>,
): Promise<{ readonly approvalId: string } | { readonly error: string }> {
  const signed = await sign(planHash);
  if ("error" in signed) return signed;
  const res = await api("/api/approve", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ items, challenge: signed.challenge }),
  }).catch(() => undefined);
  const body = await res?.json().catch(() => ({}));
  if (!res) return { error: "You're offline, so nothing was approved." };
  if (!res.ok || typeof body?.approvalId !== "string")
    return { error: body?.error ?? "Your passkey's answer didn't check out." };
  return { approvalId: body.approvalId };
}

export interface Waiting {
  readonly approvalId: string;
  readonly planHash: string;
  readonly items: ReadonlyArray<PlanItem>;
  readonly from: string;
  readonly by: "site" | "laptop" | "agent";
  readonly at: number;
  readonly stale: boolean;
}

export async function waitingPlans(approvalId?: string): Promise<ReadonlyArray<Waiting> | undefined> {
  const query = approvalId === undefined ? "" : `?${new URLSearchParams({ id: approvalId })}`;
  const res = await api(`/api/approvals${query}`).catch(() => undefined);
  const body = res?.ok ? await res.json().catch(() => undefined) : undefined;
  return Array.isArray(body?.approvals) ? body.approvals : undefined;
}

export function useWaitingPlans(enabled: boolean, approvalId?: string) {
  const [plans, setPlans] = useState<ReadonlyArray<Waiting> | "error">();
  useEffect(() => {
    if (!enabled) {
      setPlans(undefined);
      return;
    }
    let current = true;
    const ask = () => void waitingPlans(approvalId).then((list) => current && setPlans(list ?? "error"));
    const shown = () => document.visibilityState === "visible" && ask();
    ask();
    document.addEventListener("visibilitychange", shown);
    return () => {
      current = false;
      document.removeEventListener("visibilitychange", shown);
    };
  }, [enabled, approvalId]);
  return enabled ? plans : undefined;
}

export async function approveWaiting(
  plan: Pick<Waiting, "approvalId" | "planHash">,
): Promise<{ readonly approvalId: string } | { readonly error: string }> {
  const signed = await sign(plan.planHash);
  if ("error" in signed) return signed;
  const res = await api("/api/approve", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ approvalId: plan.approvalId, challenge: signed.challenge }),
  }).catch(() => undefined);
  const body = await res?.json().catch(() => ({}));
  if (!res) return { error: "You're offline, so nothing was approved." };
  if (!res.ok || typeof body?.approvalId !== "string")
    return { error: body?.error ?? "Your passkey's answer didn't check out." };
  return { approvalId: body.approvalId };
}

export async function declineWaiting(approvalId: string): Promise<{ readonly error: string } | undefined> {
  const res = await api("/api/approvals/decline", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ approvalId }),
  }).catch(() => undefined);
  if (!res) return { error: "You're offline, so nothing was rejected." };
  if (!res.ok) return { error: (await res.json().catch(() => ({})))?.error ?? "That didn't work." };
  return undefined;
}
