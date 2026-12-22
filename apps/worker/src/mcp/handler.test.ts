import { expect, it } from "vite-plus/test";

import { serveMcp } from "./handler.ts";

const call = (tool: () => Promise<{ ok: true; value: object } | { ok: false; error: string }>) =>
  serveMcp(
    new Request("https://kipi.test/mcp", {
      method: "POST",
      headers: {
        authorization: "Bearer brd_test",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "search", arguments: { text: "my secret grade" } },
      }),
    }),
    { of: async () => ({ tool, authenticate: async () => null }), byId: () => undefined },
    { devUser: async () => "nadia" },
  );

it("says how long the record took as one number, with nothing of the question or the answer", async () => {
  const res = await call(async () => ({ ok: true, value: { hits: ["Passport P123"] } }));
  expect(res.headers.get("server-timing")).toMatch(/^record;dur=\d+$/);
  expect(await res.text()).toContain("Passport P123");
});

it("says it of a refusal too, so a failed call has a time", async () => {
  const res = await call(async () => ({ ok: false, error: "No such note." }));
  expect(res.headers.get("server-timing")).toMatch(/^record;dur=\d+$/);
  expect(await res.text()).toContain("No such note.");
});
