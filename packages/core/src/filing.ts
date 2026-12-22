import { str } from "./note.ts";
import type { Fields } from "./note.ts";
import { pathKey } from "./paths.ts";
import { BUILT_IN_TYPES, validate } from "./schema.ts";
import type { Manifest, TypeSpec } from "./schema.ts";

/** The catch-all: what a note is saved as when nobody picked its type, so the only one worth second-guessing. */
const CATCH_ALL = "Fact";

export interface Fit {
  readonly type: string;
  readonly why: string;
}

/** Kipi's own working notes. A Fact among them is odd, but it isn't one of these. */
const OWN = new Set([CATCH_ALL, "Me", "Settings", "InboxItem", "Question"]);

const folderOf = (path: string) => pathKey(path).split("/").slice(0, -1).join("/");

/** What only a note of this type carries: the fields it requires and the ones that name it. One alone is too common. */
function signature(spec: TypeSpec): Array<string> {
  const required = Object.entries(spec.fields).flatMap(([field, { required: must }]) =>
    must ? [field] : [],
  );
  const own = [...new Set([...required, ...(spec.key ?? [])])].filter((field) => field !== "title");
  return own.length > 1 || spec.key?.length === 1 ? own : [];
}

/**
 * The type a plain Fact should have had, from where it is or the fields it holds. A question that asks for every note
 * of a kind misses a note filed as a Fact, and nothing else in the record says so.
 */
export function betterType(path: string, data: Partial<Fields>, manifest: Manifest | null): Fit | undefined {
  if (str(data["type"]) !== CATCH_ALL) return undefined;
  const types = Object.entries({ ...BUILT_IN_TYPES, ...manifest?.types }).filter(([name]) => !OWN.has(name));
  const [home, shared] = types.flatMap(([name, { folder }]) =>
    folder && pathKey(folder) === folderOf(path) ? [{ name, folder }] : [],
  );
  if (home && !shared)
    return { type: home.name, why: `it is in ${home.folder}/, the folder for ${home.name} notes` };
  const fits = types.filter(([name, spec]) => {
    const own = signature(spec);
    return (
      spec.held &&
      own.length > 0 &&
      own.every((field) => data[field] !== undefined && data[field] !== null && data[field] !== "") &&
      validate(manifest ?? { schema_version: 1, types: {} }, { ...data, type: name }).every(
        ({ field }) => field === "id",
      )
    );
  });
  const [only, another] = fits;
  return only && !another
    ? { type: only[0], why: `it holds ${signature(only[1]).join(" and ")}, as a ${only[0]} does` }
    : undefined;
}
