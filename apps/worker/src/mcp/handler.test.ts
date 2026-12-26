import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { type } from "arktype";
import { expect, it, onTestFinished, vi } from "vite-plus/test";

import { serveMcp } from "./handler.ts";
import type { TheirCompany } from "./companies.ts";
import type { Records, RecordStub } from "./handler.ts";

const Listed = type({
  result: { tools: type({ name: "string", "annotations?": { "readOnlyHint?": "boolean" } }).array() },
});
type Tool = RecordStub["tool"];
const found: Tool = async () => ({ ok: true, value: { hits: ["Passport P123"] } });
const search = (text: string, id = 1) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name: "search", arguments: { text } },
});
const records = (
  tool: Tool,
  agent: Awaited<ReturnType<RecordStub["agent"]>> = { error: "Not let in." },
  companies: ReadonlyArray<TheirCompany> = [],
): Records => ({
  of: async () => ({ tool, authenticate: async () => null, agent: async () => agent }),
  byId: () => undefined,
  ownerOf: async () => undefined,
  companiesOf: async () => companies,
});
const send = (
  body: BodyInit,
  tool: Tool = found,
  headers: Record<string, string> = {},
  from: Records = records(tool),
) => {
  const request = new Request("https://kipi.test/mcp", {
    method: "POST",
    headers: {
      authorization: "Bearer brd_test",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "kipi-timing": "1",
      ...headers,
    },
    body,
    ...(body instanceof ReadableStream && { duplex: "half" }),
  });
  return serveMcp(request, from, { devUser: async () => "nadia" });
};
const NEWEST = "2026-07-28";
const meta = {
  "io.modelcontextprotocol/protocolVersion": NEWEST,
  "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

it("says how long the record took as one number, with nothing of the question or the answer", async () => {
  const res = await send(JSON.stringify(search("my secret grade")));
  expect(res.headers.get("server-timing")).toMatch(/^record;dur=\d+$/);
  expect(await res.text()).toContain("Passport P123");
});

it("says it to a client on the newest protocol", async () => {
  const call = search("my secret grade");
  const res = await send(JSON.stringify({ ...call, params: { ...call.params, _meta: meta } }), found, {
    "mcp-protocol-version": NEWEST,
    "mcp-method": "tools/call",
    "mcp-name": "search",
  });
  expect(res.headers.get("server-timing")).toMatch(/^record;dur=\d+$/);
  expect(await res.text()).toContain("Passport P123");
});

it("says it of a refusal and of a tool that breaks, so a failed call has a time", async () => {
  const refused = await send(JSON.stringify(search("x")), async () => ({
    ok: false,
    error: "No such note.",
  }));
  expect(refused.headers.get("server-timing")).toMatch(/^record;dur=\d+$/);
  expect(await refused.text()).toContain("No such note.");
  const broken = await send(JSON.stringify(search("x")), async () => {
    throw new Error("the record is away");
  });
  expect(broken.headers.get("server-timing")).toMatch(/^record;dur=\d+$/);
  expect(await broken.text()).toContain("couldn't finish that call");
});

it("covers the slowest of several calls sent together", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: 1000 });
  onTestFinished(() => void vi.useRealTimers());
  const quick = Promise.withResolvers<void>();
  let n = 0;
  const res = await send(JSON.stringify([search("a", 1), search("b", 2)]), async () => {
    if (++n === 1) {
      quick.resolve();
      return { ok: true, value: { said: "the quick one" } };
    }
    await quick.promise;
    vi.setSystemTime(1080);
    return { ok: true, value: { said: "the slow one" } };
  });
  expect(res.headers.get("server-timing")).toBe("record;dur=80");
  const text = await res.text();
  expect(text).toContain("the quick one");
  expect(text).toContain("the slow one");
});

it("leaves out the time it takes to write the answer down", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: 1000 });
  onTestFinished(() => void vi.useRealTimers());
  const slowToWrite = {
    toJSON: () => {
      vi.setSystemTime(1095);
      return "written";
    },
  };
  const res = await send(JSON.stringify(search("a")), async () => {
    vi.setSystemTime(1010);
    return { ok: true, value: slowToWrite };
  });
  expect(await res.text()).toContain("written");
  expect(res.headers.get("server-timing")).toBe("record;dur=10");
});

it("gives a client that didn't ask each answer as it comes, with no time on it", async () => {
  const stalled = Promise.withResolvers<void>();
  let n = 0;
  const tool: Tool = async () => {
    if (++n === 2) await stalled.promise;
    return { ok: true, value: { said: `answer ${n}` } };
  };
  const res = await send(JSON.stringify([search("a", 1), search("b", 2)]), tool, { "kipi-timing": "0" });
  expect(res.headers.has("server-timing")).toBe(false);
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  expect((await reader.read()).value).toContain("answer");
  stalled.resolve();
  await reader.cancel();
});

