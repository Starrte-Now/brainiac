#!/usr/bin/env node
import * as S from "effect/Schema";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { name as resourceName } from "../infra/names.ts";

const ROOT = join(import.meta.dirname, "..");

export interface RequestLog {
  time: number;
  ray: string;
  method: string;
  url: string;
  status: number | undefined;
  outcome: string;
  lines: Array<string>;
  errored: boolean;
}

export const failed = (r: RequestLog) => r.errored || r.outcome !== "ok" || (r.status ?? 0) >= 500;

const StoredEvent = S.Struct({
  timestamp: S.optionalKey(S.Finite),
  $metadata: S.optionalKey(
    S.Struct({
      id: S.optionalKey(S.String),
      requestId: S.optionalKey(S.String),
      rayId: S.optionalKey(S.String),
      level: S.optionalKey(S.String),
      message: S.optionalKey(S.String),
      error: S.optionalKey(S.String),
      statusCode: S.optionalKey(S.Finite),
    }),
  ),
  $workers: S.optionalKey(
    S.Struct({
      requestId: S.optionalKey(S.String),
      outcome: S.optionalKey(S.String),
      event: S.optionalKey(
        S.NullOr(
          S.Struct({
            request: S.optionalKey(
              S.Struct({ method: S.optionalKey(S.String), url: S.optionalKey(S.String) }),
            ),
            response: S.optionalKey(S.Struct({ status: S.optionalKey(S.Finite) })),
          }),
        ),
      ),
    }),
  ),
});
export type StoredEvent = typeof StoredEvent.Type;

export function requestsFromEvents(events: ReadonlyArray<StoredEvent>): Array<RequestLog> {
  const byRequest = new Map<string, RequestLog>();
  for (const e of events) {
    const meta = e.$metadata ?? {};
    const workers = e.$workers ?? {};
    const id = meta.requestId ?? workers.requestId ?? meta.rayId ?? String(e.timestamp);
    const r = byRequest.get(id) ?? {
      time: e.timestamp ?? 0,
      ray: "",
      method: "",
      url: "",
      status: undefined,
      outcome: "ok",
      lines: [],
      errored: false,
    };
    byRequest.set(id, r);
    r.time = Math.min(r.time, e.timestamp ?? r.time);
    r.ray ||= meta.rayId ?? "";
    r.method ||= workers.event?.request?.method ?? "";
    r.url ||= workers.event?.request?.url ?? "";
    r.status ??= workers.event?.response?.status ?? meta.statusCode;
    if (workers.outcome && workers.outcome !== "ok") r.outcome = workers.outcome;
    const isError = meta.level === "error" || Boolean(meta.error);
    r.errored ||= isError;
    const text = meta.error ?? meta.message;
    if (text && !(workers.event?.request && text.includes(r.url)))
      r.lines.push(`${meta.level ?? "log"}: ${text}`);
  }
  return [...byRequest.values()].toSorted((a, b) => a.time - b.time);
}

const TailEvent = S.Struct({
  eventTimestamp: S.optionalKey(S.Finite),
  outcome: S.String,
  event: S.optionalKey(
    S.NullOr(
      S.Struct({
        request: S.optionalKey(
          S.Struct({ method: S.String, url: S.String, headers: S.optionalKey(S.Record(S.String, S.String)) }),
        ),
        response: S.optionalKey(S.Struct({ status: S.Finite })),
      }),
    ),
  ),
  logs: S.Array(S.Struct({ level: S.String, message: S.Array(S.Json) })),
  exceptions: S.Array(S.Struct({ name: S.String, message: S.String, stack: S.optionalKey(S.String) })),
});
export type TailEvent = typeof TailEvent.Type;

