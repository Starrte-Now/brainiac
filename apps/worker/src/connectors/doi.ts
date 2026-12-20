import { bareDoi } from "@kipi/base";
import type { Found } from "@kipi/base";
import { type } from "arktype";

/** Who is asking, as both services ask clients to say. Generic on purpose: never the person's details. */
const USER_AGENT = "Kipi (https://github.com/arkieforge/brainiac)";

export type Web = (url: string, init: RequestInit) => Promise<Response>;

// Crossref writes `[[null]]` for a date it doesn't have.
const DateParts = type({ "date-parts": "(number.integer | null)[][]" });

// Only what Kipi keeps, from https://api.crossref.org/swagger-ui/index.html (`/works/{doi}`).
const CrossrefWork = type({
  message: {
    "title?": "string[]",
    "container-title?": "string[]",
    "institution?": type({ "name?": "string" }).array(),
    "published?": DateParts,
    "issued?": DateParts,
    /** `ORCID` is a link (`https://orcid.org/0000-0002-1825-0097`), when the publisher sent one. */
    "author?": type({
      "given?": "string",
      "family?": "string",
      "name?": "string",
      "ORCID?": "string",
    }).array(),
  },
});

const OpenAlexWork = type({ cited_by_count: "number.integer >= 0" });

/** Crossref keeps some markup in titles (`<i>In vivo</i>`); a note holds the words. */
function plain(text: string | undefined): string | undefined {
  let stripped = text ?? "";
  for (let last = ""; stripped !== last;) {
    last = stripped;
    stripped = stripped.replaceAll(/<[^<>]*>/g, "");
  }
  const words = stripped.replaceAll(/[<>]/g, "").replaceAll(/\s+/g, " ").trim();
  return words || undefined;
}

function dateOf(parts: ReadonlyArray<number | null> = []): string | undefined {
  const known = parts.slice(0, 3);
  const end = known.indexOf(null);
  const date = (end === -1 ? known : known.slice(0, end))
    .map((part, i) => String(part).padStart(i === 0 ? 4 : 2, "0"))
    .join("-");
  return date || undefined;
}

const encode = (doi: string) => doi.split("/").map(encodeURIComponent).join("/");

async function get(web: Web, url: string): Promise<Response | undefined> {
  const response = await web(url, { headers: { "user-agent": USER_AGENT, accept: "application/json" } });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`);
  return response;
}

export async function lookupDoi(text: string, web: Web = fetch): Promise<Found> {
  const doi = bareDoi(text);
  if (doi === undefined) return "missing";
  const [crossref, openalex] = await Promise.all([
    get(web, `https://api.crossref.org/works/${encode(doi)}`),
    get(web, `https://api.openalex.org/works/doi:${encode(doi)}`),
  ]);
  if (crossref === undefined) return "missing";
  const { message: work } = CrossrefWork.assert(await crossref.json());
  const authors = work.author
    ?.map((author) => plain(author.name ?? [author.given, author.family].join(" ")))
    .filter((name) => name !== undefined);
  const orcids = work.author?.map((author) => author.ORCID ?? null);
  const title = plain(work.title?.[0]);
  const venue = plain(work["container-title"]?.[0] ?? work.institution?.[0]?.name);
  const published = dateOf((work.published ?? work.issued)?.["date-parts"][0]);
  return {
    ...(title && { title }),
    ...(venue && { venue }),
    ...(published && { published }),
    ...(authors?.length && { authors }),
    ...(orcids?.some((id) => id !== null) && { orcids }),
    ...(openalex !== undefined && { citations: OpenAlexWork.assert(await openalex.json()).cited_by_count }),
  };
}
