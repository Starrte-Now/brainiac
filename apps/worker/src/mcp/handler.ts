import { BACKGROUND_HEADER, TIMING_HEADER, tokenBase } from "@kipi/base";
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
  let began: number | undefined;
  let ended = 0;
  const calls: Array<Promise<Answer>> = [];
  const response = await serveTools(
    request,
    (name, args) => {
      began ??= Date.now();
      const ask = async () => {
        try {
          return await record.tool(via, name, args);
        } finally {
          ended = Date.now();
        }
      };
      const answer = ask();
      calls.push(answer);
      return answer;
    },
    { ...(options.passages && { passages: true }) },
  );
  // Only for a client that asks (scripts/latency.ts): a header goes out before the answer, so this one waits for the
  // tool to end. Everyone else gets each answer as it comes, and the library's keep-alive while a tool is slow. A tool
  // call has begun by now, so anything else, a listen stream included, goes straight back too. If a library update
  // changes that order, the time goes missing and handler.test.ts fails.
  if (began === undefined || request.headers.get(TIMING_HEADER) !== "1") return response;
  await Promise.allSettled(calls);
  const timed = new Response(response.body, response);
  // How long the record took. A number, nothing else.
  timed.headers.set("server-timing", `record;dur=${ended - began}`);
  return timed;
}
