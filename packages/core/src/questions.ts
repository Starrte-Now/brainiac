import { str } from "./note.ts";
import { empty, sameValue, valueAt } from "./question-value.ts";
import { deepEqual } from "./patch.ts";
import type { PatchOp, YamlValue } from "./patch.ts";
import { fieldOf, resolver, show, usedBy } from "./review.ts";
import type { ReviewNote } from "./review.ts";
import { BUILT_IN_TYPES } from "./schema.ts";
import type { Manifest } from "./schema.ts";

export interface QuestionNote extends ReviewNote {
  readonly class?: "normal" | "sensitive";
}

export type Input =
  | { readonly kind: "date" | "number" | "text" | "boolean" }
  | { readonly kind: "choice"; readonly values: ReadonlyArray<string> };

export interface Question {
  readonly id: string;
  readonly kind: "found" | "asked";
  readonly noteId: string;
  readonly about?: string;
  readonly field?: string;
  readonly text: string;
  readonly why: string;
  readonly input: Input;
  readonly ongoing?: boolean;
  readonly current?: YamlValue;
  readonly suggested?: YamlValue;
  readonly deadline?: string;
  readonly sensitive: boolean;
  readonly filer?: true;
}

export type Reply =
  | { readonly value: YamlValue }
  | { readonly ongoing: true }
  | { readonly notApplicable: true };

export interface Edit {
  readonly noteId: string;
  readonly ops: ReadonlyArray<PatchOp>;
}

const QUESTION_CAP = 5;
const SOON_DAYS = 7;
const DAY_MS = 24 * 60 * 60_000;
const NOT_APPLICABLE = "not_applicable";

export { sameValue, valueAt };
const words = (field: string) => field.replaceAll("_", " ");
const labelOf = (note: ReviewNote) => str(note.data["title"]) ?? note.path;
function fill(template: string, note: ReviewNote, field: string): string {
  const valueOf = (name: string) => (name === "title" ? labelOf(note) : note.data[name]);
  const names = [...template.matchAll(/\{([\w.]+)\}/g)].map((m) => m[1] ?? "");
  if (names.some((name) => empty(valueOf(name)))) return `What's the ${words(field)} for ${labelOf(note)}?`;
  return template.replaceAll(/\{([\w.]+)\}/g, (_, name: string) => show(valueOf(name)));
}

type Spec = Manifest["types"][string];
type FieldSpec = Spec["fields"][string];

function inputOf(spec: FieldSpec | undefined): Input | undefined {
  if (spec?.values) return { kind: "choice", values: spec.values };
  const kind = spec?.kind ?? "text";
  return kind === "date" || kind === "number" || kind === "text" || kind === "boolean" ? { kind } : undefined;
}

function askedInput(spec: Spec | undefined, field: string, value: unknown): Input {
  const declared = field.includes(".") ? undefined : inputOf(spec?.fields[field]);
  if (declared) return declared;
  if (typeof value === "number") return { kind: "number" };
  if (typeof value === "boolean") return { kind: "boolean" };
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return { kind: "date" };
  return { kind: "text" };
}

const notApplicable = (note: ReviewNote): ReadonlyArray<unknown> => {
  const value = note.data[NOT_APPLICABLE];
  return Array.isArray(value) ? value : [];
};

