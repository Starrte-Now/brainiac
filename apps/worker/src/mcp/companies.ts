import { CompanyCall, TOOLS } from "@kipi/base";
import type { Agent, Answer, Member } from "@kipi/base";
import type { Role } from "@kipi/core";
import { type } from "arktype";

import type { Via } from "../base.ts";

export interface CompanyRecord {
  tool(via: Via, name: string, args: unknown): Promise<Answer>;
}

export interface TheirCompany {
  readonly id: string;
  readonly name: string;
  readonly role: Role;
  readonly rev: number;
  readonly record: CompanyRecord;
}

export interface CompanyCaller {
  readonly userId: string;
  /** What the person let this agent do, or why it may not work in companies. */
  readonly agent: Agent | { readonly error: string };
  readonly companies: ReadonlyArray<TheirCompany>;
  readonly origin: string;
}

/** Tools that work through the person's own laptop, extension or account, which a company's record has none of. */
const OWN_RECORD: Readonly<Record<string, string>> = {
  company: "Call the other tool directly: company runs it in the company you name.",
  fill_form:
    "Call fill_form in the person's own record, with the values from here: their extension looks for it there.",
  log: "The work diary is the person's own. Update the company's project note instead.",
  report: "Call report directly, not in a company.",
};

const fail = (error: string): Answer => ({ ok: false, error });

const HOW =
  "Run a tool in one: company {company, tool, args}. Start with tool describe, or draft {kind: form, page} for a form. A viewer reads, an editor changes facts, and goals and anything checked wait for an owner.";

/**
 * One call of the `company` tool: finds the company among the person's own, and runs the tool in its record as them,
 * held to their role there and to what they let this agent do. Which record an answer is from is always in it.
 */
export async function callCompany(
  args: unknown,
  { userId, agent, companies, origin }: CompanyCaller,
): Promise<Answer> {
  const call = CompanyCall(args);
  if (call instanceof type.errors) return fail(call.summary);
  if ("error" in agent) return fail(agent.error);
  const listed = companies.map(({ id, name, role }) => ({ id, name, role }));
  const { company: wanted, tool } = call;
  if (!wanted) {
    if (tool) return fail("Say which company: call company with nothing to list them.");
    return {
      ok: true,
      value: {
        companies: listed,
        message: listed.length > 0 ? HOW : `They are in no company yet. They can start one at ${origin}/.`,
      },
    };
  }
  const key = wanted.trim().toLowerCase();
  const named = companies.filter(({ id, name }) => id === wanted.trim() || name.toLowerCase() === key);
  const [company, another] = named;
  if (!company) return fail(`They are in no company called ${wanted}. Theirs: ${JSON.stringify(listed)}.`);
  if (another) return fail(`More than one is called ${wanted}. Use its id: ${JSON.stringify(listed)}.`);
  if (!tool) return fail("Say which tool to run there, like describe.");
  const refused = Object.hasOwn(OWN_RECORD, tool) ? OWN_RECORD[tool] : undefined;
  if (refused !== undefined) return fail(refused);
  if (!Object.hasOwn(TOOLS, tool)) return fail(`No tool named ${tool}.`);
  const member: Member = { userId, role: company.role, rev: company.rev };
  // Links in the answer, like one to approve a change, open the company's pages.
  const via: Via = { member, agent, origin: `${origin}/c/${company.id}` };
  const answer = await company.record.tool(via, tool, call.args ?? {});
  if (!answer.ok) return fail(`In ${company.name}: ${answer.error}`);
  return { ...answer, value: { company: company.name, role: company.role, answer: answer.value } };
}
