import { fromJson, toJson } from "./sql.ts";
import type { Json, Sql } from "./sql.ts";

const MB = 1024 * 1024;
const LIMITS = {
  free: { notes: 300, bytes: 200 * MB },
  pro: { notes: Number.POSITIVE_INFINITY, bytes: 10 * 1024 * MB },
} as const;

export interface PlanState {
  readonly plan: "free" | "pro";
  readonly until: number | null;
  readonly at: number;
}

export interface PlanView {
  readonly plan: "free" | "pro";
  readonly limits: { readonly notes: number; readonly bytes: number } | null;
  readonly notes: number;
  readonly bytes: number;
}

const read = (sql: Sql, key: string) =>
  sql.all<{ value: string }>("SELECT value FROM meta WHERE key = ?", key)[0]?.value;
const put = (sql: Sql, key: string, value: string) =>
  sql.all(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    key,
    value,
  );

function stored(sql: Sql): PlanState | undefined {
  const [row] = sql.all<{ value: Json<PlanState> }>("SELECT value FROM meta WHERE key = 'plan'");
  return row && fromJson(row.value);
}

function current(sql: Sql, now: number): "free" | "pro" {
  const state = stored(sql);
  return state?.plan === "pro" && (state.until === null || state.until > now) ? "pro" : "free";
}

export function setBilling(sql: Sql, on: boolean): void {
  if (on === (read(sql, "billing") === "on")) return;
  if (on) put(sql, "billing", "on");
  else sql.all("DELETE FROM meta WHERE key = 'billing'");
}

export function setPlan(sql: Sql, state: PlanState): boolean {
  const before = stored(sql);
  if (before && before.at > state.at) return false;
  put(sql, "plan", toJson(state));
  return true;
}

const countNotes = (sql: Sql) =>
  sql.all<{ n: number }>("SELECT count(*) AS n FROM notes WHERE deletedAt IS NULL")[0]?.n ?? 0;

const countBytes = (sql: Sql) =>
  sql.all<{ n: number }>("SELECT coalesce(sum(bytes), 0) AS n FROM files")[0]?.n ?? 0;

export function planOf(sql: Sql, now: number): PlanView {
  const plan = current(sql, now);
  return {
    plan,
    limits: read(sql, "billing") === "on" ? LIMITS[plan] : null,
    notes: countNotes(sql),
    bytes: countBytes(sql),
  };
}

export function overLimit(
  sql: Sql,
  now: number,
  more: { readonly notes?: number; readonly bytes?: number },
): string | undefined {
  if (read(sql, "billing") !== "on") return undefined;
  const plan = current(sql, now);
  const limits = LIMITS[plan];
  const upgrade = plan === "free" ? " Upgrade to Pro on your account page for more." : "";
  if (more.notes !== undefined) {
    const notes = countNotes(sql);
    if (notes + more.notes > limits.notes)
      return `Your ${plan} plan holds ${limits.notes} notes, and this record is full. Delete some, or make room another way.${upgrade}`;
  }
  if (more.bytes !== undefined && countBytes(sql) + more.bytes > limits.bytes)
    return `Your ${plan} plan holds ${Math.round(limits.bytes / MB)} MB of files, and this one doesn't fit. Every file the record keeps counts, deleted ones too.${upgrade}`;
  return undefined;
}
