import { deepEqual } from "./patch.ts";
export const empty = (value: unknown) => value === undefined || value === null || value === "";
/** A field's value; `sections.writing` reaches into a mapping. */
export const valueAt = (data: Readonly<Record<string, unknown>>, field: string): unknown =>
  field
    .split(".")
    .reduce<unknown>(
      (at, key) =>
        typeof at === "object" && at !== null && Object.hasOwn(at, key)
          ? (at as Readonly<Record<string, unknown>>)[key]
          : undefined,
      data,
    );

/** Exactly equal, absent and empty as one: a field empty when asked and still empty hasn't changed, a new case has. */
export const sameValue = (a: unknown, b: unknown) =>
  empty(a) || empty(b) ? empty(a) && empty(b) : deepEqual(a, b);
