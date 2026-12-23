import {
  BUILT_IN_TYPES,
  CATALOG,
  deepEqual,
  folderIssue,
  trimFolder,
  mergeType,
  newTypeIssues,
  NO_MANIFEST,
  parseManifest,
  setType,
  STARTER_TYPES,
  validate,
} from "@kipi/core";
import type { Issue, PlanItem, TypeDraft, TypeSpec } from "@kipi/core";

import { principalOf } from "./connections.ts";
import type { Connection } from "./connections.ts";
import { fieldsOf, getNote, listNotes } from "./notes.ts";
import { project } from "./project.ts";
import type { Principal } from "./project.ts";
import { search } from "./search.ts";
import type { Sql } from "./sql.ts";

export type TypeChange = {
  readonly name: string;
  readonly base: number;
} & ({ readonly catalog: string } | { readonly draft: TypeDraft });

export const MANIFEST = "okf-base.yaml";

interface SchemaRow {
  readonly version: number;
  readonly manifest: string;
}

const latest = (sql: Sql) =>
  sql.all<SchemaRow>("SELECT version, manifest FROM schema ORDER BY version DESC LIMIT 1")[0];

export function manifestVersion(sql: Sql): number {
  return sql.all<{ version: number | null }>("SELECT max(version) AS version FROM schema")[0]?.version ?? 0;
}

const typesOf = (row: SchemaRow | undefined) => (row ? parseManifest(row.manifest).types : {});

const starter = (name: string) => (Object.hasOwn(STARTER_TYPES, name) ? STARTER_TYPES[name] : undefined);

function typeAt(sql: Sql, name: string, version: number): TypeSpec | undefined {
  for (const row of sql.all<SchemaRow>("SELECT version, manifest FROM schema ORDER BY version DESC")) {
    const spec = typesOf(row)[name];
    if (spec?.version === version) return spec;
  }
  return version === 1 ? starter(name) : undefined;
}

export interface Typed {
  readonly item?: PlanItem;
  readonly types: ReadonlyArray<string>;
  readonly first: boolean;
}

function writeManifest(
  sql: Sql,
  changed: ReadonlyMap<string, TypeSpec | undefined>,
  ctx: { readonly actor: string; readonly now: number },
  runId: string,
): Typed {
  const from = latest(sql);
  if (changed.size === 0) return { types: [], first: false };
  const before = typesOf(from);
  let yaml = from?.manifest ?? "";
  const fields: Record<string, { before?: TypeSpec; after?: TypeSpec }> = {};
  for (const [name, spec] of changed) {
    yaml = setType(yaml, name, spec);
    const was = before[name];
    fields[name] = { ...(was && { before: was }), ...(spec && { after: spec }) };
  }
  parseManifest(yaml);
  sql.all(
    "INSERT INTO schema (version, manifest, runId, actor, at) VALUES (?, ?, ?, ?, ?)",
    (from?.version ?? 0) + 1,
    yaml,
    runId,
    ctx.actor,
    ctx.now,
  );
  return {
    item: {
      noteId: MANIFEST,
      baseRev: from?.version ?? 0,
      path: MANIFEST,
      class: "normal",
      patch: { fields },
    },
    types: [...changed.keys()],
    first: from === undefined,
  };
}

export function changeTypes(
  sql: Sql,
  changes: ReadonlyArray<TypeChange>,
  ctx: { readonly actor: string; readonly now: number },
  runId: string,
): Typed | { readonly issues: ReadonlyArray<Issue> } {
  const now = typesOf(latest(sql));
  const issues: Array<Issue> = [];
  const changed = new Map<string, TypeSpec>();
  const seen = new Set<string>();
  for (const change of changes) {
    const { name, base } = change;
    const field = `types.${name}`;
    const fail = (message: string) => issues.push({ field, message });
    if (seen.has(name)) {
      fail(`${name} is listed twice in types: combine its changes into one entry.`);
      continue;
    }
    seen.add(name);
    const current = Object.hasOwn(now, name) ? now[name] : starter(name);
    let draft: TypeDraft;
    if ("catalog" in change) {
      const entry = CATALOG[change.catalog];
      if (!entry || entry.name !== name) {
        fail(`The catalog has no ${change.catalog} named ${name}. describe lists the catalog.`);
        continue;
      }
      const { name: _name, ...spec } = entry;
      draft = { ...spec, catalog: change.catalog };
    } else
      draft = {
        // What only an owner decides stays so: organize has no word for it, so leaving it out isn't lifting it.
        ...(current?.owner && { owner: true }),
        ...change.draft,
        ...(change.draft.folder !== undefined && { folder: trimFolder(change.draft.folder) }),
      };
    if (!current && Object.hasOwn(BUILT_IN_TYPES, name) && !("catalog" in change)) {
      fail(`${name} is built into Kipi, so organize doesn't change it.`);
      continue;
    }
    if (!current && base !== 0) {
      fail(`The record has no type ${name} now: send base 0 to add it.`);
      continue;
    }
    const { version: _v, ...existingDraft } = current ?? { version: 0 };
    if (current && base === 0 && !("catalog" in change && deepEqual(draft, existingDraft))) {
      fail(
        `${name} already exists at version ${current.version}: send base ${current.version} to change it.`,
      );
      continue;
    }
    if (current && base > current.version) {
      fail(`${name} is at version ${current.version}, so base ${base} is no version of it.`);
      continue;
    }
    const unearned = !current && !("catalog" in change) ? newTypeIssues(name, draft) : [];
    if (unearned.length > 0) {
      for (const message of unearned) fail(message);
      continue;
    }
    if (current && draft.folder !== undefined) {
      const badFolder = folderIssue(name, draft.folder);
      if (badFolder) {
        fail(badFolder);
        continue;
      }
    }
    let next = draft;
    if (current && base !== current.version) {
      const merged = mergeType(base === 0 ? undefined : typeAt(sql, name, base), draft, current);
      if ("conflicts" in merged) {
        fail(
          `${name} changed since version ${base} (it is at ${current.version}), and both changes touch ${merged.conflicts.join(", ")}. Nothing was merged: read describe again and plan from the type as it is now.`,
        );
        continue;
      }
      next = merged.merged;
    }
    const { version: _version, ...was } = current ?? { version: 0 };
    if (current && deepEqual(next, was)) continue;
    changed.set(name, { ...next, version: (current?.version ?? 0) + 1 });
  }
  return issues.length > 0 ? { issues } : writeManifest(sql, changed, ctx, runId);
}

