import { expect, it } from "vite-plus/test";

import { cliToken, mcpToken, seed, signInLink } from "./dev-auth.ts";
import type { Send } from "./dev-auth.ts";
import { findStage, row, rows, setUp, stageLabel, timed, untilIndexed } from "./latency.ts";
import type { Step, Wait } from "./latency.ts";
import { CloudflareError } from "./logs.ts";

/** A server whose record and network each take what they are told to, on a clock only they move. */
function clocked({
  record,
  network,
  ok = true,
  says = true,
}: {
  record: number;
  network: number;
  ok?: boolean;
  says?: boolean;
}) {
  let at = 0;
  const send = async () => {
    at += record + network;
    return new Response(`data: ${JSON.stringify({ result: { isError: !ok } })}\n`, {
      headers: says ? { "server-timing": `record;dur=${record}` } : {},
    });
  };
  return timed([{ send }], () => at);
}
const cells = (waits: ReadonlyArray<Wait>) =>
  row("x", waits)
    .split("|")
    .slice(2, -1)
    .map((cell) => cell.trim());

it("puts a slow record in the record's time, and a slow network in the rest", async () => {
  expect(cells([await clocked({ record: 40, network: 10 })])).toEqual([
    "1",
    "0",
    "50",
    "too few",
    "40",
    "too few",
    "10",
    "too few",
  ]);
  expect(cells([await clocked({ record: 900, network: 10 })])).toEqual([
    "1",
    "0",
    "910",
    "too few",
    "900",
    "too few",
    "10",
    "too few",
  ]);
  expect(cells([await clocked({ record: 40, network: 700 })])).toEqual([
    "1",
    "0",
    "740",
    "too few",
    "40",
    "too few",
    "700",
    "too few",
  ]);
});

it("counts what failed, and says when the server didn't give its time", async () => {
  const failed = await timed([
    {
      send: async () => {
        throw new Error("offline");
      },
    },
  ]);
  const refused = await clocked({ record: 1, network: 1, ok: false });
  const silent = await clocked({ record: 40, network: 10, says: false });
  expect(cells([failed, refused, silent])).toEqual([
    "1",
    "2",
    "50",
    "too few",
    "- (known for 0)",
    "too few",
    "-",
    "too few",
  ]);
});

it("gives a p95 only when there are enough to have one", () => {
  const waits = Array.from({ length: 20 }, (_, i) => ({ totalMs: i + 1, recordMs: 1, ok: true }));
  expect(cells(waits)[3]).toBe("19");
  expect(cells(waits.slice(1))[3]).toBe("too few");
});

it("adds up the record's time over a save and its read, and fails when a first step did", async () => {
  let at = 0;
  const step = (record: number, status = 200) => ({
    send: async () => {
      at += record + 10;
      return new Response(JSON.stringify({ result: {} }), {
        status,
        headers: { "server-timing": `record;dur=${record}` },
      });
    },
  });
  expect(await timed([step(900), step(10)], () => at)).toEqual({ totalMs: 930, recordMs: 910, ok: true });
  expect((await timed([step(1, 500), step(10)], () => at)).ok).toBe(false);
});

/** What `get` answers. */
const reads = (answer: object) => ({
  send: async () =>
    new Response(JSON.stringify({ result: { content: [{ type: "text", text: JSON.stringify(answer) }] } })),
  has: "Wait 1",
});

const note = (title: string) => ({ notes: [{ path: "notes/wait-1.md", fields: { title } }], missing: [] });

it("fails a read that came back without the note, however fast", async () => {
  expect((await timed([reads(note("Wait 1"))])).ok).toBe(true);
  expect((await timed([reads(note("Wait 10"))])).ok).toBe(false);
  expect((await timed([reads({ notes: [], missing: ["notes/wait-1.md"] })])).ok).toBe(false);
  const left = [{ path: "notes/wait-1.md", title: "Wait 1" }];
  expect((await timed([reads({ hits: [], unindexed: { failed: left, pending: 0 } })])).ok).toBe(false);
  expect((await timed([reads({ notes: [], omitted: left })])).ok).toBe(false);
  expect((await timed([reads({ hits: left })])).ok).toBe(true);
});

