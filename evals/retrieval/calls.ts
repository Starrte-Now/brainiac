import { callTool } from "../../packages/base/src/index.ts";
import type { Connection, Sql } from "../../packages/base/src/index.ts";
import { must } from "../../packages/core/src/index.ts";
import { CASES } from "./cases.ts";

/**
 * Plain questions about the fixture student, each with the note that answers it, the value an answer needs from that
 * note, and the fields an agent that knew the schema would ask `query` for. The questions themselves are in `CASES`.
 */
const VALUES: ReadonlyArray<{
  readonly id: string;
  readonly says: RegExp;
  readonly fields: ReadonlyArray<string>;
}> = [
  { id: "ielts-writing", says: /writing\W+7\b/, fields: ["sections.writing"] },
  { id: "first-try", says: /overall\W+7\b|· 7\.0 ·/, fields: ["overall", "date"] },
  { id: "cgpa", says: /3\.82/, fields: ["cgpa", "scale"] },
  { id: "what-i-studied", says: /BSc Computer Science/, fields: ["degree"] },
  { id: "internship", says: /Acme Robotics/, fields: ["org"] },
  { id: "acme-work", says: /telemetry/, fields: ["title"] },
  { id: "ielts-proof", says: /Test Report Form/, fields: ["title"] },
  { id: "grade-sheet", says: /seal/, fields: ["title"] },
  { id: "swahili-paper", says: /Low-Resource Swahili/, fields: ["title"] },
  { id: "recommender", says: /Okafor/, fields: ["title", "org"] },
  { id: "tum-deadline", says: /2027-05-31/, fields: ["deadline"] },
  { id: "linkedin-headline", says: /MSc Informatics applicant/, fields: ["headline"] },
];

export interface Reached {
  readonly id: string;
  readonly by: string;
  readonly calls: number;
  readonly chars: number;
  readonly after: number;
}

/** What an answer says of the note at `path`: its row, hit or note, or its line in a list. */
function aboutNote(value: unknown, path: string): string {
  if (typeof value === "string")
    return value
      .split("\n")
      .filter((line) => line.includes(path))
      .join("\n");
  if (typeof value !== "object" || value === null) return "";
  if ("path" in value && value.path === path) return JSON.stringify(value);
  return Object.values(value)
    .map((item) => aboutNote(item, path))
    .join("\n");
}

/**
 * The route with the fewest calls, then the fewest characters, that shows each value beside its note. Every route
 * starts with `describe`. `after` is what the calls past it add, since one session asks it once.
 */
export function fewest(sql: Sql, reader: Connection, start: object): Array<Reached> {
  const call = (name: string, args: object): string => {
    const answer = callTool(sql, name, args, {
      actor: `connection:${reader.id}`,
      connection: reader,
      now: Date.now(),
    });
    if (!answer.ok) throw new Error(`${name}: ${answer.error}`);
    return JSON.stringify(answer.value);
  };
  const described = call("describe", start);
  return VALUES.map(({ id, says, fields }) => {
    const { question, search, query, answers } = must(
      CASES.find((c) => c.id === id),
      id,
    );
    const path = must(answers[0], id);
    const searched = call("search", { text: search });
    const get = () => call("get", { paths: [path] });
    const routes: Array<{ readonly by: string; readonly calls: ReadonlyArray<string> }> = [
      { by: "describe", calls: [] },
      ...(aboutNote(JSON.parse(described), path).trim() === ""
        ? []
        : [{ by: "describe, get", calls: [get()] }]),
      ...(query ? [{ by: "describe, query", calls: [call("query", { ...query, fields })] }] : []),
      { by: "describe, search", calls: [searched] },
      { by: "describe, ask", calls: [call("ask", { mode: "context", question })] },
      { by: "describe, search, get", calls: [searched, get()] },
    ];
    const [best] = routes
      .filter(({ calls }) => says.test(aboutNote(JSON.parse(calls.at(-1) ?? described), path)))
      .map(({ by, calls }): Reached => {
        const after = calls.reduce((total, answer) => total + answer.length, 0);
        return { id, by, calls: calls.length + 1, chars: described.length + after, after };
      })
      .toSorted((a, b) => a.calls - b.calls || a.chars - b.chars);
    return must(best, `${id}: no route reaches it`);
  });
}
