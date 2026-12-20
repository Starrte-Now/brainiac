import { deepEqual } from "./patch.ts";

export { valueAt } from "./note.ts";

export const empty = (value: unknown) => value === undefined || value === null || value === "";

export const sameValue = (a: unknown, b: unknown) =>
  empty(a) || empty(b) ? empty(a) && empty(b) : deepEqual(a, b);