it("says how the answer searched, so keyword answers aren't averaged with full ones", async () => {
  expect((await timed([reads({ mode: "keyword", notes: [] })])).mode).toBe("keyword");
  expect((await timed([reads({ mode: "hybrid", notes: [] })])).mode).toBe("hybrid");
  expect((await timed([reads(note("Wait 1"))])).mode).toBeUndefined();
});

const searched = (mode?: string): Wait => ({
  totalMs: 1,
  recordMs: 1,
  ok: mode !== undefined,
  ...(mode && { mode }),
});
const names = (waits: ReadonlyArray<Wait>) =>
  rows("ask", waits).map((each) => each.split("|").slice(1, 4).join("").trim().replaceAll(/\s+/g, " "));

it("gives each way of searching its own row, and the calls that got no answer theirs", () => {
  const four = [searched("hybrid"), searched("keyword"), searched("hybrid"), searched()];
  expect(names(four)).toEqual(["ask, hybrid 2 0", "ask, keyword 1 0", "ask, no answer 0 1"]);
  expect(names([searched(), searched()])).toEqual(["ask 0 2"]);
});

const said = (body: string, status = 200) => ({ send: async () => new Response(body, { status }) });
const why = async (step: Step) => (await timed([step])).why;

it("says why a call failed in its own words, with nothing the server said", async () => {
  const refused = JSON.stringify({ result: { isError: true, content: [{ text: "Passport P123" }] } });
  expect(await why(said(refused))).toBe("refused");
  expect(await why(said("<html>Passport P123", 503))).toBe("HTTP 503");
  expect(await why(said(JSON.stringify({ error: { message: "Passport P123" } })))).toBe("not a result");
  expect(await why(said("<html>Passport P123"))).toBe("not JSON");
  expect(await why(reads(note("Wait 2")))).toBe("without its note");
  expect(await why(reads(note("Wait 1")))).toBeUndefined();
});

it.each(["prod", "PROD", "Prod"])("never signs in to a test account on %s", async (stage) => {
  await expect(signInLink(stage)).rejects.toThrow("Prod has no dev sign-in");
});

const answering = (body: string, status: number) => async () => new Response(body, { status });
const AS = ["https://kipi.test", "token", "test"] as const;

it.each([
  [409, '{"note":"Passport P123, answered 789"}', (send: Send) => seed(...AS, send)],
  [200, '{"note":"Passport P123, answered 789"}', (send: Send) => seed(...AS, send)],
  [409, '{"note":"Passport P123, answered 789"}', (send: Send) => mcpToken(...AS, {}, send)],
  [500, "<html>Passport P123", (send: Send) => cliToken(...AS, send)],
])(
  "says which step of setting up failed and its status, %i, and nothing the server said",
  async (status, body, run) => {
    const failed = setUp<unknown>("the step", run, { send: answering(body, status) });
    await expect(failed).rejects.toThrow(
      new Error(`Setting up the test account failed at the step, HTTP ${status}.`),
    );
  },
);

it("cancels a step of setting up that takes too long, and makes no more of its requests", async () => {
  const asked: Array<string> = [];
  const late = new AbortController();
  let cancelled: boolean | undefined;
  const step = setUp("the step", (send) => cliToken(...AS, send), {
    signal: late.signal,
    send: async (url, { signal }) => {
      asked.push(new URL(url).pathname);
      late.abort();
      cancelled = signal?.aborted;
      // It answers all the same, once the time is up.
      return new Response("", { headers: { "set-cookie": "session=1" } });
    },
  });
  await expect(step).rejects.toThrow("failed at the step, no answer in time.");
  expect(cancelled).toBe(true);
  expect(asked).toEqual(["/dev/sign-in"]);
});

