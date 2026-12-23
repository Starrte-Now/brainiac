import { deepEqual, patch, ulid } from "@kipi/core";
import type { PatchOp } from "@kipi/core";

import type { ProjectLine } from "./company.ts";
import { isCompany } from "./connections.ts";
import type { Connection } from "./connections.ts";
import type { Action } from "./hold.ts";
import { mutate } from "./mutate.ts";
import type { Mutation, MutationResult } from "./mutate.ts";
import { fieldsOf, freePath, getNote } from "./notes.ts";
import { withdraw } from "./proposals.ts";
import { fromJson, toJson } from "./sql.ts";
import type { Json, Sql } from "./sql.ts";

/** What a company's record says of one of its projects, as of one revision of that note. */
export interface CompanyProject {
  readonly company: { readonly id: string; readonly name: string };
  readonly project: string;
  readonly rev: number;
  /** `null` while the project is for owners only. */
  readonly line: ProjectLine | null;
}

/** What the person says of their own work on it. The company never hears it. */
export interface OwnPart {
  readonly role?: string;
  readonly start?: string;
  readonly end?: string;
}

export type Keeping =
  | { readonly state: "no" | "waiting" }
  | { readonly state: "kept"; readonly noteId: string };

interface KeptRow {
  readonly company: string;
  readonly project: string;
  readonly name: string;
  readonly noteId: string;
  readonly proposalId: string;
  readonly rev: number;
  /** What the company said when the person last decided, and what it said last: a change is offered from the first. */
  readonly settled: Json<ProjectLine>;
  readonly said: Json<ProjectLine>;
}

const ACTOR = "connector:company:";

const FROM_COMPANY: Connection = {
  id: "company",
  kind: "connector",
  oauthClientId: null,
  level: "propose",
  // To find the note once the person made it sensitive. Nothing here reads it back to the company.
  sensitive: true,
  directReads: false,
  companies: false,
  holdDays: 0,
  rev: 0,
  createdAt: 0,
};

const FIELDS = ["title", "summary"] as const;

/** The company behind a proposal, by the name it had when it last said something. */
export const companyBehind = (sql: Sql, actor: string): string | undefined =>
  actor.startsWith(ACTOR)
    ? sql.all<{ name: string }>(
        "SELECT name FROM kept_projects WHERE company = ? LIMIT 1",
        actor.slice(ACTOR.length),
      )[0]?.name
    : undefined;

const rowOf = (sql: Sql, company: string, project: string) =>
  sql.all<KeptRow>("SELECT * FROM kept_projects WHERE company = ? AND project = ?", company, project)[0];

function save(sql: Sql, row: KeptRow): void {
  sql.all(
    `INSERT INTO kept_projects (company, project, name, noteId, proposalId, rev, settled, said)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (company, project) DO UPDATE SET name = excluded.name, noteId = excluded.noteId,
       proposalId = excluded.proposalId, rev = excluded.rev, settled = excluded.settled, said = excluded.said`,
    row.company,
    row.project,
    row.name,
    row.noteId,
    row.proposalId,
    row.rev,
    row.settled,
    row.said,
  );
  sql.all("UPDATE kept_projects SET name = ? WHERE company = ?", row.name, row.company);
}

const proposalOf = (sql: Sql, id: string) =>
  sql.all<{ status: string; action: Json<Action> | null }>(
    "SELECT status, action FROM proposals WHERE id = ?",
    id,
  )[0];

/** Whether the person has this project of a company's in their record, or has yet to decide. */
export function keeping(sql: Sql, company: string, project: string): Keeping {
  const row = rowOf(sql, company, project);
  if (!row) return { state: "no" };
  const note = getNote(sql, row.noteId);
  if (note) return note.deletedAt === null ? { state: "kept", noteId: note.id } : { state: "no" };
  return { state: proposalOf(sql, row.proposalId)?.status === "open" ? "waiting" : "no" };
}

const propose = (sql: Sql, mutation: Mutation, company: string, now: number): MutationResult =>
  mutate(sql, mutation, { actor: `${ACTOR}${company}`, now, connection: FROM_COMPANY });

const setting = (fields: ProjectLine & OwnPart): Array<PatchOp> =>
  (["title", "role", "summary", "start", "end"] as const).flatMap((key) => {
    const value = fields[key];
    return value ? [{ op: "set" as const, path: [key], value }] : [];
  });