export const requestFromTail = (t: TailEvent): RequestLog => ({
  time: t.eventTimestamp ?? Date.now(),
  // cf-ray is `<id>-<colo>`; Workers Logs and the site's ref use the id alone.
  ray: t.event?.request?.headers?.["cf-ray"]?.split("-")[0] ?? "",
  method: t.event?.request?.method ?? "",
  url: t.event?.request?.url ?? "",
  status: t.event?.response?.status,
  outcome: t.outcome,
  lines: [
    ...t.logs.map(
      (l) => `${l.level}: ${l.message.map((m) => (typeof m === "string" ? m : JSON.stringify(m))).join(" ")}`,
    ),
    ...t.exceptions.map((x) => `exception: ${x.name}: ${x.message}${x.stack ? `\n${x.stack}` : ""}`),
  ],
  errored: t.exceptions.length > 0 || t.logs.some((l) => l.level === "error"),
});

export const format = (r: RequestLog) => {
  const path = URL.canParse(r.url) ? new URL(r.url).pathname : r.url;
  const head = `${new Date(r.time).toISOString()}  ${r.method} ${path}  ${r.status ?? "-"}  ${r.outcome}  ray ${r.ray || "-"}`;
  return [head, ...r.lines.map((line) => `    ${line.replaceAll("\n", "\n    ")}`)].join("\n");
};

export function sinceMs(value: string): number {
  const match = /^(\d+)([mhd])$/.exec(value);
  if (!match) throw new Error(`--since takes a number and m, h or d, like 30m or 2d; got "${value}".`);
  return Number(match[1]) * (match[2] === "m" ? 60_000 : match[2] === "h" ? 3_600_000 : 86_400_000);
}

export function secret(name: string, config: string): string | undefined {
  if (process.env[name]) return process.env[name];
  const out = spawnSync(
    "doppler",
    ["secrets", "get", name, "--plain", "--project", "keepkipi", "--config", config],
    { cwd: ROOT, encoding: "utf8" },
  );
  return out.status === 0 ? out.stdout.trim() || undefined : undefined;
}

export const dopplerConfig = (stage: string) => (stage === "prod" ? "prd" : "dev");

export const workerName = (stage: string) => resourceName(stage, "worker");

/** What Cloudflare refused. Its message can quote the address it was asked for, with the account in it. */
export class CloudflareError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function cloudflare(path: string, token: string, init: RequestInit = {}) {
  const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  });
  const body = S.decodeUnknownSync(
    S.Struct({
      success: S.Boolean,
      errors: S.optionalKey(S.Array(S.Struct({ message: S.String }))),
      result: S.optionalKey(S.Json),
    }),
  )(await res.json());
  if (!body.success) {
    const message = body.errors?.map((e) => e.message).join("; ") ?? res.statusText;
    throw new CloudflareError(
      res.status,
      res.status === 403
        ? `Cloudflare refused (${message}). Stored logs need Workers Observability Read and --tail ` +
            "needs Workers Tail Read; see CLOUDFLARE_LOGS_TOKEN in infra/README.md."
        : `Cloudflare API: ${message}`,
    );
  }
  return body.result;
}

/** The most events one Workers Logs query returns. */
const LIMIT = 2000;
const MAX_PAGES = 50;

export async function allEvents(
  query: (offset: string | undefined) => Promise<ReadonlyArray<StoredEvent>>,
  limit = LIMIT,
): Promise<{ events: Array<StoredEvent>; complete: boolean }> {
  const events: Array<StoredEvent> = [];
  let offset: string | undefined;
  for (let pages = 0; pages < MAX_PAGES; pages++) {
    const page = await query(offset);
    if ((page[0]?.timestamp ?? 0) > (events.at(-1)?.timestamp ?? Infinity)) break;
    // Workers Logs cursor ids repeat. Even one request can log several lines in the same millisecond.
    const boundary = events.at(-1)?.timestamp;
    const seen = new Set<string>();
    for (let i = events.length - 1; i >= 0 && events[i]?.timestamp === boundary; i--)
      seen.add(JSON.stringify(events[i]));
    for (const event of page)
      if (event.timestamp !== boundary || !seen.has(JSON.stringify(event))) events.push(event);
    if (page.length < limit) return { events, complete: true };
    offset = page.at(-1)?.$metadata?.id;
    if (!offset) break;
  }
  return { events, complete: false };
}

