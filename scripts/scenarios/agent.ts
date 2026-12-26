import * as S from "effect/Schema";
import { mcpToken } from "../dev-auth.ts";
import type { Grants } from "./scenario.ts";

export type ToolAnswer =
  | { readonly ok: true; readonly value: S.Json }
  | { readonly ok: false; readonly error: string };

export interface Agent {
  waitForIndex(id: string, rev: number): Promise<void>;
  call(name: string, args: S.JsonObject): Promise<ToolAnswer>;
  /** The same call from a client that can show a link in the chat. `again` is what it adds when it calls again. */
  callInChat(name: string, args: S.JsonObject, again?: Again): Promise<InChat>;
  /** Kipi's skill, as a client that takes skills over MCP reads it. */
  skill(): Promise<string>;
}

export interface Again {
  readonly requestState: string;
  readonly inputResponses: { readonly approve: { readonly action: "accept" | "decline" | "cancel" } };
}

export type InChat =
  | { readonly asks: string; readonly state: string }
  | { readonly asks?: undefined; readonly answer: ToolAnswer };

/**
 * The JSON-RPC response to request `id` in a /mcp answer, which streams as server-sent events (one message per
 * `data:` field, other messages such as notifications possible) or comes back as plain JSON.
 */
const parseMessage = S.decodeSync(S.fromJsonString(S.JsonObject));
function responseTo(id: number, contentType: string | null, text: string) {
  const messages = contentType?.includes("text/event-stream")
    ? text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => parseMessage(line.slice(5)))
    : [parseMessage(text)];
  const response = messages.find((message) => message["id"] === id);
  if (!response) throw new Error(`/mcp answered no response to request ${id}`);
  if ("error" in response) throw new Error(`/mcp refused the call: ${JSON.stringify(response["error"])}`);
  return S.decodeUnknownSync(S.JsonObject)(response["result"]);
}

const Asking = S.Struct({
  requestState: S.String,
  inputRequests: S.Struct({ approve: S.Struct({ params: S.Struct({ url: S.String }) }) }),
});

const Skills = S.Struct({ skills: S.Array(S.Struct({ uri: S.String })) });
const Contents = S.Struct({ contents: S.Array(S.Struct({ text: S.String })) });

const toolResult = S.decodeUnknownSync(
  S.Struct({
    content: S.Array(S.Struct({ text: S.String })),
    isError: S.optionalKey(S.Boolean),
  }),
);

function answerOf(result: S.JsonObject): ToolAnswer {
  const { content, isError } = toolResult(result);
  const text = content[0]?.text;
  if (text === undefined) throw new Error("/mcp answered no text");
  if (isError) return { ok: false, error: text };
  try {
    return { ok: true, value: S.decodeSync(S.fromJsonString(S.Json))(text) };
  } catch {
    return { ok: true, value: text };
  }
}

export function scriptedAgent(origin: string, devToken: string, as: string, grants: Grants = {}): Agent {
  let ready: Promise<string> | undefined;
  let id = 0;
  const protocolVersion = "2025-06-18";
  async function send(
    token: string,
    method: string,
    params: object,
    requestId?: number,
    headers: Record<string, string> = { "mcp-protocol-version": protocolVersion },
  ) {
    const res = await fetch(`${origin}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }),
    });
    if (!res.ok) throw new Error(`/mcp answered ${res.status} to ${method}`);
    return res;
  }
  async function request(token: string, method: string, params: object, headers?: Record<string, string>) {
    const next = ++id;
    const res = await send(token, method, params, next, headers);
    return responseTo(next, res.headers.get("content-type"), await res.text());
  }
  async function initialize() {
    const { access_token: token } = await mcpToken(origin, devToken, as, grants);
    const result = await request(token, "initialize", {
      protocolVersion,
      capabilities: {},
      clientInfo: { name: "kipi-scenarios", version: "1" },
    });
    if (result["protocolVersion"] !== protocolVersion) throw new Error("Unsupported MCP version");
    await send(token, "notifications/initialized", {});
    return token;
  }
  /** A request on the newest protocol, from a client that can show links and forms. */
  async function newest(method: string, params: object, named?: string) {
    ready ??= initialize();
    const version = "2026-07-28";
    const _meta = {
      "io.modelcontextprotocol/protocolVersion": version,
      "io.modelcontextprotocol/clientInfo": { name: "kipi-scenarios", version: "1" },
      "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {}, url: {} } },
    };
    return request(
      await ready,
      method,
      { ...params, _meta },
      {
        "mcp-protocol-version": version,
        "mcp-method": method,
        ...(named !== undefined && { "mcp-name": named }),
      },
    );
  }
  return {
    async waitForIndex(noteId, rev) {
      const res = await fetch(`${origin}/dev/wait-for-index?${String(new URLSearchParams({ as }))}`, {
        method: "POST",
        headers: { authorization: `Bearer ${devToken}`, "content-type": "application/json" },
        body: JSON.stringify({ id: noteId, rev }),
        signal: AbortSignal.timeout(35_000),
      });
      if (!res.ok) throw new Error(`index wait answered ${res.status}: ${await res.text()}`);
    },
    async call(name, args) {
      ready ??= initialize();
      return answerOf(await request(await ready, "tools/call", { name, arguments: args }));
    },
    async callInChat(name, args, again) {
      const result = await newest("tools/call", { name, arguments: args, ...again }, name);
      if (!S.is(Asking)(result)) return { answer: answerOf(result) };
      return { asks: result.inputRequests.approve.params.url, state: result.requestState };
    },
    async skill() {
      const [listed] = S.decodeUnknownSync(Skills)(await newest("skills/list", {})).skills;
      if (!listed) throw new Error("/mcp listed no skill");
      const { uri } = listed;
      const [file] = S.decodeUnknownSync(Contents)(await newest("resources/read", { uri }, uri)).contents;
      return file?.text ?? "";
    },
  };
}
