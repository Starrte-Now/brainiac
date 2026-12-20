// The engine conformance suite: every case runs on a fresh database in bun:sqlite and in a Durable Object
// in workerd (engines.test.ts), so cloud and local are proved to run the same SQL the same way.
// Cases throw on failure, with node:assert, which both runtimes provide.
import { deepStrictEqual as same, equal, ok, throws } from "node:assert/strict";

import { parseNote } from "@kipi/core";

import {
  chunkNote,
  getNote,
  getNoteByPath,
  listNotes,
  migrate,
  putChunks,
  putNote,
  quantize,
  SCHEMA_VERSION,
  schemaVersion,
  PERSON,
  search,
  whyMissed,
} from "../src/index.ts";
import type { Results, NoteInput, Principal, Sql } from "../src/index.ts";
import { stem } from "../src/stem.ts";
import { approvalCases } from "./approval-cases.ts";
import { exportCases } from "./export-cases.ts";
import { fillCases } from "./fill-cases.ts";
import { connectionCases } from "./connection-cases.ts";
import { githubCases } from "./github-cases.ts";
import { handoffCases } from "./handoff-cases.ts";
import { importCases } from "./import-cases.ts";
import { ingestCases } from "./ingest-cases.ts";
import { linksCases } from "./links-cases.ts";
import { mutateCases } from "./mutate-cases.ts";
import { orcidCases } from "./orcid-cases.ts";
import { organizeCases } from "./organize-cases.ts";
import { papersCases } from "./papers-cases.ts";
import { privacyCases } from "./privacy-cases.ts";
import { profilesCases } from "./profiles-cases.ts";
import { remindersCases } from "./reminders-cases.ts";
import { vaultCases } from "./vault-cases.ts";
import { toolCases } from "./tool-cases.ts";

/** A connection without the sensitive scope, as every connection starts. */
export const AGENT: Principal = { sensitive: false };

/** What search found: note ids, and a file's sha256 for one of its pages. */
export const hitIds = (results: Results) =>
  results.hits.map((hit) => ("noteId" in hit ? hit.noteId : hit.fileSha));

export interface Fixture {
  readonly path: string;
  readonly raw: string;
}

export type CaseResult = { readonly ok: true } | { readonly ok: false; readonly error: string };

export type Case = (sql: Sql, fixtures: ReadonlyArray<Fixture>) => void;

const tables = (sql: Sql) =>
  sql
    .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .map((row) => row.name)
    // Engine internals: FTS5's shadow tables and the DO's own `_cf_` tables.
    .filter((name) => !/^chunks_fts_\w+_|^_cf_|^sqlite_/.test(name));

const ALL_TABLES = [
  "approvals",
  "audit",
  "blobs_gone",
  "blocked_apps",
  "changes",
  "checks",
  "chunks",
  "chunks_fts_normal",
  "chunks_fts_sensitive",
  "clients",
  "connections",
  "edges",
  "export_rows",
  "exports",
  "file_tokens",
  "files",
  "fills",
  "github_repos",
  "inbox_leases",
  "jobs",
  "landed",
  "last_searches",
  "meta",
  "notes",
  "orcid_works",
  "passkey_keys",
  "proposals",
  "questions",
  "reminders",
  "results",
  "review_runs",
  "revisions",
  "schema",
  "secrets",
  "tokens",
  "vectors",
];

/** Fixture notes as the mutation path would store them; test scores are sensitive, as in the manifest. */
const asNotes = (fixtures: ReadonlyArray<Fixture>): Array<NoteInput> =>
  fixtures
    .filter((fixture) => fixture.path.endsWith(".md"))
    .map((fixture, i) => ({
      id: String(parseNote(fixture.raw).data["id"]),
      path: fixture.path,
      raw: fixture.raw,
      rev: 1,
      hash: `hash-${i}`,
      seq: i + 1,
      class: fixture.path.startsWith("facts/tests/") ? "sensitive" : "normal",
    }));

const seed = (sql: Sql, fixtures: ReadonlyArray<Fixture>) => {
  const notes = asNotes(fixtures);
  sql.transaction(() => notes.forEach((note) => putNote(sql, note)));
  return notes;
};

const ROLE = "facts/roles/acme-intern-2025.md";
const TUM = "applications/tum-msc-informatics-2027/application.md";
const BSC = "facts/education/bsc-northvale.md";
const IELTS = "facts/tests/ielts-2026-11.md";

/** The fixture student's notes in the scripts the tokenizer must keep whole; the Arabic is vocalized. */
const SCRIPTS = {
  bangla: "আমি ঢাকা বিশ্ববিদ্যালয়ে কম্পিউটার বিজ্ঞান পড়েছি",
  hindi: "मैंने दिल्ली विश्वविद्यालय में कंप्यूटर विज्ञान पढ़ा",
  arabic: "دَرَسْتُ عُلُومَ الحَاسُوبِ فِي جَامِعَةِ القَاهِرَةِ",
  joined: "বিশ্ববিদ্যালয়ের র\u200D্যাংকিং. می\u200Cخواهم",
};

/** What search found, with each hit's fused score. */
const scores = (results: Results) =>
  results.hits.map((hit) => ["noteId" in hit ? hit.noteId : hit.fileSha, hit.score]);

const byPath = (sql: Sql, path: string) => {
  const note = getNoteByPath(sql, path);
  ok(note, `no live note at ${path}`);
  return note;
};

