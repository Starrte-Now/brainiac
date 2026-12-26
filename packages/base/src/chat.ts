import { CLIENT_CAPABILITIES_META_KEY } from "@modelcontextprotocol/server";
import type { ServerContext } from "@modelcontextprotocol/server";

import type { Answer } from "./tools.ts";

export interface ChatCall {
  readonly name: string;
  readonly args: unknown;
  readonly ctx: ServerContext;
  /** Nobody is there to answer, as when a laptop files the inbox by itself. */
  readonly unattended: boolean;
}

export type Run = (name: string, args: unknown) => Promise<Answer>;

const isObject = (value: unknown): value is object => typeof value === "object" && value !== null;

/** Whether this call's client can show the person a form or a link. Each call says so for itself. */
export function canShow(kind: "form" | "url", { ctx, unattended }: ChatCall): boolean {
  const { envelope } = ctx.mcpReq;
  const can =
    envelope && CLIENT_CAPABILITIES_META_KEY in envelope ? envelope[CLIENT_CAPABILITIES_META_KEY] : undefined;
  const shows = isObject(can) && "elicitation" in can ? can.elicitation : undefined;
  return !unattended && isObject(shows) && kind in shows;
}

const argsIn = (args: unknown) => (isObject(args) && "args" in args && isObject(args.args) ? args.args : {});

/** Whether a call runs this tool, by itself or in the company it names. */
export const runs = ({ name, args }: ChatCall, tool: string): boolean =>
  name === "company" ? isObject(args) && "tool" in args && args.tool === tool : name === tool;

/** The same call with more arguments, given to the tool it really runs. */
export function adding({ name, args }: ChatCall, more: object): object {
  if (name !== "company") return { ...(isObject(args) && args), ...more };
  return { ...(isObject(args) && args), args: { ...argsIn(args), ...more } };
}

/** Runs another tool in the same record as a call: the person's, or the company's it named. */
export const beside = ({ name, args }: ChatCall, run: Run, tool: string, given: object) =>
  name === "company" ? run(name, { ...(isObject(args) && args), tool, args: given }) : run(tool, given);

export const said = (text: string, isError = false) => ({
  content: [{ type: "text" as const, text }],
  ...(isError && { isError }),
});
