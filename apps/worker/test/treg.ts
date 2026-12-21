import type { YamlValue } from "@kipi/core";
import type { Web } from "../src/connectors/doi.ts";

export const FIXTURE_LINKEDIN = "https://www.linkedin.com/in/kipi-fixture-nadia";

export const linkedinOutput = (code: string) => ({
  full_name: "Nadia Karim",
  headline: "BSc Computer Science student at Northvale",
  about: `I build NLP tools for Swahili. ${code}`,
  location: "Dhaka, Bangladesh",
  followers: 120,
  linkedin_url: FIXTURE_LINKEDIN,
});

export interface Asked {
  readonly endpoint: string;
  readonly body: unknown;
  readonly headers: Readonly<Record<string, string>>;
}

export function treg(answers: Readonly<Record<string, YamlValue>> = {}) {
  const asked: Array<Asked> = [];
  const web: Web = async (url, init) => {
    const endpoint = url.replace("https://treg.to/call/", "");
    const body: unknown = await new Response(init.body).json();
    asked.push({ endpoint, body, headers: Object.fromEntries(new Headers(init.headers)) });
    const answer = answers[endpoint];
    if (typeof answer === "number") return Response.json({ error: "refused" }, { status: answer });
    if (answer !== undefined) return Response.json(answer);
    // treg's miss: a 200 whose contract fields are empty.
    return Response.json({
      output: { full_name: null, username: null },
      raw: {},
      _treg: { served_by: null },
    });
  };
  return { web, asked };
}
