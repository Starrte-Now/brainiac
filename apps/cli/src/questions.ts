import { askNow } from "@kipi/core";
import { type } from "arktype";

const Row = type({
  id: "string",
  fields: { question: "string", "why?": "string", "deadline?": "string" },
});
const Page = type({ rows: Row.array() });

export function questionsReport(answer: unknown, server: string, now: number, all: boolean): Array<string> {
  const page = Page.assert(answer);
  const open = page.rows.map((row) => ({ ...row.fields, id: row.id }));
  if (open.length === 0) return ["No questions: nothing missing that Kipi can find."];
  const asked = all ? open : askNow(open, now);
  return [
    ...asked.map((q) => `? ${q.question}${q.why ? `  (${q.why})` : ""}`),
    ...(asked.length < open.length ? [`${open.length - asked.length} more wait: kipi questions --all`] : []),
    `Answer them at ${new URL("/questions", server).toString()}`,
  ];
}

export const QUESTIONS_QUERY = {
  type: "Question",
  where: { status: { eq: "open" } },
  fields: ["question", "why", "deadline", "note", "field", "kind"],
  limit: 100,
};
