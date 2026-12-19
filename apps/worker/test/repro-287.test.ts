// Repro for #287: no export carries the whole record. Passes on main because it asserts today's behaviour.
// The only download that zips record content is an application's packet (drafts.ts, zip.ts). Given a packet that
// lists every note in the fixture record, it carries one cleared file and a MISSING.txt: no Markdown, ids,
// revisions, manifest, checks, questions, vault files or vault entries. Once #287 ships, a real export replaces this.
import { mutate, packetOf } from "@brainiac/base";
import { nodeSql } from "@brainiac/base/node";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vite-plus/test";

import { fixtures } from "../../../packages/base/test/fixtures.ts";
import { record } from "../../../packages/base/test/tool-cases.ts";
import { packetDownload } from "../src/drafts.ts";
import type { PacketFiles } from "../src/drafts.ts";

const T0 = Date.UTC(2026, 10, 15);
const human = { actor: "human", now: T0 };

/** The source record: the fixture, one edit (a second revision), two stored files, a check, a question, a vault entry. */
function source() {
  const sql = nodeSql(new DatabaseSync(":memory:"));
  const ids = record(sql, fixtures);
  const rev = (id: string) => sql.all<{ rev: number }>("SELECT rev FROM notes WHERE id = ?", id)[0]?.rev ?? 0;
  const edited = mutate(
    sql,
    {
      op: "patch",
      noteId: ids.role,
      baseRev: rev(ids.role),
      ops: [{ op: "set", path: ["title_short"], value: "Intern" }],
    },
    human,
  );
  expect(edited.status).toBe("applied");
  // Fictional file rows, as the existing packet test makes them: a cleared transcript and a vault-class TRF.
  sql.all(
    "INSERT INTO files (sha256, r2Key, mime, bytes, class, encrypted, path) VALUES ('t1', 'r2/t1', 'application/pdf', 1000, 'normal', 1, 'documents/files/transcript-bsc.pdf')",
  );
  sql.all(
    "INSERT INTO files (sha256, r2Key, mime, bytes, class, encrypted, path) VALUES ('v1', 'r2/v1', 'application/pdf', 1000, 'vault', 1, 'documents/files/ielts-trf-2026.pdf')",
  );
  sql.all(
    "INSERT INTO checks (id, noteId, field, detector, evidence, suggestion, status) VALUES ('c1', ?, 'cgpa', 'fixture', '{}', '{}', 'open')",
    ids.bsc,
  );
  sql.all(
    "INSERT INTO questions (id, noteId, field, input, why, priority, status, class) VALUES ('q1', ?, 'end', 'date', 'fixture', 1, 'open', 'normal')",
    ids.role,
  );
  sql.all("INSERT INTO secrets (name, ciphertext, policy) VALUES ('portal.fixture', X'00', 'agent')");
  return { sql, ids };
}

const count = (sql: ReturnType<typeof nodeSql>, table: string) =>
  sql.all<{ n: number }>(`SELECT count(*) AS n FROM ${table}`)[0]?.n ?? 0;

/** Every entry name in a stored zip, read from its central directory. */
function entries(bytes: Uint8Array): Array<string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  let at = view.getUint32(end + 16, true);
  const names: Array<string> = [];
  for (let i = 0; i < view.getUint16(end + 10, true); i++) {
    const length = view.getUint16(at + 28, true);
    names.push(new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + length)));
    at += 46 + length + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return names;
}

describe("#287 exporting the whole record", () => {
  it("has no export, backup or snapshot API in the record package", async () => {
    const base = await import("@brainiac/base");
    // importInto is the agent import that files notes as proposals (#288's repro), not an export.
    expect(Object.keys(base).filter((k) => /backup|export|snapshot|archive|dump/i.test(k))).toEqual([]);
  });

  it("the packet zip, listing every note, carries one file and leaves out the rest of the record", async () => {
    const { sql, ids } = source();
    const notes = sql.all<{ id: string; path: string }>(
      "SELECT id, path FROM notes WHERE deletedAt IS NULL ORDER BY path",
    );
    const inventory = Object.fromEntries(
      ["notes", "revisions", "files", "checks", "questions", "secrets", "changes"].map((t) => [
        t,
        count(sql, t),
      ]),
    );
    expect(inventory).toEqual({
      notes: 8,
      revisions: 9,
      files: 2,
      checks: 1,
      questions: 1,
      secrets: 1,
      changes: 9,
    });

    // Ask the packet for everything: every live note, by id, under a name of its own.
    const listed = mutate(
      sql,
      {
        op: "patch",
        noteId: ids.tum,
        baseRev: sql.all<{ rev: number }>("SELECT rev FROM notes WHERE id = ?", ids.tum)[0]?.rev ?? 0,
        ops: [
          {
            op: "set",
            path: ["packet"],
            value: notes.map((n, i) => ({ item: n.id, name: `note-${i}.pdf` })),
          },
        ],
      },
      human,
    );
    expect(listed.status).toBe("applied");
    const packet = packetOf(sql, ids.tum, T0);
    if ("error" in packet) throw new Error(packet.error);

    // As the DO's packet() does, each file part gets its bytes from R2: here, placeholder bytes.
    const files: PacketFiles = {
      name: packet.name,
      parts: packet.parts.flatMap((p) =>
        p.kind === "file"
          ? [{ name: p.name, bytes: new TextEncoder().encode(`bytes of ${p.file.sha256}`) }]
          : [],
      ),
      missing: packet.missing,
    };
    const response = await packetDownload(files, undefined);
    expect(response.status).toBe(200);
    const zipped = entries(new Uint8Array(await response.arrayBuffer()));

    // One stored file (the cleared transcript) and the list of what was left out.
    expect(packet.parts.map((p) => p.kind)).toEqual(["file"]);
    expect(zipped).toHaveLength(2);
    expect(zipped.at(-1)).toBe("MISSING.txt");
    expect(zipped.some((name) => name.endsWith(".md") || name.endsWith(".yaml"))).toBe(false);
    // Every other note is "missing": five Markdown notes have no stored file, the vault TRF opens only with a
    // passkey, and the application itself is no item of its own packet.
    const why = packet.missing.map((m) => m.why.replace(/^\S+ /, ""));
    expect(why.filter((w) => w === "has no stored file")).toHaveLength(5);
    expect(why.filter((w) => w.startsWith("opens only with your passkey"))).toHaveLength(1);
    expect(why.filter((w) => w === "no note in the record")).toHaveLength(1);
    expect(packet.missing).toHaveLength(7);
  });
});