export function findQuestions(
  notes: ReadonlyArray<QuestionNote>,
  manifest: Manifest | null,
  now: number,
): Array<Question> {
  const resolve = resolver(notes);
  const byId = new Map(notes.map((note) => [note.id, note]));
  const superseded = new Set(notes.flatMap((n) => [resolve(n, n.data["supersedes"])?.id ?? []].flat()));
  const used = usedBy(notes, now);
  const types: Manifest["types"] = { ...BUILT_IN_TYPES, ...manifest?.types };
  const specOf = (note: ReviewNote): Spec | undefined => {
    const type = str(note.data["type"]);
    return type !== undefined && Object.hasOwn(types, type) ? types[type] : undefined;
  };
  const reason = (note: ReviewNote): { why: string; deadline: string; from: QuestionNote } | undefined => {
    const apps = (used.get(note.id) ?? [])
      .flatMap((id) => [byId.get(id) ?? []].flat())
      .flatMap((app) => {
        const deadline = app.data["deadline"];
        return typeof deadline === "string" ? [{ app, deadline: deadline.slice(0, 10) }] : [];
      })
      .toSorted((a, b) => a.deadline.localeCompare(b.deadline));
    const [first] = apps;
    return (
      first && {
        why: `For ${labelOf(first.app)}, due ${first.deadline}`,
        deadline: first.deadline,
        from: first.app,
      }
    );
  };
  const sensitive = (...from: ReadonlyArray<QuestionNote | undefined>) =>
    from.some((note) => note?.class === "sensitive");

  const asked: Array<Question> = [];
  const covered = new Set<string>();
  for (const question of notes) {
    if (question.data["type"] !== "Question" || question.data["status"] !== "open") continue;
    const about = resolve(question, question.data["about"]);
    const field = about ? str(question.data["field"]) : undefined;
    if (about && field !== undefined && !sameValue(valueAt(about.data, field), question.data["was"]))
      continue;
    if (about && field !== undefined) covered.add(`${about.id}.${field}`);
    const was = question.data["was"];
    const suggested = question.data["suggested"];
    const why = str(question.data["why"]);
    const context = about && reason(about);
    asked.push({
      id: question.id,
      kind: "asked",
      noteId: about && field !== undefined ? about.id : question.id,
      ...(about && { about: about.id }),
      ...(field !== undefined && { field }),
      text: labelOf(question),
      why: why || context?.why || "Your agent asked",
      input:
        about && field !== undefined
          ? askedInput(specOf(about), field, valueAt(about.data, field) ?? suggested)
          : { kind: "text" },
      ...(!empty(was) && { current: was }),
      ...(!empty(suggested) && { suggested }),
      ...(context && { deadline: context.deadline }),
      sensitive: sensitive(question, about, why ? undefined : context?.from),
      ...(question.data["from"] === "filer" && { filer: true }),
    });
  }

  const found: Array<Question> = [];
  for (const note of notes) {
    const type = str(note.data["type"]);
    const spec = specOf(note);
    if (!spec || type === "Question" || type === "InboxItem" || superseded.has(note.id)) continue;
    const skipped = notApplicable(note);
    for (const [field, fieldSpec] of Object.entries(spec.fields)) {
      if (!(fieldSpec.ask ?? fieldSpec.required) || !empty(fieldOf(note.data, field))) continue;
      if (skipped.includes(field) || covered.has(`${note.id}.${field}`)) continue;
      const input = inputOf(fieldSpec);
      if (!input) continue;
      const ongoing = field === "end" && Object.hasOwn(spec.fields, "current");
      if (ongoing && note.data["current"] === true) continue;
      const context = reason(note);
      found.push({
        id: `${note.id}.${field}`,
        kind: "found",
        noteId: note.id,
        field,
        text: fieldSpec.ask
          ? fill(fieldSpec.ask, note, field)
          : `What's the ${words(field)} for ${labelOf(note)}?`,
        why: context?.why ?? `Your ${type} has no ${words(field)} yet`,
        input,
        ...(ongoing && { ongoing }),
        ...(context && { deadline: context.deadline }),
        sensitive: sensitive(note, context?.from),
      });
    }
    if (type === "Letter" && !skipped.includes("status") && !covered.has(`${note.id}.status`)) {
      const owed = letterOwed(note, resolve, spec);
      if (owed)
        found.push({ ...owed.question, sensitive: sensitive(note, ...owed.names.map((id) => byId.get(id))) });
    }
  }
  return rank([...asked, ...found]);
}

