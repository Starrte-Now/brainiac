import { isYamlList, patch } from "@kipi/core";
import type { Fields, Manifest, PatchOp, YamlValue } from "@kipi/core";
import { useId } from "react";

import { fieldsOf } from "../fields.ts";
import type { Field } from "../fields.ts";
import { Pick } from "./Pick.tsx";

const kindOf = ({ spec }: Field) => (spec.values ? "choice" : (spec.kind ?? "text"));
/** Set by Kipi or by an agent, never typed here. */
const NOT_TYPED = new Set(["title", "account", "sources", "file", "extracted", "proves", "packet"]);

const isWords = (value: YamlValue | undefined) =>
  value === undefined || (isYamlList(value) && value.every((item) => typeof item === "string"));

/** What a person can fill in on a note of this type: plain values, and lists of words. */
export const typedFields = (data: Fields, manifest: Manifest | null): Array<Field> =>
  fieldsOf(data, manifest).filter((field) => {
    const kind = kindOf(field);
    if (NOT_TYPED.has(field.name) || kind === "relation" || kind === "requirements" || kind === "mapping")
      return false;
    return kind !== "list" || isWords(field.value);
  });

export const textOf = (value: YamlValue | undefined): string =>
  value === undefined || value === null
    ? ""
    : isYamlList(value)
      ? value.map(String).join(", ")
      : typeof value === "object"
        ? ""
        : String(value);

/** What was typed as the field holds it: `undefined` for nothing, and the text itself where it fits no kind. */
export function valueOf(field: Field, text: string): YamlValue | undefined {
  const typed = text.trim();
  if (typed === "") return undefined;
  switch (kindOf(field)) {
    case "number":
      return Number.isFinite(Number(typed)) ? Number(typed) : typed;
    case "boolean":
      return typed === "true";
    case "list":
      return typed
        .split(",")
        .map((word) => word.trim())
        .filter(Boolean);
    default:
      return typed;
  }
}

/** The note's text with every changed field set, and nothing else touched. */
export function withFields(raw: string, fields: ReadonlyArray<Field>, form: FormData): string {
  const ops = fields.flatMap((field): Array<PatchOp> => {
    const text = form.get(field.name);
    if (typeof text !== "string" || text === textOf(field.value)) return [];
    const value = valueOf(field, text);
    return [
      value === undefined ? { op: "unset", path: [field.name] } : { op: "set", path: [field.name], value },
    ];
  });
  return patch(raw, ops);
}

export function filled(fields: ReadonlyArray<Field>, form: FormData): Fields {
  return Object.fromEntries(
    fields.flatMap((field) => {
      const text = form.get(field.name);
      const value = typeof text === "string" ? valueOf(field, text) : undefined;
      return value === undefined ? [] : [[field.name, value]];
    }),
  );
}

export const labelOf = (name: string) => name.replaceAll("_", " ");

export function CompanyField({ field, disabled }: { readonly field: Field; readonly disabled?: boolean }) {
  const id = useId();
  const { name, spec, value } = field;
  const kind = kindOf(field);
  const choices = kind === "boolean" ? ["true", "false"] : spec.values;
  const text = textOf(value);
  return (
    <label htmlFor={id}>
      <span className="field-name">
        {labelOf(name)}
        {spec.required ? " *" : ""}
      </span>
      {choices ? (
        <Pick
          id={id}
          name={name}
          initial={text}
          disabled={disabled}
          required={spec.required ?? false}
          options={[
            { value: "", label: spec.required ? "Choose one" : "Not set" },
            ...(text && !choices.includes(text) ? [text] : []).map((kept) => ({ value: kept, label: kept })),
            ...choices.map((choice) => ({
              value: choice,
              label: kind === "boolean" ? (choice === "true" ? "Yes" : "No") : choice,
            })),
          ]}
        />
      ) : (
        <input
          id={id}
          name={name}
          defaultValue={text}
          disabled={disabled}
          required={spec.required}
          type={name === "email" ? "email" : "text"}
          spellCheck={name === "email" ? false : undefined}
          autoComplete="off"
          inputMode={kind === "number" ? "decimal" : undefined}
          placeholder={
            spec.example === undefined ? undefined : `e.g. ${String(spec.example).replaceAll(/[[\]]/g, "")}`
          }
        />
      )}
    </label>
  );
}
