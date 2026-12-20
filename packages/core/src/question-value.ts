import { deepEqual } from "./patch.ts";
export const empty = (value: unknown) => value === undefined || value === null || value === "";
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

export const sameValue = (a: unknown, b: unknown) =>
  empty(a) || empty(b) ? empty(a) && empty(b) : deepEqual(a, b);