const LETTER_ASKS: Readonly<Record<string, (who: string, app: string) => string>> = {
  "to-ask": (who, app) => `Have you asked ${who} for your letter for ${app}?`,
  requested: (who, app) => `Has ${who} sent your letter for ${app}?`,
  sent: (who, app) => `Does ${app} show ${who}'s letter as received?`,
};

function letterOwed(
  note: ReviewNote,
  resolve: ReturnType<typeof resolver>,
  spec: Spec,
): { readonly question: Omit<Question, "sensitive">; readonly names: ReadonlyArray<string> } | undefined {
  const status = str(note.data["status"]);
  const ask = status !== undefined && Object.hasOwn(LETTER_ASKS, status) ? LETTER_ASKS[status] : undefined;
  const application = resolve(note, note.data["for"]);
  if (!ask || application?.data["type"] !== "Application" || application.data["status"] === "decision")
    return undefined;
  const referee = resolve(note, note.data["referee"]);
  const input = inputOf(spec.fields["status"]);
  const values = input?.kind === "choice" ? input.values : [];
  const at = values.indexOf(status ?? "");
  const next = at === -1 ? undefined : values[at + 1];
  const deadline = str(application.data["deadline"])?.slice(0, 10);
  return {
    question: {
      id: `${note.id}.status`,
      kind: "found",
      noteId: note.id,
      field: "status",
      text: ask(referee ? labelOf(referee) : "your referee", labelOf(application)),
      why: `For ${labelOf(application)}${deadline ? `, due ${deadline}` : ""}`,
      input: input ?? { kind: "text" },
      ...(next !== undefined && { suggested: next }),
      ...(deadline !== undefined && { deadline }),
    },
    names: [application.id, ...(referee ? [referee.id] : [])],
  };
}

function rank(questions: ReadonlyArray<Question>): Array<Question> {
  return questions
    .map((question, i) => ({ question, i }))
    .toSorted(
      (a, b) =>
        (a.question.deadline ?? "9999").localeCompare(b.question.deadline ?? "9999") ||
        (a.question.kind === "asked" ? 0 : 1) - (b.question.kind === "asked" ? 0 : 1) ||
        a.i - b.i,
    )
    .map(({ question }) => question);
}

export function askNow<T extends Pick<Question, "deadline">>(
  questions: ReadonlyArray<T>,
  now: number,
  cap = QUESTION_CAP,
): Array<T> {
  const soon = new Date(now + SOON_DAYS * DAY_MS).toISOString().slice(0, 10);
  return questions.filter((q, i) => i < cap || (q.deadline !== undefined && q.deadline <= soon));
}

/** What an answer is saved by. */
export type Answerable = Pick<Question, "id" | "kind" | "noteId" | "field" | "ongoing" | "current">;

export function answerEdits(question: Answerable, reply: Reply): Array<Edit> {
  const close = (status: "answered" | "not-applicable", answer?: YamlValue): Edit => ({
    noteId: question.id,
    ops: [
      { op: "set", path: ["status"], value: status },
      ...(answer === undefined ? [] : [{ op: "set", path: ["answer"], value: answer } as const]),
    ],
  });
  if ("notApplicable" in reply) {
    if (question.kind === "asked") return [close("not-applicable")];
    if (question.field === undefined) return [];
    return [
      { noteId: question.noteId, ops: [{ op: "append", path: [NOT_APPLICABLE], value: question.field }] },
    ];
  }
  if ("ongoing" in reply) {
    if (!question.ongoing) return [];
    return [{ noteId: question.noteId, ops: [{ op: "set", path: ["current"], value: true }] }];
  }
  if (question.field === undefined) return [close("answered", reply.value)];
  if (question.kind === "asked" && question.current !== undefined && deepEqual(question.current, reply.value))
    return [close("answered", reply.value)];
  return [
    { noteId: question.noteId, ops: [{ op: "set", path: question.field.split("."), value: reply.value }] },
  ];
}

export const questionLine = (question: Question) => `${question.text} (${question.why})`;
