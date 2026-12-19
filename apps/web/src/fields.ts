// The note form: which fields a note shows, and how one edit becomes the note's next raw text. An edit patches
// only the YAML node of its field (`patch` in @brainiac/core), so every other byte of the note stays as written,
// comments and quoting included. Input is checked against the type's schema before anything is sent.
import {
  BUILT_IN_TYPES,
  NO_MANIFEST,
  parseNote,
  patch,
  splitNote,
  validate,
  verifiedFields,
} from "@brainiac/core";
import type { Manifest, PlanItem, YamlValue } from "@brainiac/core";
import type { SyncClient } from "@brainiac/sync";

type Types = Manifest["types"];
export type FieldSpec = Types[string]["fields"][string];
type Kind = NonNullable<FieldSpec["kind"]>;

export interface Field {
  readonly name: string;
  readonly spec: FieldSpec;
  readonly value: unknown;
  /** Lists, mappings and requirements show as text; editing them waits for a form of their own. */
  readonly editable: boolean;
  /** The person checked this value (the note's `verified` block names it), as the overview counts it. */
  readonly checked: boolean;
  readonly reference?: "project" | "source";
}

/** Front-matter every note has, shown in the pane's header rather than the form; `verified` shows as each field's mark. */
const HEADER = new Set(["id", "type", "verified"]);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A field's kind read from its value, for notes whose type has no schema. */
function inferred(value: unknown): FieldSpec {
  if (typeof value === "number") return { kind: "number" };
  if (typeof value === "boolean") return { kind: "boolean" };
  if (Array.isArray(value)) return { kind: "list" };
  if (typeof value === "object" && value !== null) return { kind: "mapping" };
  if (typeof value === "string" && DATE.test(value)) return { kind: "date" };
  return { kind: "text" };
}

const kindOf = (spec: FieldSpec): Kind | "choice" => (spec.values ? "choice" : (spec.kind ?? "text"));

/** The type's schema: the record's manifest, then the built-in types every record has. */
export function typeSpec(manifest: Manifest | null, type: unknown): Types[string] | undefined {
  const types: Types = { ...BUILT_IN_TYPES, ...manifest?.types };
  return typeof type === "string" && Object.hasOwn(types, type) ? types[type] : undefined;
}

/**
 * The fields a note's form shows: its type's schema fields in the manifest's order, then any other key the note
 * has. A type without a schema shows the note's own keys, each with the kind its value has.
 */
export function fieldsOf(data: Readonly<Record<string, unknown>>, manifest: Manifest | null): Array<Field> {
  const declared = typeSpec(manifest, data["type"])?.fields ?? {};
  const names = [
    ...(Object.hasOwn(declared, "title") ? [] : ["title"]),
    ...Object.keys(declared),
    ...Object.keys(data).filter((key) => !Object.hasOwn(declared, key)),
  ].filter((name, i, all) => !HEADER.has(name) && all.indexOf(name) === i);
  const checked = new Set(verifiedFields(data));
  return names.map((name) => {
    const spec = declared[name] ?? inferred(data[name] ?? "");
    const kind = kindOf(spec);
    return {
      name,
      ...(data["type"] === "ProjectClaim" &&
        (name === "project" || name === "source") && { reference: name }),
      spec,
      value: data[name],
      editable: kind !== "list" && kind !== "mapping" && kind !== "requirements",
      checked: checked.has(name) && data[name] !== undefined,
    };
  });
}

