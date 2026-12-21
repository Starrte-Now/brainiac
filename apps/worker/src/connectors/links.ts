import type { LinkSeen, LinkWork } from "@kipi/base";
import { type } from "arktype";

import type { Web } from "./doi.ts";

const TREG = "https://treg.to/call/treg.web.extract";
/** The most one extract may cost, in USD: providers that bill a miss are tried in turn, cheapest first. */
const MAX_COST = "0.02";
const USER_AGENT = "Kipi link check (https://github.com/arkieforge/brainiac)";
const MAX_SNAPSHOT = 10 * 1024 * 1024;

export type Printer = (url: string) => Promise<Response>;

export interface LinkRead {
  readonly seen: LinkSeen;
  readonly pdf?: Uint8Array;
}

// treg's routed answer; each provider's page object has its own shape, so only the common keys are read.
const ExtractAnswer = type({ output: { pages: type({ "title?": "unknown", "text?": "unknown" }).array() } });
const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);

async function health(web: Web, url: string): Promise<LinkSeen> {
  let response: Response;
  try {
    response = await web(url, { method: "GET", redirect: "follow", headers: { "user-agent": USER_AGENT } });
  } catch {
    return { status: "unchecked", why: "it couldn't be reached" };
  }
  await response.body?.cancel();
  if (response.status === 404 || response.status === 410) return { status: "dead", code: response.status };
  if (response.ok) return { status: "live" };
  return { status: "unchecked", why: `it answered ${response.status}` };
}

async function extract(web: Web, token: string, url: string): Promise<{ title?: string; text?: string }> {
  try {
    const response = await web(TREG, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-treg-token": token,
        "x-treg-route-max-cost": MAX_COST,
      },
      body: JSON.stringify({ url }),
    });
    if (!response.ok) return {};
    const answer = ExtractAnswer(await response.json());
    if (answer instanceof type.errors) return {};
    const [page] = answer.output.pages;
    const title = text(page?.title);
    const body = text(page?.text);
    return { ...(title && { title }), ...(body && { text: body }) };
  } catch {
    return {};
  }
}

async function snapshot(print: Printer, url: string): Promise<Uint8Array | undefined> {
  try {
    const response = await print(url);
    if (!response.ok) {
      console.error("link snapshot refused", { status: response.status });
      return undefined;
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    const pdf = new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-";
    return pdf && bytes.byteLength <= MAX_SNAPSHOT ? bytes : undefined;
  } catch (error) {
    console.error("link snapshot failed", { error: String(error).replaceAll(/https?:\/\/\S+/g, "<url>") });
    return undefined;
  }
}

export async function readLink(
  work: LinkWork,
  outside: { readonly token?: string | undefined; readonly print?: Printer | undefined },
  web: Web = fetch,
): Promise<LinkRead> {
  const seen = await health(web, work.url);
  if (seen.status !== "live") return { seen };
  const [found, pdf] = await Promise.all([
    work.extract && outside.token ? extract(web, outside.token, work.url) : {},
    work.capture && outside.print ? snapshot(outside.print, work.url) : undefined,
  ]);
  return { seen: { status: "live", ...found }, ...(pdf && { pdf }) };
}