it("stops reading a body over the size limit instead of taking all of it in", async () => {
  const [chunk, chunks] = [new Uint8Array(1024 * 1024).fill(120), 64];
  let sent = 0;
  const endless = new ReadableStream<Uint8Array>({
    pull(to) {
      if (sent++ < chunks) to.enqueue(chunk);
      else to.close();
    },
  });
  const res = await send(endless);
  expect(res.status).toBe(413);
  expect(res.headers.has("server-timing")).toBe(false);
  expect(sent).toBeLessThan(10);
});

it("answers a client that listens at once, and leaves its stream open", async () => {
  const listen = {
    jsonrpc: "2.0",
    id: 1,
    method: "subscriptions/listen",
    // The words that make a tool call, in a request that isn't one.
    params: { notifications: { toolsListChanged: true }, _meta: { ...meta, note: { method: "tools/call" } } },
  };
  const res = await send(JSON.stringify(listen), found, {
    "mcp-protocol-version": NEWEST,
    "mcp-method": "subscriptions/listen",
  });
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/event-stream");
  expect(res.headers.has("server-timing")).toBe(false);
  await res.body?.cancel();
});

it("passes on an answer with no body as it is", async () => {
  const res = await send(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
  expect(res.status).toBe(202);
  expect(res.body).toBeNull();
  expect(res.headers.has("server-timing")).toBe(false);
});

it("marks the tools that only read, which is what lets Claude Code run a turn's calls at once", async () => {
  const res = await send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
  const text = await res.text();
  const { result } = Listed.assert(JSON.parse(text.slice(text.indexOf("{"))));
  const reads = result.tools.filter(({ annotations }) => annotations?.readOnlyHint).map(({ name }) => name);
  expect(reads).toEqual(["describe", "query", "get", "search", "related", "ask", "draft", "photos"]);
  expect(result.tools.length).toBeGreaterThan(reads.length);
});

const HELD = {
  status: "needsApproval",
  approval_id: "a1",
  link: "https://kipi.test/approvals/a1",
  items: [{ path: "facts/education/bsc.md" }],
};
const APPLIED = { status: "applied", id: "n1", rev: 4 };
/** A record that holds one change until the person signs it, as `settle` does. */
const holding = () => {
  const sent: Array<unknown> = [];
  let signed = false;
  const tool: Tool = async (_via, _name, args) => {
    sent.push(args);
    return {
      ok: true,
      value: signed && JSON.stringify(args).includes('"approval_id":"a1"') ? APPLIED : HELD,
    };
  };
  return { sent, tool, sign: () => void (signed = true) };
};
const LINKS = { elicitation: { form: {}, url: {} } };
const Reply = type({
  result: {
    "resultType?": "string",
    "isError?": "boolean",
    "content?": type({ text: "string" }).array(),
    "inputRequests?": { "[string]": { params: { mode: "string", "url?": "string", message: "string" } } },
    "requestState?": "string",
  },
});
const CHANGE: object = { id: "n1", rev: 3, set: { cgpa: 3.9 } };
interface Sent {
  readonly name?: string;
  readonly args?: object;
  readonly headers?: Record<string, string>;
  readonly from?: Records;
}
/** One call as a client on the newest protocol sends it. `more` is what it adds when it sends the call again. */
const modern = async (
  tool: Tool,
  capabilities: object,
  more: object = {},
  { name = "update", args = CHANGE, headers = {}, from }: Sent = {},
) => {
  const res = await send(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: { ...meta, "io.modelcontextprotocol/clientCapabilities": capabilities },
        ...more,
      },
    }),
    tool,
    { "mcp-protocol-version": NEWEST, "mcp-method": "tools/call", "mcp-name": name, ...headers },
    from,
  );
  const text = await res.text();
  return Reply.assert(JSON.parse(text.slice(text.indexOf("{")))).result;
};
const continued = (state: string | undefined, action: "accept" | "decline" | "cancel") => ({
  requestState: state,
  inputResponses: { approve: { action } },
});

it("asks for the passkey in the chat, and the same call goes through once it's signed", async () => {
  const { sent, tool, sign } = holding();
  const asked = await modern(tool, LINKS);
  expect(asked.resultType).toBe("input_required");
  expect(asked.inputRequests?.["approve"]?.params).toMatchObject({ mode: "url", url: HELD.link });
  expect(asked.inputRequests?.["approve"]?.params.message).toContain("facts/education/bsc.md");
  sign();
  const done = await modern(tool, LINKS, continued(asked.requestState, "accept"));
  expect(done.content?.[0]?.text).toBe(JSON.stringify(APPLIED));
  expect(sent.at(-1)).toEqual({ ...CHANGE, approval_id: "a1" });
});