export const cases: Record<string, Case> = {
  ...mutateCases,
  ...approvalCases,
  ...connectionCases,
  ...privacyCases,
  ...vaultCases,
  ...handoffCases,
  ...fillCases,
  ...ingestCases,
  ...linksCases,
  ...remindersCases,
  ...exportCases,
  ...papersCases,
  ...profilesCases,
  ...toolCases,
  ...githubCases,
  ...orcidCases,
  ...importCases,
  ...organizeCases,
  "a new record migrates to the latest version": (sql) => {
    same(migrate(sql), { from: 0, to: SCHEMA_VERSION });
    equal(schemaVersion(sql), SCHEMA_VERSION);
    same(tables(sql), ALL_TABLES);
  },

  // The shape every Base DO on main has before this package: a meta table at version 0.
  "a version 0 record migrates lazily, on first use": (sql) => {
    sql.all("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    sql.all("INSERT OR IGNORE INTO meta (key, value) VALUES ('schemaVersion', '0')");
    equal(schemaVersion(sql), 0);
    same(migrate(sql), { from: 0, to: SCHEMA_VERSION });
    same(tables(sql), ALL_TABLES);
  },

  "migrating an up-to-date record changes nothing and keeps its notes": (sql, fixtures) => {
    migrate(sql);
    const notes = seed(sql, fixtures);
    const before = listNotes(sql);
    same(migrate(sql), { from: SCHEMA_VERSION, to: SCHEMA_VERSION });
    same(listNotes(sql), before);
    equal(before.length, notes.length);
  },

  // A rollback: the previous Worker wakes a record the new one already migrated.
  "a record newer than the code is left alone and still answers queries": (sql, fixtures) => {
    migrate(sql);
    const notes = seed(sql, fixtures);
    sql.all("UPDATE meta SET value = ? WHERE key = 'schemaVersion'", String(SCHEMA_VERSION + 1));
    same(migrate(sql), { from: SCHEMA_VERSION + 1, to: SCHEMA_VERSION + 1 });
    equal(listNotes(sql).length, notes.length);
  },

  "a failed migration leaves the record as it was": (sql) => {
    sql.all("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    // A table a migration also creates makes it fail halfway.
    sql.all("CREATE TABLE audit (id INTEGER PRIMARY KEY)");
    throws(() => migrate(sql));
    equal(schemaVersion(sql), 0);
    same(tables(sql), ["audit", "meta"]);
  },

  "every fixture note round-trips with its raw text untouched": (sql, fixtures) => {
    migrate(sql);
    for (const note of seed(sql, fixtures)) {
      const row = getNote(sql, note.id);
      ok(row, note.path);
      equal(row.raw, note.raw);
      same(JSON.parse(row.fm), parseNote(note.raw).data);
      same(
        {
          path: row.path,
          rev: row.rev,
          hash: row.hash,
          seq: row.seq,
          class: row.class,
          deletedAt: row.deletedAt,
        },
        { path: note.path, rev: 1, hash: note.hash, seq: note.seq, class: note.class, deletedAt: null },
      );
    }
  },

  "hot front-matter fields are columns generated from the text": (sql, fixtures) => {
    migrate(sql);
    seed(sql, fixtures);
    const ielts = byPath(sql, "facts/tests/ielts-2026-11.md");
    same(
      {
        type: ielts.type,
        title: ielts.title,
        date: ielts.date,
        expires: ielts.expires,
        deadline: ielts.deadline,
      },
      {
        type: "TestScore",
        title: "IELTS Academic, November 2026",
        date: "2026-11-02",
        expires: "2028-11-02",
        deadline: null,
      },
    );
    const tum = byPath(sql, "applications/tum-msc-informatics-2027/application.md");
    same(
      { type: tum.type, kind: tum.kind, status: tum.status, deadline: tum.deadline },
      { type: "Application", kind: "university", status: "preparing", deadline: "2027-05-31" },
    );

    // An edit to the text moves the columns with it.
    putNote(sql, {
      ...ielts,
      raw: ielts.raw.replace("date: 2026-11-02", "date: 2026-11-09"),
      rev: 2,
      seq: 100,
    });
    equal(byPath(sql, "facts/tests/ielts-2026-11.md").date, "2026-11-09");
    // And queries on them use the indexes.
    const plan = sql
      .all<{ detail: string }>("EXPLAIN QUERY PLAN SELECT id FROM notes WHERE deadline < '2028-01-01'")
      .map((row) => row.detail)
      .join("\n");
    ok(plan.includes("notes_deadline"), plan);
  },

  "listNotes filters by type, newest first, and skips tombstones": (sql, fixtures) => {
    migrate(sql);
    const notes = seed(sql, fixtures);
    same(
      listNotes(sql, { type: "TestScore" }).map((note) => note.path),
      ["facts/tests/ielts-2026-11.md", "facts/tests/ielts-2025-03.md"],
    );
    const old = byPath(sql, "facts/tests/ielts-2025-03.md");
    putNote(sql, { ...old, deletedAt: 1_000, rev: 2, seq: 100 });
    same(
      listNotes(sql, { type: "TestScore" }).map((note) => note.path),
      ["facts/tests/ielts-2026-11.md"],
    );
    equal(listNotes(sql).length, notes.length - 1);
    // The tombstone is still there by id, for undo and sync.
    equal(getNote(sql, old.id)?.deletedAt, 1_000);
    equal(getNoteByPath(sql, old.path), undefined);
  },

  "two live notes can't share a path, but a tombstone frees it": (sql, fixtures) => {
    migrate(sql);
    const [first] = seed(sql, fixtures);
    ok(first);
    const twin = { ...first, id: "01M6ZZZZZZZZZZZZZZZZZZZZZZ" };
    throws(() => putNote(sql, twin), /UNIQUE/);
    putNote(sql, { ...first, deletedAt: 1_000, rev: 2, seq: 100 });
    putNote(sql, twin);
    equal(byPath(sql, first.path).id, twin.id);
  },

  "the schema rejects values outside its enums": (sql, fixtures) => {
    migrate(sql);
    const [first] = asNotes(fixtures);
    ok(first);
    // @ts-expect-error: `secret` is not a note class; secrets live in the vault, never in notes.
    throws(() => putNote(sql, { ...first, class: "secret" }), /CHECK/);
  },

  "search reads only the families its principal may see, and only live notes": (sql, fixtures) => {
    migrate(sql);
    seed(sql, fixtures);
    const tum = byPath(sql, "applications/tum-msc-informatics-2027/application.md");
    const ielts = byPath(sql, "facts/tests/ielts-2026-11.md");
    putChunks(sql, tum.id, tum.rev, [
      {
        family: "normal",
        header: "[Application · TUM MSc Informatics]",
        text: "Ask Dr Okafor for the first letter",
      },
    ]);
    putChunks(sql, ielts.id, ielts.rev, [
      { family: "sensitive", header: "[TestScore · IELTS Academic]", text: "Overall 8.0, listening 8.5" },
    ]);

    same(hitIds(search(sql, AGENT, "okafor letter")), [tum.id]);
    same(hitIds(search(sql, AGENT, "listening")), []);
    same(hitIds(search(sql, PERSON, "listening")), [ielts.id]);
    // Diacritics fold, and FTS5 syntax in the query is plain text: as syntax, this would leave the note out.
    same(hitIds(search(sql, AGENT, "Okáfor")), [tum.id]);
    same(hitIds(search(sql, AGENT, 'okafor" NOT "letter')), [tum.id]);
    // Nor does a NUL end the query early.
    same(hitIds(search(sql, AGENT, "okafor\0letter")), [tum.id]);
    same(hitIds(search(sql, AGENT, "   ")), []);

    putNote(sql, { ...tum, deletedAt: 1_000, rev: 2, seq: 100 });
    same(hitIds(search(sql, AGENT, "okafor")), []);
  },

  // A laptop's copy indexes its notes in another order than the record did, and must still answer the same.
  "equal keyword scores rank by note, whatever order the notes were indexed in": (sql, fixtures) => {
    migrate(sql);
    seed(sql, fixtures);
    const [role, tum] = [ROLE, TUM].map((path) => byPath(sql, path));
    ok(role && tum);
    const answers = [role, tum, role].map((note) => {
      putChunks(sql, note.id, note.rev, [{ family: "normal", header: "[Note]", text: "transit planner" }]);
      return hitIds(search(sql, AGENT, "transit planner"));
    });
    same(answers[1]?.length, 2);
    same(answers[1], answers[2]);
  },

  "re-indexing a note replaces its chunks in both families": (sql, fixtures) => {
    migrate(sql);
    seed(sql, fixtures);
    const role = byPath(sql, "facts/roles/acme-intern-2025.md");
    putChunks(sql, role.id, 1, [{ family: "normal", header: "[Role]", text: "transit routing intern" }]);
    // The note turns sensitive: its words leave the normal index in the same call.
    putNote(sql, { ...role, class: "sensitive", rev: 2, seq: 100 });
    putChunks(sql, role.id, 2, [{ family: "sensitive", header: "[Role]", text: "transit routing intern" }]);
    same(hitIds(search(sql, AGENT, "transit")), []);
    same(hitIds(search(sql, PERSON, "transit")), [role.id]);
    same(sql.all("SELECT rev, family FROM chunks WHERE noteId = ?", role.id), [
      { rev: 2, family: "sensitive" },
    ]);
  },

  "a normal-family hit on a note that turned sensitive is dropped": (sql, fixtures) => {
    migrate(sql);
    seed(sql, fixtures);
    const role = byPath(sql, "facts/roles/acme-intern-2025.md");
    putChunks(sql, role.id, 1, [{ family: "normal", header: "[Role]", text: "transit routing intern" }]);
    putNote(sql, { ...role, class: "sensitive", rev: 2, seq: 100 });
    same(hitIds(search(sql, AGENT, "transit")), []);
  },

  "a chunk from an older revision only nominates its note: the current text decides": (sql, fixtures) => {
    migrate(sql);
    seed(sql, fixtures);
    const [role, tum] = [ROLE, TUM].map((path) => byPath(sql, path));
    ok(role && tum);
    const index = (note: typeof role, text: string, vector: Array<number>) =>
      putChunks(sql, note.id, note.rev, [
        { family: "normal", header: `[${note.type}]`, text, vector: quantize(vector) },
      ]);
    // Indexed at rev 1 with these words, then edited, and not re-indexed yet.
    index(role, "fleet telemetry firmware art", [0.8, 0.6]);
    index(tum, "telemetry from the portal", [1, 0]);
    const raw = role.raw.replace("fleet telemetry dashboard", "telemetry planner artist");
    putNote(sql, { ...role, raw, rev: 2, seq: 100 });
    const found = (q: string, query = {}) =>
      search(sql, AGENT, q, query).hits.map((h) => ["noteId" in h && h.noteId, h.matched]);
    // Still there: matched, and the snippet is the new text.
    same(found("telemetry"), [
      [role.id, "words"],
      [tum.id, "words"],
    ]);
    ok(search(sql, AGENT, "telemetry").hits[0]?.snippet.includes("telemetry planner artist"));
    // Gone, or only the start of a longer word now: no match. Gone in part: it holds some of the words, not all.
    same(found("firmware"), []);
    same(found("art"), []);
    same(found("telemetry firmware"), [
      [role.id, "some"],
      [tum.id, "some"],
    ]);
    // An old match neither lifts a hit by meaning nor takes a place under the limit.
    same(found("firmware", { vector: [1, 0] }), [
      [tum.id, "meaning"],
      [role.id, "meaning"],
    ]);
    same(found("firmware", { limit: 1 }), []);
    same(found("telemetry art", { vector: [0.8, 0.6], limit: 1 }), [[role.id, "some"]]);
    // A word that cuts into several is those words in a row, as FTS5 reads it.
    index(tum, "transit-apps in the portal", [1, 0]);
    putNote(sql, {
      ...tum,
      raw: tum.raw.replace("Ask Dr Okafor", "transit and other apps. Ask Dr Okafor"),
      rev: 2,
      seq: 200,
    });
    same(found("transit-apps"), []);
    same(found("apps transit"), [[tum.id, "words"]]);
    // Nor across the header and the text: the current header ends "Winter 2027]" and the text starts "kind".
    index(tum, "2027 kind of intake", [1, 0]);
    same(found("2027-kind"), []);
  },

  "search ranks the notes holding every word first, then the ones holding some, and says which": (
    sql,
    fixtures,
  ) => {
    migrate(sql);
    seed(sql, fixtures);
    const [role, tum, bsc] = [ROLE, TUM, BSC].map((path) => byPath(sql, path));
    ok(role && tum && bsc);
    const put = (note: typeof role, text: string) =>
      putChunks(sql, note.id, note.rev, [{ family: "normal", header: `[${note.type}]`, text }]);
    // One word, many times over: more of it never makes up for the word the note lacks.
    put(role, "permit permit permit permit");
    put(tum, "the residence permit for Germany");
    put(bsc, "a visa for Germany, and proof of residence");
    const found = (text: string) =>
      search(sql, AGENT, text).hits.map((hit) => ["noteId" in hit && hit.noteId, hit.matched]);
    same(found("residence permit"), [
      [tum.id, "words"],
      [role.id, "some"],
      [bsc.id, "some"],
    ]);
    // What an agent types for "is my German residence permit in here": every word is somewhere, no note has all.
    same(found("residence permit visa Germany"), [
      [bsc.id, "some"],
      [tum.id, "some"],
      [role.id, "some"],
    ]);
    // A word no note holds takes nothing away from the ones that are found, and alone finds nothing.
    same(found("residence permit zzyzx")[0], [tum.id, "some"]);
    same(found("zzyzx"), []);
    // A word said twice is asked once: it doesn't outweigh the others, or cost its work again.
    same(found("permit permit Permit residence"), found("residence permit"));
    // Only a question's first sixteen distinct words are looked for; the meaning's ranking has the rest.
    const sixteen = Array.from({ length: 16 }, (_, i) => `zzyzx${i}`).join(" ");
    same(found(`${sixteen} permit`), []);
    same(found(`permit ${sixteen}`).length, 2);
    // A note holding all sixteen isn't said to hold every word of a longer question.
    put(role, sixteen);
    same(found(sixteen), [[role.id, "words"]]);
    same(found(`${sixteen} kubernetes`), [[role.id, "some"]]);
    // But one holding the seventeenth too is: its own text says so, where the index wasn't asked.
    put(bsc, `${sixteen} kubernetes`);
    same(found(`${sixteen} kubernetes`).toSorted(), [
      [bsc.id, "words"],
      [role.id, "some"],
    ]);
    // What the index found stays found, whatever JS makes of its letters: a micro sign for the Greek mu it stored.
    put(bsc, "Measured 10 μg");
    same(
      found(`µg ${sixteen}`).find(([id]) => id === bsc.id),
      [bsc.id, "some"],
    );
    put(bsc, "a visa for Germany, and proof of residence");
    // Nor is a note found by meaning said to hold none, when it holds the word that wasn't read.
    const cluster = { ...tum, raw: tum.raw.replace("## Plan", "## Plan\n\nRuns on kubernetes.") };
    putNote(sql, { ...cluster, rev: 2, seq: 100 });
    putChunks(
      sql,
      tum.id,
      2,
      chunkNote(cluster).map((chunk) => ({ ...chunk, vector: quantize([1, 0]) })),
    );
    same(
      search(sql, AGENT, `${sixteen} kubernetes`, { vector: [1, 0] }).hits.map((hit) => [
        "noteId" in hit && hit.noteId,
        hit.matched,
      ]),
      [
        [role.id, "some"],
        [tum.id, "some"],
      ],
    );
    // Two words the index keeps apart, a letter and the same letter under a mark it doesn't drop, are two words.
    put(role, "x");
    put(bsc, "x\u0305");
    same(
      found("x x\u0305").map(([, matched]) => matched),
      ["some", "some"],
    );
    same(found("x\u0305"), [[bsc.id, "words"]]);
  },

  "a glossary term that takes most of the scoring budget doesn't cost the words after it": (
    sql,
    fixtures,
  ) => {
    migrate(sql);
    seed(sql, fixtures);
    const [role, tum] = [ROLE, TUM].map((path) => byPath(sql, path));
    ok(role && tum);
    putNote(sql, {
      id: "01M6G10SSARY00000000000003",
      path: "settings/glossary.md",
      raw: `---\nid: 01M6G10SSARY00000000000003\ntype: Settings\nkind: glossary\nterms: {alfa: [alfa1, alfa2, alfa3], bravo: [bravo1, bravo2, bravo3]}\n---\n`,
      rev: 1,
      hash: "glossary",
      seq: 500,
      class: "normal",
    });
    // Every spelling of both terms, and "beacon", in each of a long note's 3,600 sections. The first term costs
    // 14,400 pairs of the 24,000. The second doesn't fit whole, so only the spelling asked is scored, for 3,600.
    // That leaves room for "beacon", at 3,601.
    const all = "alfa alfa1 alfa2 alfa3 bravo bravo1 bravo2 bravo3 beacon";
    putChunks(
      sql,
      role.id,
      role.rev,
      Array.from({ length: 3_600 }, (_, i) => ({
        family: "normal" as const,
        header: `[Role › Part ${i}]`,
        text: all,
      })),
    );
    putChunks(sql, tum.id, tum.rev, [{ family: "normal", header: "[Application]", text: "beacon" }]);
    same(hitIds(search(sql, AGENT, "alfa bravo beacon")), [role.id, tum.id]);
    // A spelling the budget left out is still a word the long note holds: it is said to hold every one.
    same(search(sql, AGENT, "alfa bravo beacon").hits[0]?.matched, "words");
    // A word in more chunks than the whole budget is still scored when it is the rarest asked.
    const bsc = byPath(sql, BSC);
    ok(bsc);
    putChunks(
      sql,
      bsc.id,
      bsc.rev,
      Array.from({ length: 24_001 }, () => ({
        family: "normal" as const,
        header: "[Education]",
        text: "zulu",
      })),
    );
    same(hitIds(search(sql, AGENT, "zulu")), [bsc.id]);
  },

  "a type scope's ranking can't be moved by a word in a note of another type": (sql, fixtures) => {
    migrate(sql);
    seed(sql, fixtures);
    const documents = listNotes(sql).filter((note) => note.type === "Document");
    const others = listNotes(sql).filter((note) => note.type !== "Document" && note.class === "normal");
    const [first, second] = documents;
    ok(first && second && others.length >= 5);
    const put = (note: typeof first, text: string) =>
      putChunks(sql, note.id, note.rev, [{ family: "normal", header: `[${note.type}]`, text }]);
    put(first, "atlas");
    put(second, "beacon");
    const reader = { sensitive: false, types: ["Document"] };
    // With a word no note holds, which must cost the reader none of its budget.
    const asked = () =>
      search(sql, reader, "quasar atlas beacon").hits.map((hit) => [
        "noteId" in hit && hit.noteId,
        hit.score,
        hit.matched,
      ]);
    const before = asked();
    same(
      before.map(([, , matched]) => matched),
      ["some", "some"],
    );
    // Notes the reader can't see make "atlas" common. Weighed over the whole table, "beacon" would now count
    // for more, and the two would swap: the reader would learn what the hidden notes say.
    for (const note of others) put(note, "atlas atlas quasar nebula");
    same(asked(), before);
    // Nor by the rounding its hidden words leave in a score: two equal hits stay in the order of their ids.
    const [third, fourth, fifth] = others;
    ok(third && fourth && fifth);
    for (const note of others) putChunks(sql, note.id, note.rev, []);
    const tied = (word: string) => {
      for (const note of [third, fourth, fifth]) put(note, word);
      return search(sql, reader, "atlas beacon").hits.map((hit) => "noteId" in hit && hit.noteId);
    };
    same(tied("beacon"), tied("atlas"));
    // Nor by how many chunks it can't see: a scope reads a question's first three words, however large the record.
    const sixth = () => hitIds(search(sql, reader, "one two beacon"));
    const seventh = () => hitIds(search(sql, reader, "one two three beacon"));
    same([sixth(), seventh()], [[second.id], []]);
    const [hidden] = others;
    ok(hidden);
    putChunks(
      sql,
      hidden.id,
      hidden.rev,
      Array.from({ length: 4_000 }, (_, i) => ({
        family: "normal" as const,
        header: `[Part ${i}]`,
        text: "filler",
      })),
    );
    same([sixth(), seventh()], [[second.id], []]);
    // The person, who sees them all, does get the rarer word first.
    same(hitIds(search(sql, PERSON, "atlas beacon"))[0], second.id);
  },

  "a question's filler words rank no note, unless they are all it is": (sql, fixtures) => {
    migrate(sql);
    seed(sql, fixtures);
    const [role, tum] = [ROLE, TUM].map((path) => byPath(sql, path));
    ok(role && tum);
    putChunks(sql, role.id, role.rev, [
      { family: "normal", header: "[Role]", text: "What I did in the lab" },
    ]);
    putChunks(sql, tum.id, tum.rev, [{ family: "normal", header: "[Application]", text: "my major" }]);
    const found = (text: string) =>
      search(sql, AGENT, text).hits.map((hit) => ["noteId" in hit && hit.noteId, hit.matched]);
    // "what", "did", "I" and "in" are in the first note and say nothing: "major" is the question.
    same(found("What did I major in?"), [[tum.id, "words"]]);
    same(found("what did I do in the lab")[0], [role.id, "words"]);
    // Nothing but filler is still a search for those words.
    same(found("what did I")[0], [role.id, "words"]);
    // A question shouted in capitals marks no word as meant.
    same(found("WHAT DID I MAJOR IN?"), [[tum.id, "words"]]);
    // One capital among words without case still does: a year, another script.
    putChunks(sql, role.id, role.rev, [{ family: "normal", header: "[Role]", text: "IT work in 2026" }]);
    putChunks(sql, tum.id, tum.rev, [{ family: "normal", header: "[Application]", text: "Biology in 2026" }]);
    same(found("IT 2026"), [
      [role.id, "words"],
      [tum.id, "some"],
    ]);
    // A capital inside a question does: the grade, not the article.
    putChunks(sql, role.id, role.rev, [{ family: "normal", header: "[Role]", text: "final grade B" }]);
    putChunks(sql, tum.id, tum.rev, [{ family: "normal", header: "[Application]", text: "final grade A" }]);
    same(found("final grade A"), [
      [tum.id, "words"],
      [role.id, "some"],
    ]);
    same(found("কোন grade A পেয়েছি")[0], [tum.id, "some"]);
    same(
      found("a final grade").map(([, matched]) => matched),
      ["words", "words"],
    );
    putChunks(sql, role.id, role.rev, [
      { family: "normal", header: "[Role]", text: "What I did in the lab" },
    ]);
    // The person's glossary can make a filler word a term of theirs.
    putNote(sql, {
      id: "01M6G10SSARY00000000000001",
      path: "settings/glossary.md",
      raw: "---\nid: 01M6G10SSARY00000000000001\ntype: Settings\nkind: glossary\nterms: {IT: lab}\n---\n",
      rev: 1,
      hash: "glossary",
      seq: 500,
      class: "normal",
    });
    same(found("IT"), [[role.id, "words"]]);
  },

  "a word weighs by how rare it is in the whole record, whichever family holds it": (sql, fixtures) => {
    migrate(sql);
    seed(sql, fixtures);
    const [role, tum, bsc, ielts] = [ROLE, TUM, BSC, IELTS].map((path) => byPath(sql, path));
    ok(role && tum && bsc && ielts);
    const put = (note: typeof role, text: string) =>
      putChunks(sql, note.id, note.rev, [{ family: note.class, header: `[${note.type}]`, text }]);
    put(role, "notes on the fleet and its telemetry, with a line about listening to operators");
    put(tum, "the portal and its deadline");
    put(bsc, "courses and a thesis");
    // The only chunk of its family: FTS5's own score there is next to nothing, for any word.
    put(ielts, "listening listening");
    // Sensitive notes rank among the others by the same scale: the note about listening comes first.
    same(hitIds(search(sql, PERSON, "listening")), [ielts.id, role.id]);
    same(hitIds(search(sql, AGENT, "listening")), [role.id]);
    // And a rare word outweighs a common one, wherever each is held.
    put(tum, "the portal, its deadline and a line about telemetry");
    put(bsc, "courses, a thesis and a line about telemetry");
    same(hitIds(search(sql, PERSON, "telemetry listening")).slice(0, 2), [role.id, ielts.id]);
  },

  "a word finds its other forms, in English, and a word of another script stays whole": (sql, fixtures) => {
    migrate(sql);
    seed(sql, fixtures);
    const [role, tum] = [ROLE, TUM].map((path) => byPath(sql, path));
    ok(role && tum);
    putChunks(sql, role.id, role.rev, [
      { family: "normal", header: "[Role]", text: "Volunteer mentor. Annotated 4,000 sentences." },
    ]);
    putChunks(sql, tum.id, tum.rev, [{ family: "normal", header: "[Application]", text: SCRIPTS.bangla }]);
    for (const text of ["mentoring", "mentors", "annotate", "sentence"])
      same(hitIds(search(sql, AGENT, text)), [role.id], text);
    same(hitIds(search(sql, AGENT, "ment")), []);
    same(hitIds(search(sql, AGENT, "কম্পিউটার")), [tum.id]);
    same(hitIds(search(sql, AGENT, "কম")), []);
  },

  "the stemmer cuts a word exactly as the full-text index does": (sql) => {
    migrate(sql);
    // Porter's own examples for each step, words it leaves alone, and ones SQLite's byte-wise rules treat oddly.
    const words =
      `caresses ponies ties caress cats feed agreed plastered bled motoring sing conflated troubled sized
      hopping tanned falling hissing fizzed failed filing happy sky relational conditional rational valency
      digitizer conformably radically differently vilely analogously vietnamization predication operator feudalism
      decisiveness hopefulness callousness formality sensitivity sensibility triplicate formative formalize
      electricity electrical hopeful goodness revival allowance inference airliner gyroscopic adjustable defensible
      irritant replacement adjustment dependent adoption homologous communism activate angularity effective
      bowdlerize probate rate cease controll roll course courses coursed mentor mentors mentoring mentored
      annotate annotated annotation annotations cite cited citation citations supervisor supervised supervision
      university universities universe ielts acme robotics is as us a an be ing ings eed ed 3ed x1ing news
      straße strasse কম্পিউটার কম্পিউটারs 日本語 日本語s ${"a".repeat(64)}s ${"b".repeat(65)}s`
        .split(/\s+/)
        .filter(Boolean);
    words.forEach((word, i) =>
      sql.all("INSERT INTO chunks_fts_normal (rowid, header, text) VALUES (?, '', ?)", i + 1, word),
    );
    // Each word as the index stored it, against the stemmer's cut of it.
    sql.all("CREATE VIRTUAL TABLE stored USING fts5vocab(chunks_fts_normal, 'instance')");
    const stored = new Map(
      sql
        .all<{ term: string; doc: number }>("SELECT term, doc FROM stored")
        .map((row) => [row.doc, row.term]),
    );
    same(
      words.map((word, i) => [word, stored.get(i + 1)]),
      words.map((word) => [word, stem(word)]),
    );
  },

  "a word's other forms count in a note's current text, and a snippet starts at one": (sql, fixtures) => {
    migrate(sql);
    seed(sql, fixtures);
    const role = byPath(sql, ROLE);
    putChunks(sql, role.id, role.rev, [
      { family: "normal", header: "[Role]", text: "Volunteer mentor at the code club." },
    ]);
    same(hitIds(search(sql, AGENT, "mentoring")), [role.id]);
    // Edited elsewhere, and not re-indexed yet: the text still holds the word, in the form it always had.
    const filler = "Kept the robots running through the night shift. ".repeat(12);
    const raw = role.raw.replace(
      "Built the fleet",
      `${filler}Volunteer mentor at the code club. Built the fleet`,
    );
    putNote(sql, { ...role, raw, rev: 2, seq: 100 });
    const [hit] = search(sql, AGENT, "mentoring").hits;
    same(hit && "noteId" in hit && [hit.noteId, hit.matched], [role.id, "words"]);
    ok(hit?.snippet.startsWith("…") && hit.snippet.includes("Volunteer mentor"), hit?.snippet);
    // And once the form is gone from the text, so is the match.
    putNote(sql, { ...role, raw: role.raw, rev: 3, seq: 101 });
    same(hitIds(search(sql, AGENT, "mentoring")), []);
    // Greek's word-final sigma is the plain one to the index, and so to the note's current text.
    const greek = { ...role, raw: role.raw.replace("Built the fleet", "σος Built the fleet") };
    putNote(sql, { ...greek, rev: 4, seq: 102 });
    putChunks(sql, role.id, 4, [{ family: "normal", header: "[Role]", text: "σος" }]);
    putNote(sql, { ...greek, raw: `${greek.raw}\nEdited elsewhere.\n`, rev: 5, seq: 103 });
    same(hitIds(search(sql, AGENT, "σοσ")), [role.id]);
  },

  "notes judged down by their current text don't keep a current match out": (sql, fixtures) => {
    migrate(sql);
    seed(sql, fixtures);
    // A pool's worth of notes indexed with both words, each since edited down to one and not re-indexed.
    for (let i = 0; i < 100; i++) {
      const id = `01M6P00L${String(i).padStart(18, "0")}`;
      const raw = (body: string) => `---\nid: ${id}\ntype: Note\ntitle: Cluster ${i}\n---\n${body}\n`;
      const path = `notes/cluster-${i}.md`;
      putNote(sql, { id, path, raw: raw("atlas beacon"), rev: 1, hash: id, seq: 1000 + i, class: "normal" });
      putChunks(sql, id, 1, [{ family: "normal", header: "[Note]", text: "atlas beacon atlas beacon" }]);
      putNote(sql, { id, path, raw: raw("atlas"), rev: 2, hash: id, seq: 2000 + i, class: "normal" });
    }
    // The one note that holds both now ranks last by the index: it says them once, among other words.
    const role = byPath(sql, ROLE);
    putChunks(sql, role.id, role.rev, [
      {
        family: "normal",
        header: "[Role]",
        text: "an atlas and a beacon, among many other words in a longer note",
      },
    ]);
    const [first] = search(sql, AGENT, "atlas beacon").hits;
    same(first && "noteId" in first && [first.noteId, first.matched], [role.id, "words"]);
  },

  "a hit by meaning is said to hold a word its note gained since it was indexed": (sql, fixtures) => {
    migrate(sql);
    seed(sql, fixtures);
    const role = byPath(sql, ROLE);
    putChunks(sql, role.id, role.rev, [
      { family: "normal", header: "[Role]", text: "a passport file", vector: quantize([1, 0]) },
    ]);
    const asked = () => search(sql, AGENT, "visa", { vector: [1, 0] }).hits.map((hit) => hit.matched);
    same(asked(), ["meaning"]);
    const raw = role.raw.replace("Built the fleet", "The embassy issued a visa. Built the fleet");
    putNote(sql, { ...role, raw, rev: 2, seq: 100 });
    same(asked(), ["both"]);
    // And it ranks by what its text holds: above a note that says the one word the index knows three times over.
    const tum = byPath(sql, TUM);
    putChunks(sql, tum.id, tum.rev, [
      { family: "normal", header: "[Application]", text: "embassy embassy embassy" },
    ]);
    putChunks(sql, role.id, 1, [{ family: "normal", header: "[Role]", text: "the embassy file" }]);
    same(
      search(sql, AGENT, "embassy visa").hits.map((hit) => ["noteId" in hit && hit.noteId, hit.matched]),
      [
        [role.id, "words"],
        [tum.id, "some"],
      ],
    );
  },

  "a hit says what it holds, even when the keyword ranking had no room for it": (sql, fixtures) => {
    migrate(sql);
    seed(sql, fixtures);
    // More notes hold the word than the keyword ranking keeps; the last of them by id is the nearest in meaning.
    const ids = Array.from({ length: 101 }, (_, i) => `01M6P00L${String(i).padStart(18, "0")}`);
    ids.forEach((id, i) => {
      const raw = `---\nid: ${id}\ntype: Note\ntitle: Cluster ${i}\n---\nkubernetes\n`;
      putNote(sql, {
        id,
        path: `notes/cluster-${i}.md`,
        raw,
        rev: 1,
        hash: id,
        seq: 1000 + i,
        class: "normal",
      });
      putChunks(sql, id, 1, [
        {
          family: "normal",
          header: "[Note]",
          text: "kubernetes",
          ...(i === 100 && { vector: quantize([1, 0]) }),
        },
      ]);
    });
    const last = search(sql, AGENT, "kubernetes", { vector: [1, 0], limit: 100 }).hits.find(
      (hit) => "noteId" in hit && hit.noteId === ids[100],
    );
    same(last?.matched, "both");
  },

  "a glossary term scores the same however the question spells it": (sql, fixtures) => {
    migrate(sql);
    seed(sql, fixtures);
    const [role, tum] = [ROLE, TUM].map((path) => byPath(sql, path));
    ok(role && tum);
    putNote(sql, {
      id: "01M6G10SSARY00000000000002",
      path: "settings/glossary.md",
      raw: "---\nid: 01M6G10SSARY00000000000002\ntype: Settings\nkind: glossary\nterms: {SOP: statement of purpose}\n---\n",
      rev: 1,
      hash: "glossary",
      seq: 500,
      class: "normal",
    });
    putChunks(sql, role.id, role.rev, [
      { family: "normal", header: "[Role]", text: "My SOP with extra padding words one two three four." },
    ]);
    putChunks(sql, tum.id, tum.rev, [
      { family: "normal", header: "[Application]", text: "My statement of purpose." },
    ]);
    const asked = (text: string) =>
      search(sql, AGENT, text).hits.map((hit) => ["noteId" in hit && hit.noteId, hit.score, hit.matched]);
    // Typed in another case or with punctuation, the term is still one spelling, not two to add up.
    same(asked("sop"), asked("SOP"));
    same(asked("SOP?"), asked("SOP"));
    same(asked("statement of purpose"), asked("SOP"));
    // A term with many meanings is searched by its first four spellings, the question's own first.
    putNote(sql, {
      id: "01M6G10SSARY00000000000002",
      path: "settings/glossary.md",
      raw: "---\nid: 01M6G10SSARY00000000000002\ntype: Settings\nkind: glossary\nterms: {SOP: [statement of purpose, essay, letter, motive, pitch]}\n---\n",
      rev: 2,
      hash: "glossary-2",
      seq: 501,
      class: "normal",
    });
    putChunks(sql, role.id, role.rev, [{ family: "normal", header: "[Role]", text: "my pitch" }]);
    same(hitIds(search(sql, AGENT, "SOP")), [tum.id]);
    same(hitIds(search(sql, AGENT, "pitch")), [role.id, tum.id]);
    // Two of its spellings in one question are still one term, and both are among the ones searched.
    same(
      asked("motive pitch").map(([id, , matched]) => [id, matched]),
      [
        [role.id, "words"],
        [tum.id, "words"],
      ],
    );
    putNote(sql, {
      id: "01M6G10SSARY00000000000002",
      path: "settings/glossary.md",
      raw: "---\nid: 01M6G10SSARY00000000000002\ntype: Settings\nkind: glossary\nterms: {SOP: statement of purpose}\n---\n",
      rev: 3,
      hash: "glossary",
      seq: 502,
      class: "normal",
    });
    putChunks(sql, role.id, role.rev, [
      { family: "normal", header: "[Role]", text: "My SOP with extra padding words one two three four." },
    ]);
    // Under a type scope a term's later spellings go unread, and a note holding one of them is still read for it.
    putNote(sql, {
      id: "01M6G10SSARY00000000000002",
      path: "settings/glossary.md",
      raw: "---\nid: 01M6G10SSARY00000000000002\ntype: Settings\nkind: glossary\nterms: {SOP: [outline, essay, motivation letter]}\n---\n",
      rev: 4,
      hash: "glossary-4",
      seq: 503,
      class: "normal",
    });
    putChunks(sql, role.id, role.rev, [
      { family: "normal", header: "[Role]", text: "draft motivation letter" },
    ]);
    putChunks(sql, tum.id, tum.rev, [{ family: "normal", header: "[Application]", text: "an SOP outline" }]);
    same(
      search(sql, { sensitive: false, types: ["Role", "Application", "Settings"] }, "draft SOP").hits.map(
        (hit) => ["noteId" in hit && hit.noteId, hit.matched],
      ),
      [
        [role.id, "words"],
        [tum.id, "some"],
      ],
    );
    putChunks(sql, tum.id, tum.rev, [
      { family: "normal", header: "[Application]", text: "My statement of purpose." },
    ]);
    putNote(sql, {
      id: "01M6G10SSARY00000000000002",
      path: "settings/glossary.md",
      raw: "---\nid: 01M6G10SSARY00000000000002\ntype: Settings\nkind: glossary\nterms: {SOP: statement of purpose}\n---\n",
      rev: 5,
      hash: "glossary",
      seq: 504,
      class: "normal",
    });
    putChunks(sql, role.id, role.rev, [
      { family: "normal", header: "[Role]", text: "My SOP with extra padding words one two three four." },
    ]);
    // Said in two of its spellings, it is still one term: it weighs no more beside another word.
    same(asked("SOP statement of purpose four"), asked("SOP four"));
    same(
      asked("SOP").map(([, , matched]) => matched),
      ["words", "words"],
    );
  },

  "a note holding one common word of the question doesn't outrank the nearest in meaning": (
    sql,
    fixtures,
  ) => {
    migrate(sql);
    seed(sql, fixtures);
    const role = byPath(sql, ROLE);
    const others = listNotes(sql).filter((note) => note.class === "normal" && note.id !== role.id);
    const put = (note: typeof role, text: string, at: number) =>
      putChunks(sql, note.id, note.rev, [
        // Each a little further from the question's vector than the one before.
        {
          family: "normal",
          header: `[${note.type}]`,
          text,
          vector: quantize([Math.cos(at / 10), Math.sin(at / 10)]),
        },
      ]);
    // "document" is in most notes, "travel" in none: the passport is found by meaning alone, and is the nearest.
    put(role, "passport, expires 2031", 0);
    others.forEach((note, i) =>
      put(note, i < 6 ? `document ${i} of the application` : "an identity card", i + 1),
    );
    const asked = () => search(sql, AGENT, "travel document", { vector: [1, 0] });
    // The first question reads every vector into memory and compares each note's one chunk; the next uses them held.
    const loaded = asked().trace;
    same([loaded.vectors, loaded.compared], ["loaded", others.length + 1]);
    same(asked().trace.vectors, "held");
    const first = asked().hits[0];
    same(first && ["noteId" in first && first.noteId, first.matched], [role.id, "meaning"]);
    // One common word doesn't show a note far in meaning: "document 5" is the sixth nearest of the others.
    const far = others[5];
    ok(far);
    ok(!hitIds(asked()).includes(far.id), JSON.stringify(asked().hits));
    // And it says so: the near floor hid it, holding some of the words and standing under NEAR_Z.
    const hidden = asked().whys.find((why) => "noteId" in why && why.noteId === far.id);
    ok(
      hidden?.fate === "far" && hidden.words?.every === false && (hidden.meaning?.z ?? 1) < 1,
      JSON.stringify(hidden),
    );
    same(whyMissed(asked(), far.id).fate, "far");
    // The passport holds none of the words: only the meaning's ranking put it there, first and well above the rest.
    const [shown] = asked().whys;
    ok(shown?.fate === "shown" && !shown.words && shown.meaning?.rank === 1 && (shown.meaning.z ?? 0) > 1);
    // Holding every word is as strong as the meaning: first by words and fourth by meaning beats first by meaning.
    const third = others[2];
    ok(third);
    put(third, "the travel document of the application", 3);
    // The re-index dropped the held vectors, so this question reads them all again.
    const after = asked();
    same([hitIds(after)[0], after.trace.vectors], [third.id, "loaded"]);
  },

  "old matches never fill the keyword ranking's pool ahead of a current one": (sql, fixtures) => {
    migrate(sql);
    seed(sql, fixtures);
    for (let i = 0; i < 120; i++) {
      const id = `01M6P00L${String(i).padStart(18, "0")}`;
      const raw = `---\nid: ${id}\ntype: Note\ntitle: Cluster ${i}\n---\nkubernetes kubernetes cluster\n`;
      const path = `notes/cluster-${i}.md`;
      putNote(sql, { id, path, raw, rev: 1, hash: id, seq: 1000 + i, class: "normal" });
      putChunks(sql, id, 1, [
        { family: "normal", header: `[Note · Cluster ${i}]`, text: "kubernetes kubernetes cluster" },
      ]);
      // Edited since: the word is gone, and the re-index hasn't run.
      const edited = raw.replace("kubernetes kubernetes", "nomad");
      putNote(sql, { id, path, raw: edited, rev: 2, hash: id, seq: 2000 + i, class: "normal" });
    }
    const role = byPath(sql, ROLE);
    const filler = "Kept the robots running. ".repeat(20);
    const raw = role.raw.replace("Built the fleet", `${filler}I also ran kubernetes once. Built the fleet`);
    putNote(sql, { ...role, raw, rev: 2, seq: 3000 });
    const note = getNote(sql, role.id);
    ok(note);
    putChunks(sql, role.id, 2, chunkNote(note));
    same(hitIds(search(sql, AGENT, "kubernetes")), [role.id]);
  },

  "a retitled note's snippet still comes from the section that matched": (sql, fixtures) => {
    migrate(sql);
    seed(sql, fixtures);
    const role = byPath(sql, ROLE);
    const long = `${"Kept the robots running through the night shift. ".repeat(50)}\n\n## Plan\n\nShip the firmware fix.\n`;
    putNote(sql, { ...role, raw: `${role.raw}${long}`, rev: 2, seq: 100 });
    const indexed = getNote(sql, role.id);
    ok(indexed);
    putChunks(sql, role.id, 2, chunkNote(indexed));
    // The title is in every chunk's header, so after a retitle no old header is current.
    const raw = indexed.raw.replace("title: Software Engineering Intern, Acme Robotics", "title: SWE intern");
    putNote(sql, { ...indexed, raw, rev: 3, seq: 101 });
    const [hit] = search(sql, AGENT, "firmware").hits;
    equal(hit?.snippet, "Ship the firmware fix.");
  },

  "vectors rank by exact cosine and fuse with keywords by reciprocal rank": (sql, fixtures) => {
    migrate(sql);
    seed(sql, fixtures);
    const [role, tum, bsc, ielts] = [ROLE, TUM, BSC, IELTS].map((path) => byPath(sql, path));
    ok(role && tum && bsc && ielts);
    const put = (note: typeof role, text: string, vector: Array<number>) =>
      putChunks(sql, note.id, note.rev, [
        { family: note.class, header: `[${note.type}]`, text, vector: quantize(vector) },
      ]);
    put(role, "fleet telemetry dashboard", [1, 0, 0]);
    put(tum, "telemetry from the portal", [0.5, 0.8, 0]);
    put(bsc, "named entity recognition", [0, 1, 0.1]);
    // Nearest of all, but sensitive.
    put(ielts, "listening and writing", [0, 1, 0.1]);
    const vector = [0, 1, 0.1];
    // Keyword ranks role 1, tum 2; cosine ranks bsc 1, tum 2, role 3. Fused, by 1 / (60 + rank):
    same(scores(search(sql, AGENT, "telemetry", { vector })), [
      [role.id, 1 / 61 + 1 / 63],
      [tum.id, 1 / 62 + 1 / 62],
      [bsc.id, 1 / 61],
    ]);
    same(
      search(sql, AGENT, "telemetry", { vector }).hits.map((hit) => hit.matched),
      ["both", "both", "meaning"],
    );
    equal(search(sql, AGENT, "telemetry", { vector }).mode, "hybrid");
    ok(hitIds(search(sql, PERSON, "telemetry", { vector })).includes(ielts.id));
    same(search(sql, AGENT, "telemetry", { vector, limit: 1 }).hits.length, 1);
    // A limit is a whole number from 0 to 100, whatever a caller passes.
    for (const [limit, count] of [
      [-1, 0],
      [Number.NaN, 0],
      [1.5, 1],
      [1e9, 3],
    ] as const) {
      same(search(sql, AGENT, "telemetry", { vector, limit }).hits.length, count, String(limit));
    }
    // Without a vector, keyword-only, and it says so.
    const keyword = search(sql, AGENT, "telemetry");
    same([keyword.mode, hitIds(keyword)], ["keyword", [role.id, tum.id]]);
    // A question embedded another way, or vectors from another model, can't be compared: keyword-only.
    equal(search(sql, AGENT, "telemetry", { vector: [0, 1, 0.1, 0] }).mode, "keyword");
    // Written here as only the indexer writes vectors, which says so each time (`putChunks`): search holds them in
    // memory until then.
    sql.all("UPDATE vectors SET model = 'another-model'");
    sql.all("UPDATE meta SET value = 'vectors-changed-by-hand' WHERE key = 'chunks'");
    equal(search(sql, AGENT, "telemetry", { vector }).mode, "keyword");
  },

  "a limit only cuts the fused ranking: it never changes which hit comes first": (sql, fixtures) => {
    migrate(sql);
    seed(sql, fixtures);
    const [role, tum, bsc] = [ROLE, TUM, BSC].map((path) => byPath(sql, path));
    ok(role && tum && bsc);
    putChunks(sql, role.id, role.rev, [
      { family: "normal", header: "[Role]", text: "fleet telemetry dashboard" },
    ]);
    putChunks(sql, tum.id, tum.rev, [
      { family: "normal", header: "[Application]", text: "telemetry", vector: quantize([0.6, 0.8]) },
    ]);
    putChunks(sql, bsc.id, bsc.rev, [
      { family: "normal", header: "[Education]", text: "named entities", vector: quantize([0, 1]) },
    ]);
    // Second by words and by meaning, first fused.
    const vector = [0, 1];
    same(hitIds(search(sql, AGENT, "telemetry", { vector })), [tum.id, bsc.id, role.id]);
    same(hitIds(search(sql, AGENT, "telemetry", { vector, limit: 1 })), [tum.id]);
  },

  "one long note can't crowd other matches out of the keyword ranking": (sql, fixtures) => {
    migrate(sql);
    seed(sql, fixtures);
    const [role, tum] = [ROLE, TUM].map((path) => byPath(sql, path));
    ok(role && tum);
    const sections = Array.from({ length: 150 }, (_, i) => ({
      family: "normal" as const,
      header: `[Role › Part ${i}]`,
      text: "telemetry telemetry telemetry",
    }));
    putChunks(sql, role.id, role.rev, sections);
    putChunks(sql, tum.id, tum.rev, [{ family: "normal", header: "[Application]", text: "telemetry once" }]);
    same(hitIds(search(sql, AGENT, "telemetry")), [role.id, tum.id]);
  },

  "one long note's chunks, all nearest, can't crowd other notes out of the ranking by meaning": (
    sql,
    fixtures,
  ) => {
    migrate(sql);
    seed(sql, fixtures);
    const [role, tum, bsc] = [ROLE, TUM, BSC].map((path) => byPath(sql, path));
    ok(role && tum && bsc);
    // More chunks than search reads the rest of at first, every one nearer than any other note's.
    const sections = Array.from({ length: 450 }, (_, i) => ({
      family: "normal" as const,
      header: `[Role › Part ${i}]`,
      text: "fleet notes",
      vector: quantize([1, 0]),
    }));
    putChunks(sql, role.id, role.rev, sections);
    for (const [note, vector] of [
      [tum, [0.9, 0.44]],
      [bsc, [0.8, 0.6]],
    ] as const)
      putChunks(sql, note.id, note.rev, [
        { family: "normal", header: `[${note.type}]`, text: "elsewhere", vector: quantize([...vector]) },
      ]);
    same(hitIds(search(sql, AGENT, "telemetry", { vector: [1, 0] })), [role.id, tum.id, bsc.id]);
  },

  "a snippet finds the matched word however it is written, and starts there": (sql, fixtures) => {
    migrate(sql);
    seed(sql, fixtures);
    const role = byPath(sql, ROLE);
    const filler = "Kept the robots running through the night shift. ".repeat(12);
    const raw = role.raw.replace("Built the fleet", `${filler}Dr Okáfor reviewed the fleet`);
    putNote(sql, { ...role, raw, rev: 2, seq: 100 });
    const note = getNote(sql, role.id);
    ok(note);
    putChunks(sql, role.id, 2, chunkNote(note));
    const [hit] = search(sql, AGENT, "okafor").hits;
    ok(hit?.snippet.startsWith("…") && hit.snippet.includes("Dr Okáfor reviewed"), hit?.snippet);
    // Stretched with tatweel, and a word that only ends like another doesn't count as it.
    const arabic = role.raw.replace(
      "Built the fleet",
      `start artist ${filler}the جـامـعـة art fleet, by Ọ̀ṣun`,
    );
    putNote(sql, { ...role, raw: arabic, rev: 3, seq: 101 });
    const stretched = getNote(sql, role.id);
    ok(stretched);
    putChunks(sql, role.id, 3, chunkNote(stretched));
    for (const [question, word] of [
      ["جامعة", "جـامـعـة"],
      ["art -", "art fleet"],
      // Two marks on one letter, which NFC can't join into it.
      ["osun", "Ọ̀ṣun"],
      // A word that cuts into several, as FTS5 matches it: those words in a row.
      ["fleet-by", "fleet, by"],
    ] as const) {
      const snippet = search(sql, AGENT, question).hits[0]?.snippet ?? "";
      ok(snippet.startsWith("…") && snippet.includes(word), `${question}: ${snippet}`);
    }
  },

  "Bangla, Hindi and Arabic words match whole, with or without harakat": (sql) => {
    migrate(sql);
    const ids = Object.entries(SCRIPTS).map(([title, body], i) => {
      const id = `01M6SCR1PT00000000000000${i}${i}`;
      const raw = `---\nid: ${id}\ntype: Note\ntitle: ${title}\n---\n${body}\n`;
      putNote(sql, { id, path: `notes/${title}.md`, raw, rev: 1, hash: title, seq: i + 1, class: "normal" });
      const note = getNote(sql, id);
      ok(note);
      putChunks(sql, id, 1, chunkNote(note));
      return id;
    });
    const [bangla, hindi, arabic, joined] = ids;
    same(hitIds(search(sql, AGENT, "বিশ্ববিদ্যালয়ে")), [bangla]);
    // The same word with য় typed as two code points.
    same(hitIds(search(sql, AGENT, "বিশ্ববিদ্যাল\u09AF\u09BCে")), [bangla]);
    same(hitIds(search(sql, AGENT, "विश्वविद्यालय कंप्यूटर")), [hindi]);
    // A piece of a word, cut at a vowel sign, is not a word.
    same(hitIds(search(sql, AGENT, "কম")), []);
    same(hitIds(search(sql, AGENT, "क")), []);
    // The text is vocalized; the question isn't, then is.
    same(hitIds(search(sql, AGENT, "جامعة القاهرة")), [arabic]);
    same(hitIds(search(sql, AGENT, "جَامِعَةِ")), [arabic]);
    // র‍্য is typed with a zero-width joiner, which unicode61 reads as a space; Persian and Urdu use a ZWNJ.
    same(hitIds(search(sql, AGENT, "র্যাংকিং")), [joined]);
    same(hitIds(search(sql, AGENT, "্যাংকিং")), []);
    same(hitIds(search(sql, AGENT, "میخواهم")), [joined]);
  },

  "the tokenizer migration keeps every chunk searchable, as whole words": (sql) => {
    migrate(sql);
    // The record as the version before it left it: unicode61 cutting words at combining marks.
    for (const family of ["normal", "sensitive"]) {
      sql.all(`DROP TABLE chunks_fts_${family}`);
      sql.all(
        `CREATE VIRTUAL TABLE chunks_fts_${family} USING fts5(header, text, tokenize = 'unicode61 remove_diacritics 2')`,
      );
    }
    const id = "01M6SCR1PT000000000000MIGR";
    const raw = `---\nid: ${id}\ntype: Note\ntitle: Bangla\n---\n${SCRIPTS.bangla}\n`;
    putNote(sql, { id, path: "notes/bangla.md", raw, rev: 1, hash: "bn", seq: 1, class: "normal" });
    const note = getNote(sql, id);
    ok(note);
    putChunks(sql, id, 1, chunkNote(note));
    // Back to the version before the tokenizer migration, without what the ones after it added (the leases' rev,
    // the fills table, the sync clients' owners, the secrets' proposals, the files' paths and names, the audit
    // rows' background mark, the ORCID works proposed, the files' upload times and shares, the expiry reminders, the
    // proposals counter, the manifest's runs, the approvals' askers, the disconnected apps). The stemming migration
    // after them only makes the search tables again; the files' `textRead`, which search reads, goes last.
    sql.all("ALTER TABLE inbox_leases DROP COLUMN rev");
    sql.all("DROP TABLE fills");
    sql.all("ALTER TABLE clients DROP COLUMN actor");
    sql.all("ALTER TABLE secrets DROP COLUMN proposalId");
    sql.all("DROP INDEX files_path");
    sql.all("ALTER TABLE files DROP COLUMN path");
    sql.all("ALTER TABLE files DROP COLUMN name");
    sql.all("ALTER TABLE audit DROP COLUMN background");
    sql.all("DROP TABLE orcid_works");
    sql.all("ALTER TABLE files DROP COLUMN uploadedAt");
    sql.all("ALTER TABLE files DROP COLUMN sharedAt");
    sql.all("ALTER TABLE files DROP COLUMN shares");
    sql.all("DROP TABLE reminders");
    sql.all("DROP TRIGGER proposals_added");
    sql.all("DROP TRIGGER proposals_changed");
    sql.all("DROP INDEX schema_run");
    for (const column of ["runId", "actor", "at"]) sql.all(`ALTER TABLE schema DROP COLUMN ${column}`);
    sql.all("DROP INDEX approvals_plan");
    sql.all("ALTER TABLE approvals DROP COLUMN actor");
    sql.all("DROP TABLE blocked_apps");
    sql.all("INSERT INTO audit (at, actor, tool, noteIds) VALUES (1, 'connection:old', 'get', '[]')");
    sql.all("ALTER TABLE audit DROP COLUMN searched");
    sql.all("DROP TABLE last_searches");
    sql.all("ALTER TABLE approvals DROP COLUMN requesters");
    sql.all("ALTER TABLE connections DROP COLUMN directReads");
    sql.all("DROP INDEX audit_created");
    sql.all("ALTER TABLE audit DROP COLUMN createdNote");
    sql.all("ALTER TABLE audit DROP COLUMN successSeq");
    sql.all("DROP TABLE export_rows");
    sql.all("DROP TABLE exports");
    sql.all("UPDATE meta SET value = ? WHERE key = 'schemaVersion'", String(SCHEMA_VERSION - 26));
    // The bug: a fragment matched inside other words.
    same(hitIds(search(sql, AGENT, "কম")), [id]);
    sql.all("ALTER TABLE files DROP COLUMN textRead");
    sql.all("ALTER TABLE files DROP COLUMN textConsent");
    for (const trigger of ["files_added", "files_changed", "files_removed"])
      sql.all(`DROP TRIGGER ${trigger}`);
    sql.all("ALTER TABLE notes DROP COLUMN deletedFile");
    sql.all("ALTER TABLE files DROP COLUMN deletedBy");
    sql.all("ALTER TABLE files DROP COLUMN pageImages");
    same(migrate(sql), { from: SCHEMA_VERSION - 26, to: SCHEMA_VERSION });
    // A row from before the background mark reads as a foreground call.
    same(sql.all("SELECT background FROM audit"), [{ background: 0 }]);
    same(hitIds(search(sql, AGENT, "কম্পিউটার")), [id]);
    same(hitIds(search(sql, AGENT, "কম")), []);
  },

  "the stemming migration keeps every chunk searchable, by any form of its words": (sql) => {
    migrate(sql);
    // The record as the version before it left it: words matched only as written.
    for (const family of ["normal", "sensitive"]) {
      sql.all(`DROP TABLE chunks_fts_${family}`);
      sql.all(
        `CREATE VIRTUAL TABLE chunks_fts_${family} USING fts5(header, text,
          tokenize = "unicode61 remove_diacritics 2 categories 'L* N* Co M*'")`,
      );
    }
    const notes = (["normal", "sensitive"] as const).map((family, i) => {
      const id = `01M6STEM00000000000000MIG${i}`;
      // Kashida between the letters of the Arabic word, which the index holds folded away.
      const raw = `---\nid: ${id}\ntype: Note\ntitle: ${family}\n---\nVolunteer mentor at the code club, جـامـعـة.\n`;
      putNote(sql, { id, path: `notes/${family}.md`, raw, rev: 1, hash: family, seq: i + 1, class: family });
      const note = getNote(sql, id);
      ok(note);
      putChunks(sql, id, 1, chunkNote(note));
      return id;
    });
    sql.all("ALTER TABLE audit DROP COLUMN searched");
    sql.all("DROP TABLE last_searches");
    sql.all("ALTER TABLE approvals DROP COLUMN requesters");
    sql.all("ALTER TABLE connections DROP COLUMN directReads");
    sql.all("DROP INDEX audit_created");
    sql.all("ALTER TABLE audit DROP COLUMN createdNote");
    sql.all("ALTER TABLE audit DROP COLUMN successSeq");
    sql.all("DROP TABLE export_rows");
    sql.all("DROP TABLE exports");
    sql.all("UPDATE meta SET value = ? WHERE key = 'schemaVersion'", String(SCHEMA_VERSION - 13));
    same(hitIds(search(sql, PERSON, "mentoring")), []);
    same(hitIds(search(sql, PERSON, "جامعة")).toSorted(), notes);
    // The migrations after it add a column search reads and the files counter's triggers, so they go only now.
    sql.all("ALTER TABLE files DROP COLUMN textRead");
    sql.all("ALTER TABLE files DROP COLUMN textConsent");
    for (const trigger of ["files_added", "files_changed", "files_removed"])
      sql.all(`DROP TRIGGER ${trigger}`);
    sql.all("ALTER TABLE notes DROP COLUMN deletedFile");
    sql.all("ALTER TABLE files DROP COLUMN deletedBy");
    sql.all("ALTER TABLE files DROP COLUMN pageImages");
    same(migrate(sql), { from: SCHEMA_VERSION - 13, to: SCHEMA_VERSION });
    same(hitIds(search(sql, PERSON, "mentoring")).toSorted(), notes);
    // What was folded stays folded: nothing stops matching while a record waits for a re-index it no longer needs.
    same(hitIds(search(sql, PERSON, "جامعة")).toSorted(), notes);
    same(tables(sql), ALL_TABLES);
    // Each family is refilled from its own chunks only.
    same(hitIds(search(sql, AGENT, "mentor")), [notes[0]]);
  },
};

export function runCase(name: string, sql: Sql, fixtures: ReadonlyArray<Fixture>): CaseResult {
  const run = cases[name];
  if (!run) return { ok: false, error: `no case named ${name}` };
  try {
    run(sql, fixtures);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? (error.stack ?? error.message) : String(error) };
  }
}
