import { BUILT_IN_TYPES, deepEqual, parseManifest, pathKey, PathError, splitNote } from "@kipi/core";
import type { Fields, Manifest, PlanItem } from "@kipi/core";

import { relationTarget } from "./approvals.ts";
import type { Effect } from "./approvals.ts";
import type { Mutation } from "./mutate.ts";
import { fieldsOf } from "./notes.ts";
import type { NoteRow } from "./notes.ts";
import { fromJson, toJson } from "./sql.ts";
import type { Json, Sql } from "./sql.ts";

export type Action =
  | Mutation
  | { readonly op: "batch"; readonly mutations: ReadonlyArray<Mutation> }
  | { readonly op: "undo"; readonly runId: string; readonly upTo: number };

export interface Proposed {
  readonly status: "proposed";
  readonly proposalId: string;
  readonly autoApplyAt: number | null;
  readonly again?: true;
}

export const DAY_MS = 24 * 60 * 60_000;

const PARSED_MANIFEST = new WeakMap<
  Sql,
  { readonly version: number; readonly raw: string; readonly manifest: Manifest }
>();

export function manifestOf(sql: Sql): Manifest | undefined {
  const [schema] = sql.all<{ version: number; manifest: string }>(
    "SELECT version, manifest FROM schema ORDER BY version DESC LIMIT 1",
  );
  if (!schema) return undefined;
  const cached = PARSED_MANIFEST.get(sql);
  if (cached?.version === schema.version && cached.raw === schema.manifest) return cached.manifest;
  const manifest = parseManifest(schema.manifest);
  PARSED_MANIFEST.set(sql, { version: schema.version, raw: schema.manifest, manifest });
  return manifest;
}

const liveData = (note: NoteRow | undefined): Fields | undefined =>
  note && note.deletedAt === null ? fieldsOf(note) : undefined;

const keyOf = (path: string) => {
  try {
    return pathKey(path.replace(/\/+$/, ""));
  } catch (error) {
    if (error instanceof PathError) return undefined;
    throw error;
  }
};

function heldOf(manifest: Manifest | undefined) {
  const types = new Set<string>();
  const areas: Array<string> = [];
  for (const [name, spec] of Object.entries({ ...BUILT_IN_TYPES, ...manifest?.types })) {
    if (!spec.held) continue;
    types.add(name);
    const area = spec.folder === undefined ? undefined : keyOf(spec.folder);
    if (area !== undefined) areas.push(area);
  }
  return {
    type: (data: Fields | undefined) => typeof data?.["type"] === "string" && types.has(data["type"]),
    area: (path: string) => {
      const key = keyOf(path);
      return key !== undefined && areas.some((area) => key.startsWith(`${area}/`));
    },
  };
}

const body = (note: NoteRow) => splitNote(note.raw).body;

const newlines = (text: string | undefined) => (text ?? "").split("\n").length - 1;

// Text on the next line without a blank one continues the last paragraph, so it changes what that says.
function appended(was: string, is: string): boolean {
  if (!is.startsWith(was)) return false;
  const added = is.slice(was.length);
  if (added === "" || was.trim() === "") return true;
  const breaks = newlines(/(?:\r?\n)*$/.exec(was)?.[0]) + newlines(/^(?:\r?\n)*/.exec(added)?.[0]);
  // An ATX heading: one to six `#` and then a space or the line's end. `#tag` continues the paragraph.
  return breaks >= 2 || (breaks === 1 && /^#{1,6}(?:[ \t]|\r?\n|$)/.test(added.replace(/^\r?\n/, "")));
}

export function holds(sql: Sql, manifest: Manifest | undefined, { before, after }: Effect): boolean {
  const held = heldOf(manifest);
  const was = liveData(before);
  const is = liveData(after);
  const supersedes = is?.["supersedes"];
  const edge =
    supersedes !== undefined &&
    (!deepEqual(was?.["supersedes"], supersedes) || before?.path !== after.path) &&
    held.type(liveData(relationTarget(sql, after, supersedes)));
  if (edge) return true;
  if (!before) return false;
  const prior = fieldsOf(before);
  if (before.path !== after.path && (held.area(before.path) || held.type(prior))) return true;
  if (!held.type(prior)) return false;
  if (!is) return was !== undefined;
  return (
    !appended(body(before), body(after)) ||
    Object.keys(prior).some((key) => !Object.hasOwn(is, key) || !deepEqual(prior[key], is[key]))
  );
}

const sameAction = (a: Action, b: Action) =>
  a.op === "undo" && b.op === "undo" ? a.runId === b.runId : deepEqual(a, b);

export function recordHeld(
  sql: Sql,
  action: Action,
  items: ReadonlyArray<PlanItem>,
  ctx: { readonly actor: string; readonly runId?: string },
  autoApplyAt: number | null,
  id: string,
): Proposed {
  const [waiting] = sql
    .all<{ id: string; autoApplyAt: number | null; action: Json<Action> }>(
      `SELECT id, autoApplyAt, action FROM proposals
       WHERE status = 'open' AND kind = 'change' AND actor = ? AND patch = ?`,
      ctx.actor,
      toJson(items),
    )
    .filter((row) => sameAction(fromJson(row.action), action));
  if (waiting) {
    if (autoApplyAt === null && waiting.autoApplyAt !== null) {
      sql.all("UPDATE proposals SET autoApplyAt = NULL WHERE id = ?", waiting.id);
      return { status: "proposed", proposalId: waiting.id, autoApplyAt: null, again: true };
    }
    return { status: "proposed", proposalId: waiting.id, autoApplyAt: waiting.autoApplyAt, again: true };
  }
  sql.all(
    `INSERT INTO proposals (id, noteId, patch, actor, autoApplyAt, status, kind, action, runId)
     VALUES (?, ?, ?, ?, ?, 'open', 'change', ?, ?)`,
    id,
    items.length === 1 ? (items[0]?.noteId ?? null) : null,
    toJson(items),
    ctx.actor,
    autoApplyAt,
    toJson(action),
    ctx.runId ?? null,
  );
  return { status: "proposed", proposalId: id, autoApplyAt };
}
