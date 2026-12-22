import {
  BUILT_IN_TYPES,
  NO_MANIFEST,
  isFields,
  parseNote,
  patch,
  splitNote,
  str,
  validate,
  verifiedFields,
} from "@kipi/core";
import type { Fields, Manifest, PlanItem, YamlValue } from "@kipi/core";
import type { SyncClient } from "@kipi/sync";

type Types = Manifest["types"];
export type FieldSpec = Types[string]["fields"][string];
type Kind = NonNullable<FieldSpec["kind"]>;

export interface Field {
  readonly name: string;
  readonly spec: FieldSpec;
  readonly value: YamlValue | undefined;
  readonly editable: boolean;
  readonly checked: boolean;
  readonly reference?: "project" | "source";
}

const HEADER = new Set(["id", "type", "verified"]);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** A month or a year alone. The browser's date box shows one as empty, so it is edited as text. */
export const isPartDate = (value: unknown) => typeof value === "string" && /^\d{4}(?:-\d{2})?$/.test(value);

function inferred(value: unknown): FieldSpec {
  if (typeof value === "number") return { kind: "number" };
  if (typeof value === "boolean") return { kind: "boolean" };
  if (Array.isArray(value)) return { kind: "list" };
  if (typeof value === "object" && value !== null) return { kind: "mapping" };
  if (typeof value === "string" && DATE.test(value)) return { kind: "date" };
  return { kind: "text" };
}

const kindOf = (spec: FieldSpec): Kind | "choice" => (spec.values ? "choice" : (spec.kind ?? "text"));

export function typeSpec(manifest: Manifest | null, type: unknown): Types[string] | undefined {
  const types: Types = { ...BUILT_IN_TYPES, ...manifest?.types };
  return typeof type === "string" && Object.hasOwn(types, type) ? types[type] : undefined;
}

export function fieldsOf(data: Fields, manifest: Manifest | null): Array<Field> {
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

export function inputOf(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

export function shownOf(value: YamlValue | undefined): string {
  if (Array.isArray(value)) return value.map(shownOf).join(value.some(isFields) ? "\n" : ", ");
  if (isFields(value)) {
    const { resource, page } = value;
    if (typeof resource === "string")
      return `${resource.split("/").at(-1)}${typeof page === "number" ? `, page ${page}` : ""}`;
    return Object.entries(value)
      .map(([key, v]) => `${key} ${shownOf(v)}`)
      .join(", ");
  }
  return inputOf(value);
}

function valueOf(
  spec: FieldSpec,
  input: string | boolean,
): string | boolean | number | undefined | { issue: string } {
  if (typeof input === "boolean") return input;
  const text = input.trim();
  if (text === "") return undefined;
  if (kindOf(spec) !== "number") return input;
  const number = Number(text);
  return Number.isFinite(number) ? number : { issue: "must be a number" };
}

export type Edited = { readonly raw: string } | { readonly issue: string };

export function editField(
  raw: string,
  manifest: Manifest | null,
  field: Field,
  input: string | boolean,
): Edited {
  const value = valueOf(field.spec, input);
  if (typeof value === "object") return { issue: `${field.name} ${value.issue}.` };
  const { data } = parseNote(raw);
  const next: Record<string, YamlValue> = { ...data };
  if (value === undefined) delete next[field.name];
  else next[field.name] = value;
  const schema: Manifest = typeSpec(manifest, data["type"])
    ? (manifest ?? NO_MANIFEST)
    : {
        schema_version: 1,
        types: { [str(data["type"]) ?? "Note"]: { version: 1, fields: { [field.name]: field.spec } } },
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

export interface Base {
  readonly rev: number;
  readonly raw: string;
}

export interface Approval {
  readonly planHash: string;
  readonly items: ReadonlyArray<PlanItem>;
  readonly resend: (approvalId: string) => Promise<Saved>;
}

export type Saved = Base | { readonly error: string; readonly approval?: Approval } | undefined;

export type SaveOnline = (noteId: string, edit: (raw: string) => string, base?: Base) => Promise<Saved>;

export const savesOnline = (client: SyncClient, noteId: string): boolean =>
  client.state.remote.get(noteId)?.class === "sensitive";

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

export const commitField = (
  client: SyncClient,
  noteId: string,
  manifest: Manifest | null,
  field: Field,
  input: string | boolean,
  online: SaveOnline,
): Promise<string | undefined> =>
  commitEdit(client, noteId, (raw) => editField(raw, manifest, field, input), online);

export const withBody = (raw: string, body: string): string => raw.slice(0, splitNote(raw).bodyStart) + body;

export const bodyOf = (raw: string): string => splitNote(raw).body;

export const typeLabel = (type: string) => type.replaceAll(/(?<=[a-z])(?=[A-Z])/g, " ");
