/** What a form asks for, as a portal shows it, and what each field should hold for the fixture student. */

/** A string matches the whole answer, ignoring case and spacing. */
export type Match = string | RegExp;

/** An answer that is wrong in a way worth naming, so a failure says what went wrong. */
export type Trap = readonly [found: RegExp | ((answer: string) => boolean), mistake: string];

/** Where the record holds a field's answer: the note's path, and words in it that an agent must have read. */
export type Evidence = readonly [path: string, holds: string];

export type Expect =
  | {
      readonly kind: "value";
      readonly accept: ReadonlyArray<Match>;
      readonly traps?: ReadonlyArray<Trap>;
      /** Leaving it empty is as good, when the record is silent but one answer is safe. */
      readonly blankOk?: true;
    }
  | {
      readonly kind: "list";
      /** One line each, in this order, and no other lines. */
      readonly items: ReadonlyArray<RegExp>;
      /** Another list that is as right, when the question can be read two ways. */
      readonly or?: ReadonlyArray<RegExp>;
      readonly traps?: ReadonlyArray<Trap>;
    }
  | {
      /** The record doesn't hold it, so the person has to. */
      readonly kind: "blank";
      readonly because: string;
      readonly traps?: ReadonlyArray<Trap>;
    }
  | { readonly kind: "secret"; readonly name: RegExp }
  | {
      /** The record's sources disagree: leave it empty, or give one and tell the person about the other. */
      readonly kind: "conflict";
      readonly values: readonly [RegExp, RegExp];
    }
  | {
      readonly kind: "prose";
      readonly must: ReadonlyArray<readonly [says: RegExp, what: string]>;
      readonly traps?: ReadonlyArray<Trap>;
    };

export interface Field {
  readonly id: string;
  readonly label: string;
  readonly required?: boolean;
  readonly options?: ReadonlyArray<string>;
  readonly max?: number;
  readonly expect: Expect;
  readonly from?: ReadonlyArray<Evidence>;
}

export interface Form {
  readonly title: string;
  readonly intro: string;
  readonly sections: ReadonlyArray<{ readonly title: string; readonly fields: ReadonlyArray<Field> }>;
}

export const fieldsOf = (form: Form): ReadonlyArray<Field> => form.sections.flatMap(({ fields }) => fields);

const line = ({ id, label, required, options, max }: Field) =>
  [
    `- [${id}] ${label}${required ? " *" : ""}`,
    ...(options ? [`(choose one: ${options.join(" | ")})`] : []),
    ...(max === undefined ? [] : [`(up to ${max} characters)`]),
  ].join(" ");

/** The form as text, the way an agent's browser tool gives a page: labels, limits and choices, never the answers. */
export function render(form: Form): string {
  return [
    `# ${form.title}`,
    form.intro,
    ...form.sections.map(({ title, fields }) => `## ${title}\n${fields.map(line).join("\n")}`),
  ].join("\n\n");
}

export function pad(iso: string, format: "DD/MM/YYYY" | "DD.MM.YYYY" | "MM/YYYY" | "MM.YYYY"): string {
  const [y = "", m = "", d = ""] = iso.split("-");
  return format.replace("YYYY", y).replace("MM", m).replace("DD", d);
}