it("takes Continue for no approval: without the signature nothing goes through, and it doesn't ask twice", async () => {
  const { tool } = holding();
  const asked = await modern(tool, LINKS);
  const early = await modern(tool, LINKS, continued(asked.requestState, "accept"));
  expect(early).toMatchObject({ isError: true });
  expect(early.inputRequests).toBeUndefined();
  expect(early.content?.[0]?.text).toContain(HELD.link);
});

it.each(["decline", "cancel"] as const)("sends nothing to the record on %s", async (action) => {
  const { sent, tool } = holding();
  const asked = await modern(tool, LINKS);
  const left = await modern(tool, LINKS, continued(asked.requestState, action));
  expect(left.inputRequests).toBeUndefined();
  expect(left.content?.[0]?.text).toContain("Nothing changed");
  expect(sent).toHaveLength(1);
});

it("approves a change in a company inside the call it was made in", async () => {
  const { sent, tool, sign } = holding();
  const acme: TheirCompany = { id: "c1", name: "Acme", role: "owner", rev: 1, record: { tool } };
  const from = records(found, { level: "write", sensitive: false, holdDays: 3 }, [acme]);
  const call = { name: "company", args: { company: "Acme", tool: "update", args: CHANGE }, from };
  const asked = await modern(found, LINKS, {}, call);
  expect(asked.inputRequests?.["approve"]?.params.url).toBe(HELD.link);
  sign();
  const done = await modern(found, LINKS, continued(asked.requestState, "accept"), call);
  expect(done.content?.[0]?.text).toContain('"status":"applied"');
  expect(sent.at(-1)).toEqual({ ...CHANGE, approval_id: "a1" });
});

it.each([
  ["a client that can't open links", { elicitation: {} }, {}],
  ["a client that can't ask at all", {}, {}],
  ["a run with nobody there", LINKS, { "kipi-background": "1" }],
])("gives %s the link as it always did", async (_who, capabilities, headers) => {
  const { tool } = holding();
  const plain = await modern(tool, capabilities, {}, { headers });
  expect(plain.inputRequests).toBeUndefined();
  expect(plain.content?.[0]?.text).toBe(JSON.stringify(HELD));
});

const SKILL_URI = "skill://kipi/SKILL.md";
const SKILL_TEXT = readFileSync(
  join(import.meta.dirname, "../../../cli/plugin/skills/kipi/SKILL.md"),
  "utf8",
);
const Skills = type({
  result: {
    "skills?": type({
      uri: "string",
      frontmatter: { name: "string", description: "string" },
      resources: type({ uri: "string", digest: "string", size: "number" }).array(),
    }).array(),
    "contents?": type({ uri: "string", text: "string" }).array(),
    "capabilities?": { "extensions?": "object" },
  },
});
/** What a client that takes skills asks for, one request at a time. */
const skills = async (method: string, params: object = {}, name?: string) => {
  const request = new Request("https://kipi.test/mcp", {
    method: "POST",
    headers: {
      authorization: "Bearer brd_test",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": NEWEST,
      "mcp-method": method,
      ...(name !== undefined && { "mcp-name": name }),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: meta } }),
  });
  const res = await serveMcp(request, records(found), {
    devUser: async () => "nadia",
    skill: async () => SKILL_TEXT,
  });
  const text = await res.text();
  return Skills.assert(JSON.parse(text.slice(text.indexOf("{")))).result;
};

it("gives Kipi's skill to a client that takes skills, with the bytes its listing promises", async () => {
  const found = await skills("server/discover");
  expect(found.capabilities?.extensions).toHaveProperty(["io.modelcontextprotocol/skills"]);
  const [entry] = (await skills("skills/list")).skills ?? [];
  expect(entry).toMatchObject({ uri: SKILL_URI, frontmatter: { name: "kipi" } });
  const [file] = (await skills("resources/read", { uri: SKILL_URI }, SKILL_URI)).contents ?? [];
  expect(file?.text).toBe(SKILL_TEXT);
  const digest = createHash("sha256").update(SKILL_TEXT).digest("hex");
  expect(entry?.resources).toEqual([
    { uri: SKILL_URI, digest: `sha256:${digest}`, size: new TextEncoder().encode(SKILL_TEXT).length },
  ]);
});
