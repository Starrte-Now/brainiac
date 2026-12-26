import { createInterface } from "node:readline";

import type { Answer } from "@kipi/base";
import { BACKGROUND_HEADER } from "@kipi/base/headers";
import { READS } from "@kipi/base/reads";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

function idOf(message: unknown): string | number | null | undefined {
  if (typeof message !== "object" || message === null || !("id" in message)) return undefined;
  const { id } = message;
  return typeof id === "string" || typeof id === "number" || id === null ? id : undefined;
}

function isRead(message: unknown): boolean {
  if (typeof message !== "object" || message === null) return false;
  if (!("method" in message) || message.method !== "tools/call" || !("params" in message)) return false;
  const { params } = message;
  if (typeof params !== "object" || params === null || !("name" in params)) return false;
  return typeof params.name === "string" && READS.has(params.name);
}

const PROTOCOL = "io.modelcontextprotocol/protocolVersion";

/** The newest protocol names its version on every message, and wants it and the call's name in the headers too. */
function headersFor(message: unknown, version: string | undefined): Record<string, string> {
  const older = version === undefined ? {} : { "mcp-protocol-version": version };
  if (typeof message !== "object" || message === null || !("method" in message && "params" in message))
    return older;
  const { method, params } = message;
  if (typeof method !== "string" || typeof params !== "object" || params === null) return older;
  const meta = "_meta" in params ? params._meta : undefined;
  if (typeof meta !== "object" || meta === null || !(PROTOCOL in meta)) return older;
  const named = "name" in params ? params.name : "uri" in params ? params.uri : undefined;
  return {
    "mcp-protocol-version": String(meta[PROTOCOL]),
    "mcp-method": method,
    ...(typeof named === "string" && { "mcp-name": named }),
  };
}

const failure = (id: string | number | null, message: string) =>
  JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32603, message } });

export function messagesIn(body: string, contentType: string): Array<string> {
  if (!contentType.includes("text/event-stream")) return body.trim() === "" ? [] : [body.trim()];
  return body
    .split(/\r?\n\r?\n/)
    .map((event) =>
      event
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n"),
    )
    .filter((data) => data !== "");
}

export function mcpUrl(server: string): URL {
  const url = new URL("/mcp", server);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.has(url.hostname)))
    throw new Error(`${server} isn't https: the token only travels over TLS.`);
  return url;
}

const REQUEST_TIMEOUT_MS = 15_000;

export const post = (url: URL, token: string, body: string, headers: Record<string, string> = {}) =>
  fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

export interface Bridge {
  readonly server: string;
  readonly token: string;
  readonly input: NodeJS.ReadableStream;
  readonly write: (line: string) => void;
  readonly background?: boolean;
  readonly offline?: (name: string, args: unknown) => Answer | Promise<Answer>;
}

export async function serveStdio({
  server,
  token,
  input,
  write,
  background,
  offline,
}: Bridge): Promise<void> {
  const url = mcpUrl(server);
  let version: string | undefined;
  const answer = async (response: Response): Promise<boolean> => {
    const body = await response.text();
    const messages = messagesIn(body, response.headers.get("content-type") ?? "");
    const parsed: Array<{ raw: string; value: unknown }> = [];
    for (const raw of messages) {
      try {
        parsed.push({ raw, value: JSON.parse(raw) });
      } catch {
        // Non-JSON 200 (e.g. a captive portal HTML page): never crash the stdio process.
        return false;
      }
    }
    for (const { raw, value } of parsed) {
      const result =
        typeof value === "object" && value !== null && "result" in value ? value.result : undefined;
      if (typeof result === "object" && result !== null && "protocolVersion" in result)
        version = String(result.protocolVersion);
      write(raw);
    }
    return true;
  };
  const answerOffline = async (line: string, headers: Record<string, string>) => {
    if (!offline) return false;
    const { serveTools } = await import("@kipi/base/mcp");
    const local = new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      body: line,
    });
    await answer(await serveTools(local, async (name, args) => offline(name, args), { passages: true }));
    return true;
  };
  const relay = async (line: string, message: unknown) => {
    const id = idOf(message);
    const headers = headersFor(message, version);
    let response: Response;
    try {
      response = await post(url, token, line, {
        ...headers,
        ...(background && { [BACKGROUND_HEADER]: "1" }),
      });
    } catch {
      if (!(await answerOffline(line, headers)) && id !== undefined)
        write(failure(id, `Can't reach your Kipi record at ${url.origin}. Nothing was read or changed.`));
      return;
    }
    if (!response.ok && response.status !== 202) {
      if (response.status >= 500 && (await answerOffline(line, headers))) return;
      if (id === undefined) return;
      const refused = response.status === 401 || response.status === 403;
      write(
        failure(
          id,
          refused
            ? "Kipi refused this device's token. Run kipi login again."
            : `Kipi answered ${response.status}. Try again.`,
        ),
      );
      return;
    }
    if (!(await answer(response))) {
      if (!(await answerOffline(line, headers)) && id !== undefined)
        write(failure(id, `Kipi answered with unreadable data from ${url.origin}. Try again.`));
    }
  };
  const send = async (line: string, message: unknown) => {
    try {
      await relay(line, message);
    } catch (error) {
      // An answer cut off partway fails its own call, never the others on their way.
      console.error("kipi: a call's answer was lost:", error);
      const id = idOf(message);
      if (id !== undefined)
        write(failure(id, "Kipi's answer was cut off. Get the note again before you retry a change."));
    }
  };
  // Reads go together. Anything else waits for them and runs alone, so a change keeps its place in the order sent.
  const reads = new Set<Promise<void>>();
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    if (line.trim() === "") continue;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }));
      continue;
    }
    if (isRead(message)) {
      const read = send(line, message).finally(() => reads.delete(read));
      reads.add(read);
      continue;
    }
    await Promise.all(reads);
    await send(line, message);
  }
  await Promise.all(reads);
}
