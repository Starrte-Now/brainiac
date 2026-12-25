import { str } from "./note.ts";
import type { Fields } from "./note.ts";
import { pathKey } from "./paths.ts";
import { BUILT_IN_TYPES, NO_MANIFEST, validate } from "./schema.ts";
import type { Manifest, TypeSpec } from "./schema.ts";

/** The catch-all: what a note is saved as when nobody picked its type, so the only one worth second-guessing. */
const CATCH_ALL = "Fact";

export interface Fit {
  readonly type: string;
  readonly why: string;
}

/** Kipi's own working notes. A Fact among them is odd, but it isn't one of these. */
const OWN = new Set([CATCH_ALL, "Me", "Settings", "InboxItem", "Question"]);

interface Kind {
  readonly name: string;
  readonly spec: TypeSpec;
  readonly folder: string | undefined;
  readonly signature: ReadonlyArray<string>;
}

const folderOf = (path: string) => pathKey(path).split("/").slice(0, -1).join("/");

/** What only a note of this type carries: the fields it requires and the ones that name it. One alone is too common. */
function signature(spec: TypeSpec): Array<string> {
  const required = Object.entries(spec.fields).flatMap(([field, { required: must }]) =>
    must ? [field] : [],
  );
  const own = [...new Set([...required, ...(spec.key ?? [])])].filter((field) => field !== "title");
  return own.length > 1 || spec.key?.length === 1 ? own : [];
}

const kindsOf = (manifest: Manifest): ReadonlyArray<Kind> =>
  Object.entries({ ...BUILT_IN_TYPES, ...manifest.types }).flatMap(([name, spec]) =>
    OWN.has(name)
      ? []
      : [{ name, spec, folder: spec.folder ? pathKey(spec.folder) : undefined, signature: signature(spec) }],
  );

/** The types a manifest allows, worked out once: a review asks for every plain Fact in the record. */
const KINDS = new WeakMap<Manifest, ReadonlyArray<Kind>>();

function kinds(manifest: Manifest): ReadonlyArray<Kind> {
  const known = KINDS.get(manifest) ?? kindsOf(manifest);
  KINDS.set(manifest, known);
  return known;
}

/**
 * The type a plain Fact should have had, from where it is or the fields it holds. A question that asks for every note
 * of a kind misses a note filed as a Fact, and nothing else in the record says so.
 */
export function betterType(path: string, data: Partial<Fields>, manifest: Manifest | null): Fit | undefined {
  if (str(data["type"]) !== CATCH_ALL) return undefined;
  const allowed = manifest ?? NO_MANIFEST;
  const types = kinds(allowed);
  const folder = folderOf(path);
  const [home, shared] = types.filter((kind) => kind.folder === folder);
  if (home && !shared)
    return { type: home.name, why: `it is in ${home.spec.folder}/, the folder for ${home.name} notes` };
  const [only, another] = types.filter(
    ({ name, spec, signature: own }) =>
      spec.held &&
      own.length > 0 &&
      own.every((field) => data[field] !== undefined && data[field] !== null && data[field] !== "") &&
      validate(allowed, { ...data, type: name }).every(({ field }) => field === "id"),
  );
  return only && !another
    ? { type: only.name, why: `it holds ${only.signature.join(" and ")}, as a ${only.name} does` }
    : undefined;
}
