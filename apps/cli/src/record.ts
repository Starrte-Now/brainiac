import { isFields, isYamlValue } from "@kipi/core";
import { type } from "arktype";

import { mcpUrl, messagesIn, post } from "./mcp.ts";

const NO_RESULT = "Kipi's answer had no result. Try again.";

export class RefusedToken extends Error {
  override readonly name = "RefusedToken";
}

/** The record didn't answer, so this computer's copy may. */
export class Unreachable extends Error {
  override readonly name = "Unreachable";
}

export async function callRecord(server: string, token: string, name: string, args: unknown) {
  const url = mcpUrl(server);
  const request = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } };
  let response: Response;
  try {
    response = await post(url, token, JSON.stringify(request));
  } catch {
    throw new Unreachable(`Can't reach your Kipi record at ${url.origin}. This needs it online.`);
  }
  if (response.status === 401 || response.status === 403)
    throw new RefusedToken("Kipi refused this device's token. Run kipi login again.");
  if (response.status >= 500) throw new Unreachable(`Kipi answered ${response.status}. Try again.`);
  if (!response.ok) throw new Error(`Kipi answered ${response.status}. Try again.`);
  const [answer] = messagesIn(await response.text(), response.headers.get("content-type") ?? "");
  let body: unknown;
  try {
    body = answer === undefined ? undefined : JSON.parse(answer);
  } catch {
    throw new Error(NO_RESULT);
  }
  const parsed = ToolResult(body);
  if (parsed instanceof type.errors) throw new Error(NO_RESULT);
  const [{ text }] = parsed.result.content;
  if (parsed.result.isError) throw new Error(text);
  const value: unknown = JSON.parse(text);
  if (!isYamlValue(value) || !isFields(value)) throw new Error("Kipi's answer had no result. Try again.");
  return value;
}

const ToolResult = type({
  result: { content: [{ text: "string" }, "...", "unknown[]"], "isError?": "boolean" },
});
