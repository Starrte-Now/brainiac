import { type } from "arktype";

import type { Answer } from "./tools.ts";

// The schemas for what waits on the person, apart from the MCP code that reads them. A Worker loads that code inside
// its first request, where a schema can't compile, and this file at its start, from index.ts.

const HeldAnswer = type({
  status: "'needsApproval'",
  approval_id: "string",
  link: "string",
  items: type({ path: "string" }).array(),
});
export type Held = typeof HeldAnswer.infer;

const Rev = "number.integer >= 0";
const QueuedAnswer = type({
  status: "'queued'",
  question: "string",
  kind: "'found' | 'asked'",
  text: "string",
  link: "string",
  "why?": "string",
  "input?": type({ kind: "'date' | 'number' | 'text' | 'boolean'" }).or({
    kind: "'choice'",
    values: "string[]",
  }),
  "ongoing?": "true",
  "current?": "unknown",
  "suggested?": "unknown",
  target: { note: "string", rev: Rev, "field?": "string" },
  "close?": { note: "string", rev: Rev },
});
export type Queued = typeof QueuedAnswer.infer;

/** What `company` answers with is the tool's own answer, one level in. */
const HeldInCompany = type({ company: "string", answer: HeldAnswer });
const QueuedInCompany = type({ company: "string", answer: QueuedAnswer });

/** What the person puts in a question's form. */
export const Given = type({
  "value?": "string | number",
  "ongoing?": "boolean",
  "notApplicable?": "boolean",
});

/** The change an answer says waits for a passkey, in the person's record or a company's. */
export function heldIn(answer: Answer): Held | undefined {
  if (!answer.ok) return undefined;
  const own = HeldAnswer(answer.value);
  if (!(own instanceof type.errors)) return own;
  const company = HeldInCompany(answer.value);
  return company instanceof type.errors ? undefined : company.answer;
}

/** The question an answer says waits for the person, in their record or a company's. */
export function queuedIn(answer: Answer): Queued | undefined {
  if (!answer.ok) return undefined;
  const own = QueuedAnswer(answer.value);
  if (!(own instanceof type.errors)) return own;
  const company = QueuedInCompany(answer.value);
  return company instanceof type.errors ? undefined : company.answer;
}
