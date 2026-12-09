import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { allEvents, failed, requestFromTail, requestsFromEvents, sinceMs, stored } from "./logs.ts";
import type { StoredEvent } from "./logs.ts";

const invocation = (requestId: string, status: number, timestamp: number) => ({
  timestamp,
  $metadata: {
    requestId,
    rayId: `ray-${requestId}`,
    message: `POST https://x.test/api/auth/a`,
    level: "info",
  },
  $workers: {
    requestId,
    outcome: "ok",
    event: { request: { method: "POST", url: "https://x.test/api/auth/a" }, response: { status } },
  },
});

describe("requestsFromEvents", () => {
  it("groups log lines under their request and counts a logged error as a failure even on a 200", () => {
    const requests = requestsFromEvents([
      invocation("b", 200, 20),
      invocation("a", 200, 10),
      {
        timestamp: 21,
        $metadata: { requestId: "b", level: "error", message: "send_email: destination not verified" },
      },
    ]);
    expect(requests.map((r) => [r.ray, failed(r)])).toEqual([
      ["ray-a", false],
      ["ray-b", true],
    ]);
    expect(requests[1]!.lines).toEqual(["error: send_email: destination not verified"]);
  });

  it("counts a 500 with no log lines as a failure", () => {
    const [request] = requestsFromEvents([invocation("a", 500, 1)]);
    expect(failed(request!)).toBe(true);
  });
});

// Workers Logs as the API answers: `limit` events a page, newest first, and with `offset` those after that event.
const api = (events: ReadonlyArray<StoredEvent>, limit: number) => {
  const newestFirst = events.toSorted((x, y) => y.timestamp! - x.timestamp!);
  const asked: Array<string | undefined> = [];
  const query = async (offset: string | undefined, size = limit) => {
    asked.push(offset);
    const after = offset ? newestFirst.findIndex((e) => e.$metadata?.id === offset) + 1 : 0;
    return newestFirst.slice(after, after + size);
  };
  return { asked, query };
};
const line = (requestId: string, timestamp: number): StoredEvent => ({
  timestamp,
  $metadata: {
    id: `${requestId}@${timestamp}`,
    requestId,
    level: "error",
    message: `failed at ${timestamp}`,
  },
});
const summary = (i: number): StoredEvent => {
  const event = invocation(`r${i}`, 200, 10 * i + 8);
  return { ...event, $metadata: { ...event.$metadata, id: `r${i}` } };
};

describe("stored", () => {
  afterEach(() => void vi.unstubAllGlobals());

  it("reads every page of a window, and groups a request whose lines land on two pages", async () => {
    // Nine requests of two events each, five events a page: r6's error line (72) ends page 1, newest first, and
    // its summary (68) starts page 2.
    const events = Array.from({ length: 9 }, (_, i) => [summary(i), line(`r${i}`, 10 * i + 12)]).flat();
    // The page size is the one `stored()` asks for, which the API would otherwise default.
    const { asked, query } = api(events, 2000);
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const { offset, limit } = JSON.parse(String(init.body)) as { offset?: string; limit?: number };
      return Response.json({ success: true, result: { events: { events: await query(offset, limit) } } });
    });

    const requests = await stored("account", "token", "worker", { since: "1h", ray: undefined }, 5);

    expect(asked).toEqual([undefined, "r6@72", "r4", "r1@22"]);
    expect(requests).toHaveLength(9);
    const r6 = requests.find((r) => r.ray === "ray-r6")!;
    expect([r6.status, r6.lines, failed(r6)]).toEqual([200, ["error: failed at 72"], true]);
  });
});

describe("allEvents", () => {
  it("stops at its page budget and says the read is short", async () => {
    const events = Array.from({ length: 200 }, (_, i) => line(`r${i}`, i));
    const { asked, query } = api(events, 2);
    const read = await allEvents(query, 2);
    expect([asked.length, read.events.length, read.complete]).toEqual([50, 100, false]);
  });

  it("stops short when a shared id sends the cursor back to newer events", async () => {
    // a (90) and d (60) share the id "x": the cursor at d resumes after a, so page 3 would start at 80 again.
    const events = [line("a", 90), line("b", 80), line("c", 70), line("d", 60), line("e", 50)];
    events[0]!.$metadata!.id = "x";
    events[3]!.$metadata!.id = "x";
    const { asked, query } = api(events, 2);
    const read = await allEvents(query, 2);
    expect(asked).toEqual([undefined, "b@80", "x"]);
    expect([read.events.map((e) => e.timestamp), read.complete]).toEqual([[90, 80, 70, 60], false]);
  });
});

describe("requestFromTail", () => {
  it("takes the ray id without its colo, so it matches the ref the site shows", () => {
    const request = requestFromTail({
      outcome: "exception",
      event: {
        request: { method: "GET", url: "https://x.test/", headers: { "cf-ray": "a5a78da64a6ff8fb-SIN" } },
      },
      logs: [],
      exceptions: [{ name: "Error", message: "boom" }],
    });
    expect(request.ray).toBe("a5a78da64a6ff8fb");
    expect(failed(request)).toBe(true);
  });
});

describe("sinceMs", () => {
  it("reads minutes, hours and days, and refuses anything else", () => {
    expect(sinceMs("30m")).toBe(1_800_000);
    expect(sinceMs("2d")).toBe(172_800_000);
    expect(() => sinceMs("1w")).toThrow(/--since/);
  });
});