export function revertTypes(
  sql: Sql,
  runId: string,
  ctx: { readonly actor: string; readonly now: number },
  undoRunId: string,
): Typed | { readonly issues: ReadonlyArray<Issue> } {
  const now = typesOf(latest(sql));
  const changed = new Map<string, TypeSpec | undefined>();
  const issues: Array<Issue> = [];
  const rows = sql.all<SchemaRow>(
    "SELECT version, manifest FROM schema WHERE runId = ? ORDER BY version DESC",
    runId,
  );
  for (const row of rows) {
    const set = typesOf(row);
    const was = typesOf(
      sql.all<SchemaRow>(
        "SELECT version, manifest FROM schema WHERE version < ? ORDER BY version DESC LIMIT 1",
        row.version,
      )[0],
    );
    for (const name of new Set([...Object.keys(set), ...Object.keys(was)])) {
      if (deepEqual(set[name], was[name])) continue;
      const is = changed.has(name) ? changed.get(name) : now[name];
      if (!deepEqual(is, set[name])) {
        issues.push({
          field: `types.${name}`,
          message: `Nothing was undone: ${name} changed again since this run, so undo can't put it back.`,
        });
        continue;
      }
      const back = was[name];
      changed.set(name, back && { ...back, version: (set[name]?.version ?? back.version) + 1 });
    }
  }
  return issues.length > 0 ? { issues } : writeManifest(sql, changed, ctx, undoRunId);
}

export function brokenNotes(sql: Sql, typed: Typed, connection: Connection | undefined): Array<Issue> {
  if (typed.types.length === 0) return [];
  const [now, was] = sql
    .all<SchemaRow>("SELECT version, manifest FROM schema ORDER BY version DESC LIMIT 2")
    .map((row) => parseManifest(row.manifest));
  if (!now) return [];
  const notes = typed.first ? listNotes(sql) : typed.types.flatMap((type) => listNotes(sql, { type }));
  const broken = notes.filter((note) => {
    const data = fieldsOf(note);
    const before = new Set(validate(was ?? NO_MANIFEST, data).map((issue) => issue.field));
    const after = validate(now, data, { undeclared: before.has("type") }).map((issue) => issue.field);
    return after.some((field) => !before.has(field));
  });
  if (broken.length === 0) return [];
  const reader = principalOf(connection);
  const seen = broken.filter((note) => project(note, reader)).map((note) => note.path);
  const hidden = broken.length - seen.length;
  return [
    {
      field: "types",
      message: `Nothing changed: ${broken.length} note${broken.length === 1 ? "" : "s"} wouldn't meet ${broken.length === 1 ? "its" : "their"} type any more${seen.length > 0 ? ` (${seen.join(", ")}${hidden > 0 ? `, and ${hidden} you can't see` : ""})` : ""}. Change those notes in the same organize, or keep the type as it is.`,
    },
  ];
}

const SELF_TEST = 20;

export interface SelfTest {
  readonly asked: number;
  readonly missed: ReadonlyArray<{ readonly question: string; readonly note: string }>;
}

export function selfTest(sql: Sql, reader: Principal, noteIds: ReadonlyArray<string>, now: number): SelfTest {
  const questions = [...new Set(noteIds)].flatMap((id) => {
    const note = project(getNote(sql, id), reader);
    if (!note || note.deletedAt !== null) return [];
    const title = note.title ?? note.path.split("/").at(-1)?.replace(/\.md$/i, "");
    return [{ question: [note.type, title].filter(Boolean).join(" "), note: id }];
  });
  const asked = questions.slice(0, SELF_TEST);
  const missed = asked.filter(
    ({ question, note }) =>
      !search(sql, reader, question, { limit: 8, now }).hits.some(
        (hit) => "noteId" in hit && hit.noteId === note,
      ),
  );
  return { asked: asked.length, missed };
}
