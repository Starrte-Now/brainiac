import { bareDoi, bareOrcid } from "@kipi/base";
import type { ProfileSeen, ProfileWork } from "@kipi/base";
import { brokenNear, showsText, titleKey } from "@kipi/core";
import type { PaperSays } from "@kipi/core";
import { type } from "arktype";

import type { Web } from "./doi.ts";

const TREG = "https://treg.to/call/";
/**
 * The most one call may cost, in USD. A routed call moves on to the next provider when one misses, and some bill a
 * miss; a profile is worth a few tenths of a cent, so the waterfall stops well before treg's $1 default.
 */
const MAX_COST = "0.02";

function linkedinUrl(url: string): string | undefined {
  const handle = /^https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/in\/([^/?#\s]+)\/?(?:[?#].*)?$/i.exec(
    url.trim(),
  )?.[1];
  return handle === undefined ? undefined : `https://www.linkedin.com/in/${handle}`;
}

function xUsername(url: string): string | undefined {
  const text = url.trim();
  const name =
    /^@?([A-Za-z0-9_]{1,15})$/.exec(text)?.[1] ??
    /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/?(?:[?#].*)?$/i.exec(text)?.[1];
  return name;
}

const Text = type("string | null | undefined");
// treg's routed answer is `{output, raw, _treg}`; `output` follows the capability's contract (catalog_get).
const LinkedInAnswer = type({
  output: { "full_name?": Text, "headline?": Text, "about?": Text, "location?": Text },
});
const XAnswer = type({ output: { "username?": Text, "name?": Text, "description?": Text } });
// Serper's Scholar answer, relayed unchanged. A search that ran always has `organic`, empty when nothing matched;
// an answer without it (an error object) says nothing about whether the paper is listed.
const ScholarAnswer = type({ organic: type({ "title?": "string", "year?": "number | string" }).array() });

const text = (value: string | null | undefined) => (value?.trim() ? value.trim() : undefined);

async function call(
  web: Web,
  token: string,
  endpoint: string,
  body: object,
): Promise<{ readonly answer: unknown } | { readonly unchecked: string }> {
  let response: Response;
  try {
    response = await web(`${TREG}${endpoint}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-treg-token": token,
        "x-treg-route-max-cost": MAX_COST,
      },
      body: JSON.stringify(body),
    });
  } catch {
    return { unchecked: "it couldn't be reached" };
  }
  if (!response.ok) return { unchecked: `the read was refused (${response.status})` };
  try {
    return { answer: await response.json() };
  } catch {
    return { unchecked: "the answer couldn't be read" };
  }
}

async function linkedin(web: Web, token: string, url: string): Promise<ProfileSeen> {
  const link = linkedinUrl(url);
  if (link === undefined) return { unchecked: "that isn't a LinkedIn profile link" };
  const got = await call(web, token, "treg.linkedin.user.profile", { linkedin_url: link });
  if ("unchecked" in got) return got;
  const answer = LinkedInAnswer(got.answer);
  if (answer instanceof type.errors) return { unchecked: "the answer wasn't a profile" };
  const { output } = answer;
  // treg's miss: no provider showed the profile (private, removed, or blocked).
  const name = text(output.full_name);
  if (name === undefined) return { unchecked: "it didn't show this profile" };
  const headline = text(output.headline);
  const about = text(output.about);
  const location = text(output.location);
  return {
    says: { name, ...(headline && { headline }), ...(about && { about }), ...(location && { location }) },
  };
}

async function x(web: Web, token: string, url: string): Promise<ProfileSeen> {
  const username = xUsername(url);
  if (username === undefined) return { unchecked: "that isn't an X profile link" };
  const got = await call(web, token, "treg.x.user.profile", { username });
  if ("unchecked" in got) return got;
  const answer = XAnswer(got.answer);
  if (answer instanceof type.errors) return { unchecked: "the answer wasn't a profile" };
  const { output } = answer;
  if (text(output.username) === undefined) return { unchecked: "it didn't show this profile" };
  const name = text(output.name);
  const about = text(output.description);
  return { says: { ...(name && { name }), ...(about && { about }) } };
}

async function scholarSays(web: Web, token: string, title: string): Promise<PaperSays> {
  const got = await call(web, token, "serper.google.serp.scholar", { q: title });
  if ("unchecked" in got) return "unchecked";
  const answer = ScholarAnswer(got.answer);
  if (answer instanceof type.errors) return "unchecked";
  const hit = answer.organic.find(
    (row) => row.title !== undefined && titleKey(row.title) === titleKey(title),
  );
  if (!hit) return "missing";
  const year = Number(hit.year);
  return Number.isInteger(year) && year > 1000 ? year : "listed";
}

type Work<Site extends ProfileWork["site"]> = Extract<ProfileWork, { readonly site: Site }>;

const Value = type({ value: "string" }).or("null | undefined");
// From https://pub.orcid.org/v3.0/ (`/{orcid}/record`), which anyone may read.
const OrcidRecord = type({
  person: {
    "name?": type({ "given-names?": Value, "family-name?": Value, "credit-name?": Value }).or("null"),
    "biography?": type({ "content?": Text }).or("null"),
  },
  "activities-summary": {
    works: {
      group: type({
        "external-ids?": type({
          "external-id?": type({ "external-id-type": "string", "external-id-value": "string" }).array(),
        }).or("null"),
        "work-summary": type({ "title?": type({ "title?": Value }).or("null") }).array(),
      }).array(),
    },
  },
});

async function fetchText(
  web: Web,
  url: string,
  accept: string,
): Promise<{ readonly body: string } | { readonly unchecked: string }> {
  try {
    const response = await web(url, { redirect: "follow", headers: { accept, "user-agent": "Kipi" } });
    if (!response.ok) {
      await response.body?.cancel();
      return { unchecked: `the read was refused (${response.status})` };
    }
    return { body: await upTo(response, MAX_PAGE) };
  } catch {
    return { unchecked: "it couldn't be reached" };
  }
}

const MAX_PAGE = 3 * 1024 * 1024;

/** A page's first bytes: what someone else serves must not fill the Worker's memory. */
async function upTo(response: Response, most: number): Promise<string> {
  const decoder = new TextDecoder();
  const body: ReadableStream<Uint8Array> | null = response.body;
  let read = "";
  let size = 0;
  for await (const chunk of body ?? []) {
    read += decoder.decode(chunk, { stream: true });
    size += chunk.byteLength;
    if (size >= most) break;
  }
  return read + decoder.decode();
}

async function orcid(web: Web, { url, papers }: Work<"orcid">): Promise<ProfileSeen> {
  const id = bareOrcid(url.trim().replace(/\/+$/, ""));
  if (id === undefined) return { unchecked: "that isn't an ORCID link" };
  const got = await fetchText(web, `https://pub.orcid.org/v3.0/${id}/record`, "application/json");
  if ("unchecked" in got) return got;
  let answer: typeof OrcidRecord.infer | type.errors;
  try {
    answer = OrcidRecord(JSON.parse(got.body));
  } catch {
    return { unchecked: "the answer couldn't be read" };
  }
  if (answer instanceof type.errors) return { unchecked: "the answer wasn't an ORCID record" };
  const { name, biography } = answer.person;
  const shown =
    text(name?.["credit-name"]?.value) ??
    text([name?.["given-names"]?.value, name?.["family-name"]?.value].filter(Boolean).join(" "));
  const about = text(biography?.content);
  const works = answer["activities-summary"].works.group;
  const dois = new Set(
    works.flatMap((work) =>
      (work["external-ids"]?.["external-id"] ?? []).flatMap((external) => {
        const doi =
          external["external-id-type"] === "doi" ? bareDoi(external["external-id-value"]) : undefined;
        return doi === undefined ? [] : [doi.toLowerCase()];
      }),
    ),
  );
  const titles = new Set(
    works.flatMap((work) =>
      work["work-summary"].flatMap((summary) => {
        const title = summary.title?.title?.value;
        return title === undefined ? [] : [titleKey(title)];
      }),
    ),
  );
  return {
    says: { ...(shown && { name: shown }), ...(about && { about }) },
    papers: Object.fromEntries(
      papers.map(({ id: paper, title, doi }) => {
        const listed = (doi !== undefined && dois.has(doi.toLowerCase())) || titles.has(titleKey(title));
        return [paper, { title, says: listed ? "listed" : "missing" } as const];
      }),
    ),
  };
}

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** What a browser never draws: the first tag of one, looked for at a `<`. */
const UNSEEN = /^<(script|style|template|noscript)\b/i;

/**
 * The words a page shows before any of its scripts run, kept only to look the person's own values up in. One pass from
 * start to end: the page is someone else's, so an opening with no close takes the rest of it and nothing is read twice.
 */
function wordsOf(html: string): string {
  const words: Array<string> = [];
  let at = 0;
  for (;;) {
    const open = html.indexOf("<", at);
    words.push(open === -1 ? html.slice(at) : html.slice(at, open));
    if (open === -1) break;
    const unseen = UNSEEN.exec(html.slice(open, open + 10))?.[1];
    const closing = html.startsWith("<!--", open)
      ? /--!?>/g
      : unseen === undefined
        ? />/g
        : new RegExp(String.raw`</${unseen}\s*>`, "gi");
    closing.lastIndex = open;
    if (!closing.test(html)) break;
    at = closing.lastIndex;
  }
  return words
    .join(" ")
    .replaceAll(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]{2,8}));/gi, (whole, decimal, hex, name) => {
      if (typeof name === "string") return ENTITIES[name.toLowerCase()] ?? whole;
      const code = typeof decimal === "string" ? Number(decimal) : Number.parseInt(String(hex), 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    });
}

async function page(web: Web, { url, texts, never }: Work<"page">): Promise<ProfileSeen> {
  if (!/^https?:\/\/\S+$/i.test(url.trim())) return { unchecked: "that isn't a web link" };
  const got = await fetchText(web, url.trim(), "text/html");
  if ("unchecked" in got) return got;
  const words = wordsOf(got.body);
  // A page drawn by its scripts comes empty, which says nothing about what a visitor sees.
  if (titleKey(words).length < 40) return { unchecked: "it shows no text until its scripts run" };
  return {
    shows: Object.fromEntries(
      Object.entries(texts).map(([field, value]) => [field, { text: value, there: showsText(words, value) }]),
    ),
    breaks: never.filter((rule) => brokenNear(rule, words)),
  };
}

export async function readProfile(
  work: ProfileWork,
  token: string | undefined,
  web: Web = fetch,
): Promise<ProfileSeen> {
  // These two are free to read, so they work with no key set up.
  if (work.site === "orcid") return orcid(web, work);
  if (work.site === "page") return page(web, work);
  if (!token) return { unchecked: "drift checks aren't set up here yet" };
  if (work.site !== "scholar")
    return work.site === "linkedin" ? linkedin(web, token, work.url) : x(web, token, work.url);
  const papers = await Promise.all(
    work.papers.map(
      async (paper) =>
        [paper.id, { title: paper.title, says: await scholarSays(web, token, paper.title) }] as const,
    ),
  );
  return { papers: Object.fromEntries(papers) };
}
