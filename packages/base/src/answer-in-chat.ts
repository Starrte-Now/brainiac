import { answerEdits } from "@kipi/core";
import type { Reply, YamlValue } from "@kipi/core";
import { acceptedContent, inputRequired, inputResponse } from "@modelcontextprotocol/server";
import type { ElicitRequestFormParams } from "@modelcontextprotocol/server";

import { beside, canShow, said } from "./chat.ts";
import type { ChatCall, Run } from "./chat.ts";
import type { Answer } from "./tools.ts";
import { Given, queuedIn } from "./waiting.ts";
import type { Queued } from "./waiting.ts";

type Schema = ElicitRequestFormParams["requestedSchema"];
type Property = Schema["properties"][string];

const KEY = "answer";
const YES = "Yes";
const NO = "No";

function property({ input, suggested }: Queued): Property {
  const title = "Your answer";
  const text = typeof suggested === "string" && { default: suggested };
  switch (input?.kind) {
    case "choice":
      return { type: "string", title, enum: [...input.values], ...text };
    case "boolean":
      return { type: "string", title, enum: [YES, NO] };
    case "number":
      return { type: "number", title, ...(typeof suggested === "number" && { default: suggested }) };
    case "date":
      return {
        type: "string",
        title,
        description: "Like 2026-11-02. A month or a year alone is fine.",
        ...text,
      };
    case "text":
    case undefined:
      return { type: "string", title, ...text };
  }
}

const form = (question: Queued) =>
  inputRequired.elicit({
    message: `${question.text}${question.why ? ` (${question.why})` : ""} Leave out passwords and ID numbers.`,
    requestedSchema: {
      type: "object",
      properties: {
        value: property(question),
        ...(question.ongoing && { ongoing: { type: "boolean", title: "It hasn't ended" } }),
        notApplicable: { type: "boolean", title: "This doesn't apply to me" },
      },
    },
  });

function replyOf(
  { input }: Queued,
  { value, ongoing, notApplicable }: typeof Given.infer,
): Reply | undefined {
  if (notApplicable) return { notApplicable: true };
  if (ongoing) return { ongoing: true };
  if (typeof value === "number") return { value };
  if (value === undefined || value.trim() === "") return undefined;
  return { value: input?.kind === "boolean" ? value === YES : value.trim() };
}

async function save(call: ChatCall, run: Run, question: Queued, reply: Reply): Promise<Answer> {
  const { target, close, question: id, kind, ongoing, current } = question;
  const [edit] = answerEdits(
    {
      id,
      kind,
      noteId: target.note,
      ...(target.field !== undefined && { field: target.field }),
      ...(ongoing && { ongoing }),
      ...(isPlain(current) && { current }),
    },
    reply,
  );
  if (!edit) return { ok: false, error: "That answer doesn't fit this question." };
  const set: Record<string, YamlValue> = {};
  const append: Record<string, YamlValue> = {};
  for (const op of edit.ops)
    if (op.op === "set") set[op.path.join(".")] = op.value;
    else if (op.op === "append") append[op.path.join(".")] = op.value;
  return beside(call, run, "update", {
    id: edit.noteId,
    rev: edit.noteId === close?.note ? close.rev : target.rev,
    ...(Object.keys(set).length > 0 && { set }),
    ...(Object.keys(append).length > 0 && { append }),
  });
}

const isPlain = (value: unknown): value is string | number | boolean =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean";

/**
 * Runs `request_info`, and puts its question to the person inside the call when their client can. The reply is saved
 * by an `update` of the agent's own, so it lands as anything else it writes: waiting for the person where the agent
 * only suggests, and never as checked. Filling the form proves nothing more, since a client's hooks can do it.
 * A question this agent may not see the answer to is answered in Kipi, by its link.
 */
export async function answeredInChat(call: ChatCall, run: Run) {
  const answer = await run(call.name, call.args);
  const question = queuedIn(answer);
  if (!question) return { answer };
  const reply = inputResponse(call.ctx.mcpReq.inputResponses, KEY);
  if (reply.kind !== "elicit") {
    if (question.input ? !canShow("form", call) : !canShow("url", call)) return { answer };
    const request = question.input
      ? form(question)
      : inputRequired.elicitUrl({
          url: question.link,
          message: `${question.text} It's private, so answer it in Kipi, then continue here.`,
        });
    return { tell: inputRequired({ inputRequests: { [KEY]: request } }) };
  }
  if (reply.action !== "accept")
    return {
      tell: said(
        JSON.stringify({
          status: "queued",
          question: question.question,
          link: question.link,
          message:
            "They didn't answer now. It waits for them in Kipi, so carry on without it and don't ask again here.",
        }),
      ),
    };
  if (!question.input)
    return {
      tell: said(
        'They went to Kipi to answer. The reply is private from you: query {type: "Question"} says whether this still waits.',
      ),
    };
  const given = replyOf(question, acceptedContent(call.ctx.mcpReq.inputResponses, KEY, Given) ?? {});
  if (!given) return { answer };
  const saved = await save(call, run, question, given);
  if (!saved.ok) return { answer: saved };
  return { answer: { ok: true, value: { status: "answered", reply: given, saved: saved.value } } as const };
}