it("counts a step late by the clock, though its timer hasn't fired yet", async () => {
  const asked: Array<string> = [];
  let at = 0;
  const step = setUp("the step", (send) => cliToken(...AS, send), {
    now: () => at,
    send: async (url) => {
      asked.push(new URL(url).pathname);
      at = 60_000;
      return new Response("", { headers: { "set-cookie": "session=1" } });
    },
  });
  await expect(step).rejects.toThrow("failed at the step, no answer in time.");
  expect(asked).toEqual(["/dev/sign-in"]);
});

it("stops the clock when the answer is in, before reading what it says", async () => {
  let at = 0;
  const res = new Response('{"result":{}}');
  Object.defineProperty(res, "ok", {
    get: () => {
      at += 100;
      return true;
    },
  });
  expect((await timed([{ send: async () => res }], () => at)).totalMs).toBe(0);
  expect(at).toBe(100);
});

const searches = (said: object) => () => reads(said).send();
const offline = () => Promise.reject(new Error("offline"));

/** Waits for the index on a clock that only its own waits move. */
async function indexedAfter(search: () => Promise<Response>) {
  let at = 0;
  const waits: Array<number> = [];
  const wait = async (ms: number) => {
    at += ms;
    waits.push(ms);
  };
  return { said: await untilIndexed(search, { ms: 2500, now: () => at, wait }), waits };
}

it("says whether the notes were indexed only when a search said so, and stops when its time is up", async () => {
  const waiting = searches({ mode: "keyword", unindexed: { pending: 5 } });
  expect(await indexedAfter(searches({ mode: "keyword" }))).toEqual({ said: "all indexed", waits: [] });
  expect(await indexedAfter(waiting)).toEqual({ said: "not all indexed", waits: [1000, 1000, 500] });
  expect((await indexedAfter(offline)).said).toBe("indexed or not, no search could say");
});

const recordMsFrom = async (header: string) => {
  const send = async () => new Response('{"result":{}}', { headers: { "server-timing": header } });
  return (await timed([{ send }])).recordMs;
};

it("takes only the record's own time from the header", async () => {
  expect(await recordMsFrom("cache;dur=2, record;dur=9")).toBe(9);
  expect(await recordMsFrom("other-record;dur=9")).toBeUndefined();
  expect(await recordMsFrom("record;dur=9x")).toBeUndefined();
  expect(await recordMsFrom('proxy;desc="foo, record;dur=9, bar"')).toBeUndefined();
  expect(await recordMsFrom('proxy;desc="a, b", record;dur=9')).toBe(9);
});

it.each([
  [
    "https://api.cloudflare.com/client/v4/accounts/abc123/workers/subdomain can't be routed",
    " (Cloudflare answered HTTP 404)",
  ],
  ["account abc123 is not yours", " (Cloudflare answered HTTP 404)"],
])("says a stage can't be found without repeating what Cloudflare said: %s", async (message, status) => {
  const found = findStage("pr-1", () => Promise.reject(new CloudflareError(404, message)));
  await expect(found).rejects.toThrow(
    new Error(`Couldn't find that stage${status}. \`vp run doctor --stage <stage>\` says why.`),
  );
});

it("says no more when something else fails, and still says why prod is refused", async () => {
  const found = findStage("pr-1", () => Promise.reject(new Error("account abc123")));
  await expect(found).rejects.toThrow(
    new Error("Couldn't find that stage. `vp run doctor --stage <stage>` says why."),
  );
  await expect(findStage("PROD")).rejects.toThrow("Prod has no dev sign-in");
});

it("names a shared stage in the report, and never a person's own", () => {
  expect(["standalone", "local", "pr-12"].map(stageLabel)).toEqual(["standalone", "local", "pr-12"]);
  expect(["live_nadia", "dev_nadia", "pr-12-nadia"].map(stageLabel)).toEqual(
    Array.from({ length: 3 }, () => "a personal stage"),
  );
});
