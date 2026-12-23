import type { ToolName } from "./tools.ts";

/** The tools that change nothing in the record, so an agent may run several at once. Loads nothing: the CLI starts with it. */
export const READS: ReadonlySet<string> = new Set([
  "describe",
  "query",
  "get",
  "search",
  "related",
  "ask",
  "draft",
  "photos",
] satisfies ReadonlyArray<ToolName>);
