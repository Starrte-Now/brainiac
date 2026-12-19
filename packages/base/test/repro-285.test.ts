// Repro for #285: a connection cannot be limited to one project, folder or set of note types.
// Passes on main because it asserts today's behaviour: a connection the person means for BusKoi alone still reads an
// unrelated normal note (another project) through query, get, search and related, and no grant can say otherwise.
// Once #285 ships, the "reaches" assertions flip.
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vite-plus/test";

import {
  chunkNote,
  getConnection,
  getNote,
  grant,
  listNotes,
  putChunks,
  mutate,
  principalOf,
  project,
  search,
} from "../src/index.ts";
import type { GrantPlan, Principal } from "../src/index.ts";
import { nodeSql } from "../src/node.ts";
import { fixtures } from "./fixtures.ts";
import { as, call, connection, record, signature } from "./tool-cases.ts";

const T0 = Date.UTC(2026, 10, 15);
const CANARY = "CANARY-LUMEN-285";

const BUSKOI = `---
id: 01M8RETR1EVA00000000000285
type: Project
title: BusKoi
summary: Arrival times come from the operator's GPS feed.
---
Shares a GPS parser with [Lumen](lumen.md).
`;

// The unrelated project: a normal note, outside what the person wants the BusKoi connection to see.
const LUMEN = `---
id: 01M8RETR1EVA00000000000286
type: Project
title: Lumen
summary: Private thesis prototype, ${CANARY}.
---
Not for the BusKoi agent. ${CANARY}
`;

function setup() {
  const sql = nodeSql(new DatabaseSync(":memory:"));
  const ids = record(sql, fixtures);
  const put = (path: string, raw: string) => {
    const result = mutate(sql, { op: "create", path, raw, class: "normal" }, { actor: "human", now: T0 });
    if (result.status !== "applied") throw new Error(JSON.stringify(result));
    return result.noteId;
  };
  const buskoi = put("facts/projects/buskoi.md", BUSKOI);
  const lumen = put("facts/projects/lumen.md", LUMEN);
  // Index every note, as the jobs consumer would, keyword only.
  for (const note of listNotes(sql)) putChunks(sql, note.id, note.rev, chunkNote(note));
  return { sql, ids, buskoi, lumen };
}

const idsIn = (value: unknown): Array<string> =>
  Array.isArray(value)
    ? value.map((row: { id?: string; noteId?: string }) => row.id ?? row.noteId ?? "")
    : [];

describe("#285 a connection for one project", () => {
  it("has no project, folder or type field to grant, and a plan that carries one is stored without it", () => {
    const { sql, buskoi } = setup();
    const made = connection(sql);
    // What a "BusKoi only" grant would look like. GrantPlan has no such fields; they are dropped silently.
    const plan: GrantPlan & { projects: Array<string>; folders: Array<string>; types: Array<string> } = {
      ...made,
      connectionId: made.id,
      level: "read",
      projects: [buskoi],
      folders: ["facts/projects/buskoi"],
      types: ["Project"],
    };
    const result = grant(sql, plan, signature());
    expect("connection" in result).toBe(true);
    const stored = getConnection(sql, made.id);
    expect(Object.keys(stored ?? {}).toSorted()).toEqual([
      "createdAt",
      "directReads",
      "holdDays",
      "id",
      "kind",
      "level",
      "oauthClientId",
      "rev",
      "sensitive",
    ]);
    // The connections table has a `scopes` column, written '[]' at connect and never read or updated.
    expect(sql.all("SELECT scopes FROM connections WHERE id = ?", made.id)).toEqual([{ scopes: "[]" }]);
    // principalOf, the only way a connection becomes a reader, never sets the projection's `types`.
    expect(principalOf(stored)).toEqual({ sensitive: false });
  });

  it("still reads the unrelated project through query, get, search and related", () => {
    const { sql, buskoi, lumen } = setup();
    const busKoiOnly = as(connection(sql, { level: "read" }));

    const all = call(sql, busKoiOnly, "query", { limit: 100 });
    expect(idsIn(all["rows"])).toContain(lumen);
    const projects = call(sql, busKoiOnly, "query", { type: "Project" });
    expect(idsIn(projects["rows"]).toSorted()).toEqual([buskoi, lumen].toSorted());

    const got = call(sql, busKoiOnly, "get", { ids: [lumen] });
    expect(JSON.stringify(got["notes"])).toContain(CANARY);

    const found = call(sql, busKoiOnly, "search", { text: CANARY });
    expect(idsIn(found["hits"])).toContain(lumen);

    // The cross-link from BusKoi's body pulls Lumen in as a neighbour.
    const near = call(sql, busKoiOnly, "related", { id: buskoi });
    const groups = near["groups"] as Array<{ field: string; notes: unknown }>;
    expect(groups.flatMap((g) => idsIn(g.notes))).toContain(lumen);
  });

  it("the projection's type constraint works, but is by type only, so it can't tell two projects apart", () => {
    const { sql, ids, lumen } = setup();
    const projectsOnly: Principal = { sensitive: false, types: ["Project"] };
    // It does narrow: the Role note is hidden from a Project-only reader, in project() and in search.
    const role = getNote(sql, ids.role);
    expect(project(role, projectsOnly)).toBeUndefined();
    expect(search(sql, projectsOnly, "Acme intern").hits).toEqual([]);
    // But Lumen is a Project too, so the narrowest type scope still lets it through.
    const hits = search(sql, projectsOnly, CANARY).hits.map((h) => ("noteId" in h ? h.noteId : h.fileSha));
    expect(hits).toContain(lumen);
  });
});
