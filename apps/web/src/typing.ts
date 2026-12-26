import { validate } from "@kipi/core";
import type { Manifest } from "@kipi/core";

import { typeSpec } from "./fields.ts";
import { choiceLabel, plainly } from "./names.ts";

type Values = Readonly<Record<string, string>>;

export interface Asked {
  readonly name: string;
  readonly label: string;
  readonly as: "text" | "number" | "date" | "month" | "choice";
  readonly example?: string;
  readonly optional?: true;
  readonly hint?: string;
}

interface Typed {
  readonly type: string;
  readonly label: string;
  /** Only what the thing is no use without. Its own page has the rest. */
  readonly asks: ReadonlyArray<Asked>;
  /** What the note is called, where the person isn't asked. */
  readonly title?: (values: Values) => string;
  /** What is true of a new one without asking. */
  readonly also?: (values: Values) => Readonly<Record<string, string | boolean>>;
}

/** Under the note, as its text, and not one of its fields. */
const TEXT = "text";

const KINDS: ReadonlyArray<Typed> = [
  {
    type: "TestScore",
    label: "Test score",
    asks: [
      { name: "test", label: "Test", as: "choice" },
      { name: "overall", label: "Score", as: "number", example: "8.0" },
      { name: "date", label: "Taken on", as: "date" },
    ],
    title: ({ test = "", date = "" }) => `${choiceLabel(test)}, ${plainly(date.slice(0, 7))}`,
  },
  {
    type: "Education",
    label: "Degree",
    asks: [
      { name: "degree", label: "Degree", as: "text", example: "BSc Computer Science" },
      { name: "institution", label: "University or school", as: "text", example: "Northvale University" },
      { name: "end", label: "Finished", as: "month", optional: true },
      { name: "cgpa", label: "Grade", as: "number", example: "3.82", optional: true },
      { name: "scale", label: "Out of", as: "number", example: "4", optional: true },
    ],
    title: ({ degree = "", institution = "" }) => `${degree}, ${institution}`,
  },
  {
    type: "Role",
    label: "Job or volunteering",
    asks: [
      { name: "title", label: "What you did", as: "text", example: "Research assistant" },
      { name: "org", label: "Where", as: "text", example: "Northvale University" },
      { name: "start", label: "Started", as: "month" },
      { name: "end", label: "Ended", as: "month", optional: true, hint: "Leave it empty if you still do it" },
    ],
    also: ({ end = "" }) => (end === "" ? { current: true } : {}),
  },
  {
    type: "Application",
    label: "Application",
    asks: [
      { name: "title", label: "What you're applying to", as: "text", example: "TUM MSc Informatics" },
      { name: "kind", label: "Kind", as: "choice" },
      { name: "deadline", label: "Deadline", as: "date" },
    ],
    also: () => ({ status: "researching" }),
  },
  {
    type: "Project",
    label: "Project",
    asks: [
      { name: "title", label: "Name", as: "text", example: "BusKoi" },
      { name: "summary", label: "What it does", as: "text", optional: true },
    ],
  },
  {
    type: "Award",
    label: "Award",
    asks: [
      { name: "title", label: "Award", as: "text", example: "Dean's List" },
      { name: "issuer", label: "Who gave it", as: "text", example: "Northvale University" },
      { name: "date", label: "When", as: "date" },
    ],
  },
  {
    type: "Fact",
    label: "Something else",
    asks: [
      { name: "title", label: "What is it?", as: "text", example: "Swimming certificate" },
      { name: TEXT, label: "Anything to remember about it", as: "text", optional: true },
    ],
  },
];

/** What can be typed in: what Kipi knows, and any of these the person's own record has since learned. */
export const kindsToType = (manifest: Manifest | null) =>
  KINDS.filter(({ type }) => typeSpec(manifest, type) !== undefined);

export const choicesOf = (manifest: Manifest | null, type: string, field: string) =>
  (typeSpec(manifest, type)?.fields[field]?.values ?? []).map((value) => ({
    value,
    label: choiceLabel(value),
  }));

export interface Typing {
  readonly type: string;
  readonly fields: Readonly<Record<string, string | number | boolean>>;
  readonly text: string;
}

/** The note as the record takes it, or what to put right, and in which field. */
export function typedNote(
  manifest: Manifest | null,
  kind: Typed,
  given: Values,
  id: string,
): Typing | { readonly field: string; readonly problem: string } {
  const values = Object.fromEntries(Object.entries(given).map(([name, value]) => [name, value.trim()]));
  const fields: Record<string, string | number | boolean> = {};
  for (const { name, as, optional, label } of kind.asks) {
    const value = values[name] ?? "";
    if (value === "") {
      if (optional) continue;
      return { field: name, problem: `Fill in “${label}” first.` };
    }
    if (name === TEXT) continue;
    // Half of Europe writes 8,5.
    const number = as === "number" ? Number(value.replace(",", ".")) : undefined;
    if (number !== undefined && !Number.isFinite(number))
      return {
        field: name,
        problem: `${label} should be a number, like ${kind.asks.find((a) => a.name === name)?.example ?? "8"}.`,
      };
    fields[name] = number ?? value;
  }
  const typed = { ...fields, ...kind.also?.(values), title: kind.title?.(values) ?? fields["title"] ?? "" };
  const wrong = validate(manifest ?? { schema_version: 1, types: {} }, { ...typed, id, type: kind.type })[0];
  if (wrong) {
    const asked = kind.asks.find(({ name }) => name === wrong.field);
    return { field: asked?.name ?? "", problem: `${asked?.label ?? "This"} doesn't look right. Check it.` };
  }
  return { type: kind.type, fields: typed, text: values[TEXT] ?? "" };
}
