// Approvals on the site (contract §4): the person checks a passkey for exactly the change the record asked about (a
// plan's hash, a review's nonce or a challenge), and the request that follows names that change. The Worker lets
// that check through for that change once; its own record of the ceremony, never anything sent from here, says the
// passkey was checked.
import type { PlanItem } from "@brainiac/core";
import { useEffect, useState } from "react";

import { passkey } from "./auth.ts";
import { api } from "./record.ts";

// The device's prompt offers only the person's Brainiac passkeys, so on a device with none it can only be dismissed.
const NO_ANSWER =
  "No passkey answered, so nothing was approved. If this device has none of your Brainiac passkeys, add one on your account page.";

/**
 * Has the person check a passkey to approve `challenge`, the change a `needsApproval` answer named, and only it. What
 * comes back goes in the request that approves it.
 */
export async function sign(
  challenge: string,
): Promise<{ readonly challenge: string } | { readonly error: string }> {
  const checked = await passkey(challenge);
  return checked === true ? { challenge } : { error: checked || NO_ANSWER };
}

/** Signs the plan a `needsApproval` result named and has the record keep the approval for the change to cite. */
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

/** A plan waiting for the person's passkey, as the record keeps it (`GET /api/approvals`). */
export interface Waiting {
  readonly approvalId: string;
  readonly planHash: string;
  readonly items: ReadonlyArray<PlanItem>;
  /** Who asked, in the person's words. */
  readonly from: string;
  /** What asked: a tab or a laptop resends on its own once signed; an agent waits to be told. */
  readonly by: "site" | "laptop" | "agent";
  readonly at: number;
  /** A note in it changed since, so it can't land as signed. */
  readonly stale: boolean;
}

/**
 * The plans waiting for the person (or just the one `approvalId` names), or undefined offline: they load only from
 * the record, never a cache.
 */
export async function waitingPlans(approvalId?: string): Promise<ReadonlyArray<Waiting> | undefined> {
  const query = approvalId === undefined ? "" : `?${new URLSearchParams({ id: approvalId })}`;
  const res = await api(`/api/approvals${query}`).catch(() => undefined);
  const body = res?.ok ? await res.json().catch(() => undefined) : undefined;
  return Array.isArray(body?.approvals) ? body.approvals : undefined;
}

/**
 * The waiting plans while `enabled`, asked again whenever the tab comes back into view: nothing pushes them, so a
 * plan decided in another tab or on the phone leaves this one the next time the person looks at it.
 */
export function useWaitingPlans(enabled: boolean, approvalId?: string) {
  const [plans, setPlans] = useState<ReadonlyArray<Waiting> | "offline">();
  useEffect(() => {
    if (!enabled) {
      setPlans(undefined);
      return;
    }
    let current = true;
    const ask = () => void waitingPlans(approvalId).then((list) => current && setPlans(list ?? "offline"));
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

/**
 * Signs a plan the record kept for an agent's or another device's change. The challenge is its hash as the record
 * listed it, and the record checks the signature against its own copy of the plan, by id.
 */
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

/** Turns a waiting plan down: nothing changes, and whoever asked has to ask again. */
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
