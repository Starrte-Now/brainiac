import { parseRequirement } from "@kipi/core";
import type { Requirement } from "@kipi/core";

import { typeLabel } from "./fields.ts";
import { choiceLabel, plainly } from "./names.ts";

/** What a check asks for besides its bound: which kind of note, not how good it has to be. */
const RULES = new Set(["type", "field", "gte", "lte", "gt", "lt", "valid_on", "count_gte", "for", "status"]);

/** A word in the middle of a sentence. Names written in capitals keep them. */
const within = (words: string) =>
  /^[A-Z][a-z]/.test(words) ? words.charAt(0).toLowerCase() + words.slice(1) : words;

/** Why an application still misses something, as a person would say it. The record's own wording is for agents. */
export function gapOf({ why = "" }: Pick<Requirement, "why">, item: unknown): string {
  const parsed = parseRequirement(item);
  if ("invalid" in parsed || parsed.check === "manual" || !why.startsWith("No "))
    return why.replaceAll(/\b\d{4}-\d{2}-\d{2}\b/g, plainly);
  const { check } = parsed;
  const which = Object.entries(check)
    .filter(([key]) => !RULES.has(key))
    .map(([, value]) => within(choiceLabel(String(value))));
  const thing =
    check.type === "TestScore"
      ? "result"
      : check.type === "Document" && which.length > 0
        ? ""
        : within(typeLabel(check.type));
  const state = typeof check["status"] === "string" ? within(choiceLabel(check["status"])) : "in your record";
  const wanted = check.count_gte ?? 1;
  return `No ${[...which, thing, state].filter(Boolean).join(" ")} yet${wanted > 1 ? `. It needs ${wanted}.` : "."}`;
}