/** Proposes a company's project as a note of the person's own. Asking again changes nothing. */
export function keepProject(
  sql: Sql,
  { company, project, rev, line }: CompanyProject & { readonly line: { readonly title: string } },
  part: OwnPart,
  now: number,
): MutationResult | Keeping {
  if (isCompany(sql)) throw new Error("Only a person's own record keeps a company's project.");
  return sql.transaction(() => {
    const already = keeping(sql, company.id, project);
    if (already.state !== "no") return already;
    const id = ulid(now);
    const { title, summary } = line;
    const raw = patch("", [
      { op: "set", path: ["id"], value: id },
      { op: "set", path: ["type"], value: "Project" },
      ...setting({ title, ...part, ...(summary && { summary }) }),
    ]);
    const made = propose(
      sql,
      { op: "create", path: freePath(sql, "Project", title, id), raw, class: "normal" },
      company.id,
      now,
    );
    if (made.status !== "proposed") return made;
    const said = toJson<ProjectLine>(line);
    save(sql, {
      company: company.id,
      project,
      name: company.name,
      noteId: id,
      proposalId: made.proposalId,
      rev,
      settled: said,
      said,
    });
    return { state: "waiting" };
  });
}

/** Takes back a project nobody has accepted yet, as if it was never asked for. One already accepted stays. */
export function unkeep(sql: Sql, company: string, project: string, now: number): Keeping {
  return sql.transaction(() => {
    const row = rowOf(sql, company, project);
    if (row && !getNote(sql, row.noteId)) {
      if (proposalOf(sql, row.proposalId)?.status === "open")
        withdraw(sql, row.proposalId, { actor: `${ACTOR}${company}`, now });
      sql.all("DELETE FROM kept_projects WHERE company = ? AND project = ?", company, project);
    }
    return keeping(sql, company, project);
  });
}

/**
 * What a company says of a project now. A record that never kept it, or whose person turned it down or deleted it, does
 * nothing. For the rest, what changed since they last decided is one proposal, in place of the one still waiting.
 */
export function hearProject(sql: Sql, { company, project, rev, line }: CompanyProject, now: number): void {
  sql.transaction(() => {
    const row = rowOf(sql, company.id, project);
    if (!row || rev <= row.rev) return;
    const proposal = proposalOf(sql, row.proposalId);
    const open = proposal?.status === "open";
    const undecided = open || proposal?.status === "withdrawn";
    const note = getNote(sql, row.noteId);
    if (note ? note.deletedAt !== null : !undecided) return;

    const last = fromJson(row.said);
    if (open && line && deepEqual({ ...last, ...line }, last))
      return save(sql, { ...row, name: company.name, rev });
    const settled = undecided ? fromJson(row.settled) : last;
    if (open) withdraw(sql, row.proposalId, { actor: `${ACTOR}${company.id}`, now });

    const said = { ...settled, ...line };
    let mutation: Mutation | undefined;
    if (note) {
      const mine = fieldsOf(note);
      const changed = FIELDS.filter((field) => said[field] !== settled[field] && said[field] !== mine[field]);
      const ops = setting(Object.fromEntries(changed.map((field) => [field, said[field]])));
      if (ops.length > 0) mutation = { op: "patch", noteId: note.id, baseRev: note.rev, ops };
    } else if (line && proposal?.action) {
      const first = fromJson(proposal.action);
      if (first.op !== "create") throw new Error(`Proposal ${row.proposalId} makes no note.`);
      const raw = patch(first.raw, setting(said));
      mutation = { ...first, raw, path: freePath(sql, "Project", said.title ?? "", row.noteId) };
    }
    let { proposalId } = row;
    if (mutation) {
      const made = propose(sql, mutation, company.id, now);
      // This record can't hold it however often it is sent, so it is passed over. What was said last stays as it was,
      // so the company's next word is compared with what the person last saw.
      if (made.status === "invalid") return save(sql, { ...row, name: company.name, rev });
      // Thrown, so nothing here is kept and the job sends it again.
      if (made.status !== "proposed")
        throw new Error(`A company's change to a project wasn't proposed: ${JSON.stringify(made)}`);
      ({ proposalId } = made);
    }
    save(sql, {
      ...row,
      name: company.name,
      proposalId,
      rev,
      settled: toJson(settled),
      said: toJson(said),
    });
  });
}
