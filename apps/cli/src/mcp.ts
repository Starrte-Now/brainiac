// `brainiac mcp serve`: MCP over stdio for Claude Code, Codex and T3 Code. Each message goes to the record's own
// `/mcp` with this device's token, so the tools, their answers and the connection's grants are exactly the
// record's, as over remote MCP, and a narrowed grant applies to the next call. When the record can't be reached,
// the same MCP server answers here instead, each call from the local copy (offline.ts): reads only, marked offline.
// Online it loads nothing of the record's code, so an agent's session starts in milliseconds; the MCP server and
// the local copy load on the first call the record can't answer.
import { createInterface } from "node:readline";

import type { Answer } from "@brainiac/base";
import { BACKGROUND_HEADER } from "@brainiac/base/headers";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The JSON-RPC id of a request, or undefined for a notification (which gets no answer). */
function idOf(message: unknown): string | number | null | undefined {
  if (typeof message !== "object" || message === null || !("id" in message)) return undefined;
  const { id } = message;
  return typeof id === "string" || typeof id === "number" || id === null ? id : undefined;
}

const failure = (id: string | number | null, message: string) =>
  JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32603, message } });

/** Every JSON-RPC message in a response body, which is JSON or a stream of server-sent events. */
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

/** `<server>/mcp`, refused unless the token would travel over TLS (or stay on this machine). */
export function mcpUrl(server: string): URL {
  const url = new URL("/mcp", server);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.has(url.hostname)))
    throw new Error(`${server} isn't https: the token only travels over TLS.`);
  return url;
}

/** Online MCP requests time out so flaky Wi-Fi fails over to the offline copy instead of stalling forever. */
const REQUEST_TIMEOUT_MS = 15_000;

export const post = (url: URL, token: string, body: string, version?: string, background?: boolean) =>
  fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(version && { "mcp-protocol-version": version }),
      ...(background && { [BACKGROUND_HEADER]: "1" }),
    },
    body,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

export interface Bridge {
  /** The record's server, like https://brainiac.example. Plain http only on this machine. */
  readonly server: string;
  readonly token: string;
  readonly input: NodeJS.ReadableStream;
  readonly write: (line: string) => void;
  /** Nobody is there (the daemon's headless filer): the record narrows the connection for every call. */
  readonly background?: boolean;
  /** Answers a tool call while the record can't be reached: the local copy's reads. */
  readonly offline?: (name: string, args: unknown) => Answer | Promise<Answer>;
}

/** Forwards stdin's JSON-RPC lines to `<server>/mcp` one at a time, in order, and writes each answer as a line. */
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
      // Later requests name the version initialize agreed on.
      const result =
        typeof value === "object" && value !== null && "result" in value ? value.result : undefined;
      if (typeof result === "object" && result !== null && "protocolVersion" in result)
        version = String(result.protocolVersion);
      write(raw);
    }
    return true;
  };
  const answerOffline = async (line: string) => {
    if (!offline) return false;
    const { serveTools } = await import("@brainiac/base/mcp");
    const local = new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(version && { "mcp-protocol-version": version }),
      },
      body: line,
    });
    await answer(await serveTools(local, async (name, args) => offline(name, args)));
    return true;
  };
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    if (line.trim() === "") continue;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }));
      continue;
    }
    const id = idOf(message);
    let response: Response;
    try {
      response = await post(url, token, line, version, background);
    } catch {
      if (!(await answerOffline(line)) && id !== undefined)
        write(failure(id, `Can't reach your Brainiac record at ${url.origin}. Nothing was read or changed.`));
      continue;
    }
    if (!response.ok && response.status !== 202) {
      if (response.status >= 500 && (await answerOffline(line))) continue;
      if (id === undefined) continue;
      const refused = response.status === 401 || response.status === 403;
      write(
        failure(
          id,
          refused
            ? "Brainiac refused this device's token. Run brainiac login again."
            : `Brainiac answered ${response.status}. Try again.`,
        ),
      );
      continue;
    }
    if (!(await answer(response))) {
      if (!(await answerOffline(line)) && id !== undefined)
        write(failure(id, `Brainiac answered with unreadable data from ${url.origin}. Try again.`));
    }
  }
}