export async function stored(
  accountId: string,
  token: string,
  script: string,
  opts: { since: string; ray: string | undefined },
  limit = LIMIT,
) {
  const now = Date.now();
  const filters = [
    { key: "$workers.scriptName", operation: "eq", type: "string", value: script },
    ...(opts.ray ? [{ key: "$metadata.rayId", operation: "eq", type: "string", value: opts.ray }] : []),
  ];
  const from = now - sinceMs(opts.since);
  const query = async (offset: string | undefined) => {
    const result = S.decodeUnknownSync(
      S.Struct({
        events: S.optionalKey(S.Struct({ events: S.optionalKey(S.Array(StoredEvent)) })),
      }),
    )(
      await cloudflare(`/accounts/${accountId}/workers/observability/telemetry/query`, token, {
        method: "POST",
        body: JSON.stringify({
          queryId: "kipi-logs",
          view: "events",
          timeframe: { from, to: now },
          limit,
          ...(offset && { offset }),
          parameters: { filters },
        }),
      }),
    );
    return result.events?.events ?? [];
  };
  const { events, complete } = await allEvents(query, limit);
  if (!complete)
    console.warn(
      `Read only the newest ${events.length} events of the last ${opts.since}; older ones weren't read.`,
    );
  return requestsFromEvents(events);
}

async function tail(accountId: string, token: string, script: string, show: (r: RequestLog) => void) {
  const base = `/accounts/${accountId}/workers/scripts/${script}/tails`;
  const { id, url } = S.decodeUnknownSync(S.Struct({ id: S.String, url: S.String }))(
    await cloudflare(base, token, { method: "POST", body: "{}" }),
  );
  const close = () => cloudflare(`${base}/${id}`, token, { method: "DELETE" }).finally(() => process.exit(0));
  process.on("SIGINT", () => void close());
  const socket = new WebSocket(url, ["trace-v1"]);
  socket.addEventListener("open", () => console.error(`Tailing ${script}. Ctrl-C to stop.`));
  const decode = S.decodeUnknownSync(S.fromJsonString(TailEvent));
  async function receive(data: unknown) {
    if (typeof data !== "string" && !(data instanceof Blob) && !(data instanceof ArrayBuffer))
      throw new Error("Unexpected Workers Tail frame");
    show(requestFromTail(decode(typeof data === "string" ? data : await new Response(data).text())));
  }
  socket.addEventListener("message", (message) => {
    void receive(message.data).catch((error: unknown) => console.error("Invalid Workers Tail event", error));
  });
  socket.addEventListener("close", () => void close());
}

async function main() {
  const { values } = parseArgs({
    options: {
      stage: { type: "string" },
      since: { type: "string", default: "1h" },
      ray: { type: "string" },
      all: { type: "boolean", default: false },
      tail: { type: "boolean", default: false },
    },
  });
  if (!values.stage) throw new Error("Pass --stage, e.g. --stage prod or --stage pr-74.");
  const config = dopplerConfig(values.stage);
  const token = secret("CLOUDFLARE_LOGS_TOKEN", config) ?? secret("CLOUDFLARE_API_TOKEN", config);
  const accountId = secret("CLOUDFLARE_ACCOUNT_ID", config);
  if (!token || !accountId) {
    throw new Error(`Couldn't read Cloudflare secrets from Doppler config ${config}. Run \`vp run doctor\`.`);
  }
  const script = workerName(values.stage);
  const wanted = (r: RequestLog) => values.all || Boolean(values.ray) || failed(r);
  const show = (r: RequestLog) => {
    if (wanted(r) && (!values.ray || r.ray === values.ray)) console.log(format(r));
  };
  if (values.tail) await tail(accountId, token, script, show);
  else {
    const requests = (
      await stored(accountId, token, script, { since: values.since, ray: values.ray })
    ).filter(wanted);
    for (const r of requests) console.log(format(r));
    if (requests.length === 0)
      console.error(`No ${values.all ? "" : "failed "}requests in the last ${values.since}.`);
  }
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