/** What an input shows for a value. */
export function inputOf(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * A value a form can't edit, as a person reads it: a list as its items, a mapping as `key value` pairs, and a
 * source as the document and page it points to, one per line.
 */
export function shownOf(value: unknown): string {
  if (Array.isArray(value)) return value.map(shownOf).join(value.some(isRecord) ? "\n" : ", ");
  if (isRecord(value)) {
    const { resource, page } = value;
    if (typeof resource === "string")
      return `${resource.split("/").at(-1)}${typeof page === "number" ? `, page ${page}` : ""}`;
    return Object.entries(value)
      .map(([key, v]) => `${key} ${shownOf(v)}`)
      .join(", ");
  }
  return inputOf(value);
}

/** What the person typed, as the value to store; `undefined` clears the field. */
function valueOf(spec: FieldSpec, input: string | boolean): YamlValue | undefined | { issue: string } {
  if (typeof input === "boolean") return input;
  const text = input.trim();
  if (text === "") return undefined;
  if (kindOf(spec) !== "number") return input;
  const number = Number(text);
  return Number.isFinite(number) ? number : { issue: "must be a number" };
}

export type Edited = { readonly raw: string } | { readonly issue: string };

/**
 * The note's next raw text with `field` set to what the person typed, or what is wrong with the input. Checked
 * with the record's own validator: against the type's schema when the manifest has one, otherwise against the
 * kind the field's current value has.
 */
export function editField(
  raw: string,
  manifest: Manifest | null,
  field: Field,
  input: string | boolean,
): Edited {
  const value = valueOf(field.spec, input);
  if (typeof value === "object" && value !== null && "issue" in value)
    return { issue: `${field.name} ${String(value.issue)}.` };
  const { data } = parseNote(raw);
  const next: Record<string, unknown> = { ...data };
  if (value === undefined) delete next[field.name];
  else next[field.name] = value;
  // Without a schema for the type, check this one field as a type of its own.
  const schema: Manifest = typeSpec(manifest, data["type"])
    ? (manifest ?? NO_MANIFEST)
    : {
        schema_version: 1,
        types: { [String(data["type"] ?? "Note")]: { version: 1, fields: { [field.name]: field.spec } } },
      };
  const issue = validate(schema, { ...next, type: next["type"] ?? "Note" }).find(
    (i) => i.field === field.name,
  );
  if (issue) return { issue: issue.message };
  const op =
    value === undefined
      ? ({ op: "unset", path: [field.name] } as const)
      : ({ op: "set", path: [field.name], value } as const);
  return { raw: patch(raw, [op]) };
}

/** A note's text at a revision: what an edit was made on. */
export interface Base {
  readonly rev: number;
  readonly raw: string;
}

/**
 * An online save the record held for the person's passkey: the plan it asked them to sign, and the same edit (the
 * same text on the same base) sent again citing the approval they made over it. Held in memory only: nothing
 * about a sensitive note's edit is written on the device (contract §5).
 */
export interface Approval {
  readonly planHash: string;
  readonly items: ReadonlyArray<PlanItem>;
  readonly resend: (approvalId: string) => Promise<Saved>;
}

/**
 * An online save's answer: what the record now has, why it wasn't saved (with the plan to sign, when the
 * person's passkey would let it through), or undefined when nothing changed.
 */
export type Saved = Base | { readonly error: string; readonly approval?: Approval } | undefined;

/**
 * Saves a sensitive note's edit online only, straight to the record (`POST /api/notes/<id>`), one at a time per
 * note. `edit` turns the base into the new text; the base is `base` when given (the text a draft was typed over,
 * so a note changed since is a conflict, never an overwrite), otherwise the latest text the tab knows, so a
 * field edit made while an earlier one is on its way builds on it. Edits that change nothing aren't sent.
 */
export type SaveOnline = (noteId: string, edit: (raw: string) => string, base?: Base) => Promise<Saved>;

/**
 * A sensitive note's edits never enter the sync client: its queue (pending and blocked edits, with their text)
 * is written to this device's IndexedDB, and sensitive notes are cached only on a device the person marked as
 * theirs (contract §5). The client's queue can't drop an entry either, since the record waits for every number.
 */
export const savesOnline = (client: SyncClient, noteId: string): boolean =>
  client.state.remote.get(noteId)?.class === "sensitive";

/**
 * The note's next raw text with its `index`th requirement ticked (`done: true`) or unticked, or why not: only a
 * manual requirement is ticked, and only the one the person saw (`need`), so a list changed elsewhere meanwhile
 * never ticks the wrong item. Unticking removes `done`, leaving the note as it was before the tick.
 */
export function tickRequirement(raw: string, index: number, need: string, done: boolean): Edited {
  const requirements = parseNote(raw).data["requirements"];
  const item: unknown = Array.isArray(requirements) ? requirements[index] : undefined;
  if (typeof item !== "object" || item === null || !("need" in item) || item.need !== need)
    return { issue: "The requirements changed meanwhile. Look again before ticking." };
  if (!("check" in item) || item.check !== "manual")
    return { issue: "Only a manual requirement is ticked; the others pass on your notes." };
  const path = ["requirements", index, "done"];
  return { raw: patch(raw, [done ? { op: "set", path, value: true } : { op: "unset", path }]) };
}

/**
 * Sends one front-matter edit (`edit` turns the note's text into the next) as the person's change to the note:
 * through the sync client (the record's mutation path), or online only for a sensitive note. Resolves to what is
 * wrong with the input, or why it wasn't saved; nothing is sent for input `edit` refuses.
 */
export async function commitEdit(
  client: SyncClient,
  noteId: string,
  edit: (raw: string) => Edited,
  online: SaveOnline,
): Promise<string | undefined> {
  const base = client.working(noteId);
  if (base === undefined) return "This note is gone.";
  const edited = edit(base);
  if ("issue" in edited) return edited.issue;
  // Online, whether it changes anything is judged in order against the latest text the record accepted: the
  // client's copy lags an earlier save still on its way, so typing back its old value is still a change.
  if (savesOnline(client, noteId)) {
    const saved = await online(noteId, (latest) => {
      const again = edit(latest);
      return "raw" in again ? again.raw : latest;
    });
    return saved && "error" in saved ? saved.error : undefined;
  }
  if (edited.raw !== base) client.edit(noteId, edited.raw, base);
  return undefined;
}

/** Sends one field edit as the person typed it (`commitEdit`), checked against the type's schema first. */
export const commitField = (
  client: SyncClient,
  noteId: string,
  manifest: Manifest | null,
  field: Field,
  input: string | boolean,
  online: SaveOnline,
): Promise<string | undefined> =>
  commitEdit(client, noteId, (raw) => editField(raw, manifest, field, input), online);

/** The note with `body` as its body: the front-matter's bytes stay exactly as they are, never re-serialized. */
export const withBody = (raw: string, body: string): string => raw.slice(0, splitNote(raw).bodyStart) + body;

/** The note's body, as the editor edits it. */
export const bodyOf = (raw: string): string => splitNote(raw).body;

/** A type's name as people read it: TestScore reads as Test Score. */
export const typeLabel = (type: string) => type.replaceAll(/(?<=[a-z])(?=[A-Z])/g, " ");
