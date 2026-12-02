// The remote MCP endpoint (`/mcp`), behind Clerk's OAuth server (docs/internals/security.md, "Auth"). It serves the
// tools in packages/base/src/tools.ts, each call answered by the caller's own record as the caller's connection. It
// takes an MCP client's OAuth access token from Clerk, a CLI token (`brainiac mcp serve` forwards here with one), or
// on a stage with dev sign-in a static dev token (dev.ts).
import { BACKGROUND_HEADER, tokenBase, type Answer, type Connection } from "@brainiac/base";
import { serveTools } from "@brainiac/base/mcp";

/**
 * Which connection a call comes through: an MCP client's, by its OAuth client id, or a CLI connection's. A client
 * with nobody there says so (`BACKGROUND_HEADER`), which narrows the connection for the call.
 */
export type Via = ({ readonly oauthClientId: string } | { readonly connectionId: string }) & {
  readonly background?: boolean;
  /** The site's origin, for the links an answer gives the person (an approval's page). */
  readonly origin?: string;
};

/** The part of a Base DO's stub /mcp uses. */
export interface RecordStub {
  tool(via: Via, name: string, args: unknown): Promise<Answer>;
  authenticate(token: string): Promise<Connection | null>;
}

/** How /mcp finds a record. The base comes from the token: its user's registry row, or the id inside a CLI token. */
export interface Records {
  /** The person's record, from the base registry; undefined once it was deleted. */
  of(userId: string): Promise<RecordStub | undefined>;
  /** The record a CLI token names, if that is a record id at all. */
  byId(baseId: string): RecordStub | undefined;
}

export interface McpOptions {
  /**
   * The person and client an OAuth access token from Clerk is for (auth/identity.ts), or `undefined` for a request
   * without a good one. It throws when the token couldn't be checked at all (Clerk's keys unreachable), which is
   * never the token's fault. Absent on a stage without Clerk.
   */
  readonly oauth?: (
    request: Request,
  ) => Promise<{ readonly userId: string; readonly clientId: string } | undefined>;
  /**
   * The user id of the fixture account a static dev token (`brd_`, dev.ts) opens, if it is one of this stage's.
   * Absent where there is no dev sign-in, so prod refuses every such token.
   */
  readonly devUser?: (token: string) => Promise<string | undefined>;
}

/** The connection a static dev token speaks through: no OAuth client or consent stands behind it. */
export const DEV_CLIENT = "brainiac-dev";

/** Where MCP clients connect, and what the protected-resource metadata names. */
export const mcpResource = (origin: string) => `${origin}/mcp`;

/** Where a client reads which OAuth server guards `/mcp` (RFC 9728); index.ts serves it. */
export const RESOURCE_METADATA = "/.well-known/oauth-protected-resource/mcp";

const bearer = (request: Request) => /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];

/**
 * The record and connection a request speaks for, or `undefined` for one with no good token. A CLI token names its
 * record and the record checks it; a dev token names its fixture account; anything else is Clerk's to check.
 */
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
  // A record deleted since the app connected has nothing left to open.
  const record = client && (await records.of(client.userId));
  return record && client && { record, via: { oauthClientId: client.clientId } };
}

/** A request without a valid token for this origin's `/mcp` gets the 401 that starts a client's sign-in. */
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
        error: { code: -32603, message: "Brainiac can't check tokens right now. Try again." },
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
  return serveTools(request, (name, args) => record.tool(via, name, args));
}
