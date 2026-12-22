import { BACKGROUND_HEADER, tokenBase } from "@kipi/base";
import type { Answer, Connection } from "@kipi/base";
import { serveTools } from "@kipi/base/mcp";

import { DEV_CLIENT, RESOURCE_METADATA } from "./resource.ts";

export type Via = ({ readonly oauthClientId: string } | { readonly connectionId: string }) & {
  readonly background?: boolean;
  readonly origin?: string;
};

export interface RecordStub {
  tool(via: Via, name: string, args: unknown): Promise<Answer>;
  authenticate(token: string): Promise<Connection | null>;
}

export interface Records {
  of(userId: string): Promise<RecordStub | undefined>;
  byId(baseId: string): RecordStub | undefined;
}

export interface McpOptions {
  readonly oauth?: (
    request: Request,
  ) => Promise<{ readonly userId: string; readonly clientId: string } | undefined>;
  readonly passages?: boolean;
  readonly devUser?: (token: string) => Promise<string | undefined>;
}

const bearer = (request: Request) => /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];

async function caller(
  request: Request,
  records: Records,
  options: McpOptions,
): Promise<{ readonly record: RecordStub; readonly via: Via } | undefined> {
  const token = bearer(request);
  if (token?.startsWith("brn_")) {
    const baseId = tokenBase(token);
    const record = baseId === undefined ? undefined : records.byId(baseId);
    const connection = record && (await record.authenticate(token));
    return record && connection ? { record, via: { connectionId: connection.id } } : undefined;
  }
  if (token?.startsWith("brd_")) {
    const userId = await options.devUser?.(token);
    const record = userId === undefined ? undefined : await records.of(userId);
    return record && { record, via: { oauthClientId: DEV_CLIENT } };
  }
  const client = token === undefined ? undefined : await options.oauth?.(request);
  const record = client && (await records.of(client.userId));
  return record && { record, via: { oauthClientId: client.clientId } };
}

export async function serveMcp(request: Request, records: Records, options: McpOptions): Promise<Response> {
  const { origin } = new URL(request.url);
  let from;
  try {
    from = await caller(request, records, options);
  } catch (error) {
    // Saying the token was bad would make the client refresh, and maybe send the person through sign-in, over a blip.
    console.error("mcp token check failed", error);
    return Response.json(
      {
        jsonrpc: "2.0",
        error: { code: -32603, message: "Kipi can't check tokens right now. Try again." },
        id: null,
      },
      { status: 503, headers: { "retry-after": "5" } },
    );
  }
  if (!from) {
    const given = request.headers.has("authorization");
    return Response.json(
      {
        jsonrpc: "2.0",
        error: { code: -32000, message: given ? "invalid access token" : "missing authorization header" },
        id: null,
      },
      {
        status: 401,
        headers: {
          "www-authenticate": `Bearer ${given ? 'error="invalid_token", ' : ""}resource_metadata="${origin}${RESOURCE_METADATA}"`,
        },
      },
    );
  }
  const { record } = from;
  const via: Via = {
    ...from.via,
    ...(request.headers.get(BACKGROUND_HEADER) === "1" && { background: true }),
    origin,
  };
  const isToolCall =
    request.method === "POST" && /"method"\s*:\s*"tools\/call"/.test(await request.clone().text());
  let recordMs: number | undefined;
  const response = await serveTools(
    request,
    async (name, args) => {
      const asked = Date.now();
      try {
        return await record.tool(via, name, args);
      } finally {
        recordMs = Date.now() - asked;
      }
    },
    { ...(options.passages && { passages: true }) },
  );
  // How long the record took, so a client can tell it from the network (scripts/latency.ts). A number, nothing else. The
  // answer starts before the tool has run, so this waits for its end, as the client does. Only for a tool call: other answers can be streams that stay open.
  if (!isToolCall) return response;
  const body = await response.arrayBuffer();
  const timed = new Response(body.byteLength > 0 ? body : null, response);
  if (recordMs !== undefined) timed.headers.set("server-timing", `record;dur=${recordMs}`);
  return timed;
}
