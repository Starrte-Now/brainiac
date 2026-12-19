// Repro for #288: no way to restore a backup into a clean record. Passes on main because it asserts today's
// behaviour. With no export (#287), the best copy a person has is a local folder of Markdown (the daemon's, with
// sensitive notes kept). The only path that takes notes back in is importInto (`brainiac import`, the `import` tool),
// and it files each note as a proposal: the clean record ends with no live notes, no history and no files.
// Once #288 ships, a restore installs the snapshot instead.
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vite-plus/test";

import { importInto, listNotes, migrate, mutate } from "../src/index.ts";
import { nodeSql } from "../src/node.ts";
import { fixtures } from "./fixtures.ts";
import { as, connection, record } from "./tool-cases.ts";

const T0 = Date.UTC(2026, 10, 15);

const count = (sql: ReturnType<typeof nodeSql>, table: string, where = "1") =>
  sql.all<{ n: number }>(`SELECT count(*) AS n FROM ${table} WHERE ${where}`)[0]?.n ?? 0;

describe("#288 restoring into a clean record", () => {
  it("the only way back in files every note as a proposal and carries no history or files", () => {
    // The source record: the fixture, one edit, one stored file.
    const a = nodeSql(new DatabaseSync(":memory:"));
    const ids = record(a, fixtures);
    const role = a.all<{ rev: number }>("SELECT rev FROM notes WHERE id = ?", ids.role)[0]?.rev ?? 0;
    const edited = mutate(
      a,
      {
        op: "patch",
        noteId: ids.role,
        baseRev: role,
        ops: [{ op: "set", path: ["title_short"], value: "Intern" }],
      },
      { actor: "human", now: T0 },
    );
    expect(edited.status).toBe("applied");
    a.all(
      "INSERT INTO files (sha256, r2Key, mime, bytes, class, encrypted, path) VALUES ('t1', 'r2/t1', 'application/pdf', 1000, 'normal', 1, 'documents/files/transcript-bsc.pdf')",
    );
    const copy = listNotes(a).filter((n) => n.deletedAt === null);
    expect(copy).toHaveLength(8);
    expect(count(a, "revisions", `noteId = '${ids.role}'`)).toBe(2);

    // A clean record with the same manifest, and the strongest connection the person can grant.
    const b = nodeSql(new DatabaseSync(":memory:"));
    migrate(b);
    b.all(
      "INSERT INTO schema (version, manifest) VALUES (1, ?)",
      fixtures.find((f) => f.path === "okf-base.yaml")?.raw ?? "",
    );
    const granted = connection(b, { level: "write", sensitive: true, holdDays: 0 });
    const strongest = { ...as(granted, T0), connection: granted };
    const results = importInto(
      b,
      {
        notes: copy.map((n) => ({ raw: n.raw, path: n.path, sensitive: n.class === "sensitive" })),
        inbox: [],
      },
      strongest,
    );

    const statuses = results.map((r) => ("result" in r ? r.result.status : r.status));
    expect(statuses).toEqual(Array(8).fill("proposed"));
    expect(count(b, "notes", "deletedAt IS NULL")).toBe(0);
    expect(count(b, "proposals", "status = 'open'")).toBe(8);
    // Ids do survive into the proposals, so a later restore can keep them.
    const proposed = b
      .all<{ patch: string }>("SELECT patch FROM proposals")
      .flatMap((p) => (JSON.parse(p.patch) as Array<{ noteId: string }>).map((item) => item.noteId));
    expect(proposed.toSorted()).toEqual(copy.map((n) => n.id).toSorted());
    // Nothing of the source's history, files or checks arrives.
    expect(count(b, "revisions")).toBe(0);
    expect(count(b, "files")).toBe(0);
    expect(count(b, "checks")).toBe(0);
  });
});
