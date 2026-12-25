import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { ulid } from "./ids.ts";
import { must } from "./must.ts";
import { parseNote, str } from "./note.ts";
import type { Fields } from "./note.ts";
import { patch } from "./patch.ts";
import type { YamlValue } from "./patch.ts";
import { ownershipCode, titleHash } from "./profiles.ts";
import {
  detect,
  expiresIn,
  headline,
  nextStageAt,
  stageOf,
  meetsEdges,
  overview,
  requirementsOf,
  reviewQueue,
  verifyOps,
} from "./review.ts";
import type { Detector, ReviewNote } from "./review.ts";
import { parseManifest, validate } from "./schema.ts";

const ROOT = join(import.meta.dirname, "../../../fixtures/nadia");
const manifest = parseManifest(readFileSync(join(ROOT, "okf-base.yaml"), "utf8"));
const fixture: Array<ReviewNote> = readdirSync(ROOT, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".md"))
  .toSorted()
  .map((path) => {
    const { data } = parseNote(readFileSync(join(ROOT, path), "utf8"));
    return { id: must(str(data["id"]), path), path, data };
  });
const NOW = Date.UTC(2026, 10, 15);
const day = (d: string) => Date.parse(`${d}T00:00:00Z`);
const at = (path: string) => {
  const note = fixture.find((n) => n.path === path);
  if (!note) throw new Error(path);
  return note;
};
const BSC = at("facts/education/bsc-northvale.md");
const ROLE = at("facts/roles/acme-intern-2025.md");
const IELTS = at("facts/tests/ielts-2026-11.md");
const OLD_IELTS = at("facts/tests/ielts-2025-03.md");
const TUM = at("applications/tum-msc-informatics-2027/application.md");
const TRF = at("documents/ielts-trf-2026.md");
const PAPER = at("facts/papers/swahili-ner-2026.md");
const LINKEDIN = at("profiles/linkedin.md");

const fieldsOf = (data: Partial<Fields>): Fields =>
  Object.fromEntries(
    Object.entries(data).filter((entry): entry is [string, YamlValue] => entry[1] !== undefined),
  );

const note = (path: string, data: Partial<Fields>): ReviewNote => {
  const id = ulid();
  return { id, path, data: { id, ...fieldsOf(data) } };
};
const gre = (writing: number) =>
  note("facts/tests/gre.md", {
    type: "TestScore",
    test: "gre",
    overall: 325,
    sections: { verbal: 158, quantitative: 167, writing },
    date: "2025-10-20",
    sources: [{ resource: "../../documents/ielts-trf-2026.md" }],
  });

const impossibleGre = (writing: number) =>
  detect([...fixture, gre(writing)], manifest, NOW).filter((c) => c.detector === "impossible");

const edited = (base: ReviewNote, changes: Readonly<Record<string, YamlValue | undefined>>): ReviewNote => ({
  ...base,
  data: Object.fromEntries(
    Object.entries({ ...base.data, ...changes }).flatMap(([k, v]) => (v === undefined ? [] : [[k, v]])),
  ),
});
const replace = (notes: ReadonlyArray<ReviewNote>, next: ReviewNote) =>
  notes.map((n) => (n.id === next.id ? next : n));
const found = (notes: ReadonlyArray<ReviewNote>) =>
  detect(notes, manifest, NOW).map((c) => `${c.noteId}:${c.detector}:${c.field ?? ""}`);

const flagsOf = (...sources: ReadonlyArray<YamlValue>) =>
  detect([edited(ROLE, { sources: [...sources] })], manifest, NOW).filter((c) => c.detector === "proof");

describe("headlines", () => {
  it("fill the type's template from stored fields and leave out parts with a missing value", () => {
    expect(headline(BSC, manifest)).toBe(
      "BSc Computer Science · Northvale University · 2021–2025 · CGPA 3.82",
    );
    expect(headline(IELTS, manifest)).toBe("ielts-academic · 8.0 · 2026-11-02 · expires 2028-11");
    expect(headline(edited(ROLE, { end: undefined }), manifest)).toBe(
      "Software Engineering Intern, Acme Robotics · Acme Robotics",
    );
    expect(headline(BSC, null)).toBe("BSc Computer Science · Northvale University · 2021–2025");
    expect(headline(edited(BSC, { type: "Fact" }), null)).toBe("BSc Computer Science, Northvale University");
  });

  it("reach into a connector's block, and take the year of a date that has only a year", () => {
    const title = "Named Entity Recognition for Low-Resource Swahili News";
    expect(headline(PAPER, manifest)).toBe(`${title} · author 1`);
    const synced = { venue: "Journal of Fictional Linguistics", published: "2026" };
    expect(headline(edited(PAPER, { synced }), manifest)).toBe(
      `${title} · Journal of Fictional Linguistics · 2026 · author 1`,
    );
    expect(headline(edited(PAPER, { position: undefined, synced: { position: 2 } }), manifest)).toBe(
      `${title} · author 2`,
    );
    expect(headline(edited(PAPER, { synced: { position: 2 } }), manifest)).toBe(`${title} · author 1`);
  });
});

describe("the fixture record", () => {
  it("has no flags, only what is really true of it", () => {
    expect(found(fixture)).toEqual([`${PAPER.id}:proof:`, `${ROLE.id}:proof:`]);
    const { items, counts } = overview(fixture, manifest, NOW);
    const ielts = items.find((i) => i.noteId === IELTS.id);
    expect(ielts).toMatchObject({
      mark: "checked",
      usedBy: [TUM.id],
      aside: "proof: IELTS Test Report Form, November 2026 p1",
    });
    expect(items.find((i) => i.noteId === OLD_IELTS.id)).toMatchObject({
      superseded: true,
      aside: "superseded",
    });
    expect(counts).toMatchObject({ checked: 1, wrong: 0, conflict: 0 });
  });

  it("counts the record's items, not the work waiting on it: inbox items and questions", () => {
    const waiting = [
      note("inbox/a.md", { type: "InboxItem" }),
      note("questions/b.md", { type: "Question", title: "Which came first?", status: "open" }),
    ];
    const { items, counts } = overview([...fixture, ...waiting], manifest, NOW);
    expect(counts.items).toBe(overview(fixture, manifest, NOW).counts.items);
    expect(items.some((i) => i.type === "Question" || i.type === "InboxItem")).toBe(false);
  });
});

describe("detectors", () => {
  it("resolves a revision citation by stable identity when checking for a missing source", () => {
    const cited = edited(ROLE, { sources: [{ resource: `${PAPER.id}#body@1` }] });
    const flags = (notes: ReadonlyArray<ReviewNote>) =>
      detect(notes, manifest, NOW).filter((c) => c.noteId === ROLE.id && c.detector === "proof");
    expect(flags([cited, { ...PAPER, path: "papers/renamed.md" }])).toEqual([]);
    expect(flags([cited])).toHaveLength(1);
    expect(flags([edited(ROLE, { sources: [`file:${"a".repeat(64)}#p2`] })])).toHaveLength(1);
  });

  it("takes a web page or a chat as a source, and still misses a note that isn't there", () => {
    expect(flagsOf({ resource: "https://github.com/nadiakarim/buskoi" })).toEqual([]);
    expect(flagsOf("chat:nadia 2026-11-02 (the end date is right)")).toEqual([]);
    expect(
      flagsOf({ resource: "https://example.org" }, { resource: "../../documents/missing.md" }),
    ).toHaveLength(1);
  });

  it("reopens changed evidence and reuses the question only while the field still matches", () => {
    const a = { ...note("a.md", { type: "Project", title: "BusKoi", summary: "Decision: GPS" }), rev: 1 };
    const b = { ...note("b.md", { type: "Project", title: "BusKoi", summary: "Decision: Riders" }), rev: 1 };
    const q = note("question.md", {
      type: "Question",
      status: "open",
      about: a.id,
      field: "summary",
      was: "Decision: GPS",
    });
    const flags = (notes: Array<ReviewNote>) =>
      detect(notes, null, NOW).filter((c) => c.detector === "conflict" && c.noteId === a.id);
    expect(flags([a, b, q])[0]?.question).toBe(q.id);
    expect(
      flags([{ ...a, data: { ...a.data, summary: "Decision: gps" } }, b, q])[0]?.question,
    ).toBeUndefined();
    const keep = { ...a, rev: 2, data: { ...a.data, supersedes: b.id, supersedes_rev: b.rev } };
    expect(flags([keep, b])).toEqual([]);
    const latest = note("latest.md", {
      type: "Project",
      title: "BusKoi",
      supersedes: a.id,
      supersedes_rev: keep.rev,
    });
    expect(detect([keep, { ...b, rev: 2 }, latest], null, NOW)).toMatchObject([
      { noteId: latest.id, decision: a.id, related: [b.id, a.id] },
    ]);
    expect(flags([keep, { ...b, rev: 2 }])[0]?.field).toBe("supersedes");
    expect(flags([keep, b, { ...b, id: ulid(), path: "third.md" }])[0]?.field).toBe("summary");
  });
  it("note vs its document: a cited field that differs from what the document says, with the document's value as the fix", () => {
    const notes = replace(fixture, edited(BSC, { cgpa: 3.71 }));
    const [check] = detect(notes, manifest, NOW).filter((c) => c.detector === "document");
    expect(check).toMatchObject({
      noteId: BSC.id,
      field: "cgpa",
      evidence: "Bachelor transcript, Northvale University p2 says 3.82",
      fix: { field: "cgpa", value: 3.82 },
    });
  });

  it("note vs note: one item with two values is a conflict on both, fixed only toward a verified value", () => {
    const copy = note("facts/tests/ielts-2026-11-copy.md", {
      ...IELTS.data,
      overall: 7.5,
      verified: undefined,
    });
    const checks = detect([...fixture, edited(copy, { verified: undefined })], manifest, NOW).filter(
      (c) => c.detector === "conflict",
    );
    expect(checks).toEqual([
      expect.objectContaining({ noteId: copy.id, field: "overall", fix: { field: "overall", value: 8 } }),
    ]);
  });

  it("flags a duplicate once, never the note it duplicates", () => {
    const copy = note("facts/roles/acme-intern-2025-2.md", { ...ROLE.data });
    expect(found([...fixture, copy]).filter((c) => c.includes(":duplicate:"))).toEqual([
      `${copy.id}:duplicate:`,
    ]);
  });

  it("superseded history is not a duplicate or conflict of what replaced it", () => {
    const retake = note("facts/tests/ielts-2026-11-b.md", {
      ...IELTS.data,
      overall: 8.5,
      sections: { listening: 9, reading: 8.5, writing: 8, speaking: 8 },
      supersedes: "ielts-2026-11.md",
      verified: undefined,
    });
    expect(found([...fixture, retake]).filter((c) => /conflict|duplicate/.test(c))).toEqual([]);
  });

  it("reads a GRE's essay on its own scale: 0 to 6 in half points, not 130 to 170", () => {
    expect(impossibleGre(4.5)).toEqual([]);
    expect(impossibleGre(6.5)).toMatchObject([
      { field: "sections", evidence: expect.stringContaining("0 to 6") },
    ]);
    expect(impossibleGre(4.3)).toHaveLength(1);
    for (let tenths = -10; tenths <= 80; tenths++) {
      const writing = tenths / 10;
      expect(impossibleGre(writing).length, String(writing)).toBe(
        writing >= 0 && writing <= 6 && tenths % 5 === 0 ? 0 : 1,
      );
    }
  });

  it("names spelled two ways, toward the spelling most notes use", () => {
    const masters = note("facts/education/msc-northvale.md", {
      type: "Education",
      title: "MSc, Northvale",
      institution: "Northvale University",
      degree: "MSc Computer Science",
      sources: [{ resource: "../../documents/transcript-bsc.md" }],
    });
    const typo = note("facts/roles/ta-2024.md", {
      type: "Role",
      title: "Teaching Assistant",
      org: "Northvale Univeristy",
      start: "2024-01-10",
      sources: [{ resource: "../../documents/transcript-bsc.md" }],
    });
    const [check, ...rest] = detect([...fixture, masters, typo], manifest, NOW).filter(
      (c) => c.detector === "spelling",
    );
    expect(rest).toEqual([]);
    expect(check).toMatchObject({
      noteId: typo.id,
      field: "org",
      fix: { field: "org", value: "Northvale University" },
    });
    expect(found([...fixture, masters])).not.toContain(`${masters.id}:spelling:degree`);
  });

  it("an expired item an open application relies on, when nothing valid stands beside it", () => {
    const notes = fixture.filter((n) => n.id !== IELTS.id && n.id !== TRF.id);
    expect(detect(notes, manifest, NOW).filter((c) => c.detector === "expired")).toEqual([
      {
        noteId: TUM.id,
        detector: "expired",
        field: "requirements",
        evidence:
          "Relies on IELTS Academic, March 2025, which expires 2027-03-15, before its deadline 2027-05-31",
        related: [OLD_IELTS.id],
      },
      {
        noteId: OLD_IELTS.id,
        detector: "expired",
        field: "expires",
        evidence: "Expires 2027-03-15, before TUM MSc Informatics, Winter 2027's deadline 2027-05-31",
        related: [TUM.id],
      },
    ]);
    const low = note("facts/tests/ielts-low.md", {
      ...OLD_IELTS.data,
      overall: 5,
      date: "2026-06-01",
      expires: "2028-06-01",
    });
    expect(found([...notes, low]).filter((c) => c.includes(":expired:"))).toEqual([
      `${TUM.id}:expired:requirements`,
      `${OLD_IELTS.id}:expired:expires`,
    ]);
    const decided = replace(notes, edited(TUM, { status: "decision" }));
    expect(found(decided).filter((c) => c.includes(":expired:"))).toEqual([]);
  });

  it("an item expiring within 60 days is flagged, and so is an application it alone keeps valid today", () => {
    const passport = note("identity/passport-uto.md", {
      type: "IdDocument",
      title: "Passport, Utopia",
      kind: "passport",
      issuer: "UTO",
      expires: "2026-12-20",
    });
    const visa = note("applications/visa-2027/application.md", {
      type: "Application",
      title: "Student visa",
      kind: "university",
      deadline: "2027-08-01",
      status: "preparing",
      requirements: [{ need: "A valid passport", check: { type: "IdDocument", kind: "passport" } }],
    });
    const checks = detect([...fixture, passport, visa], manifest, NOW).filter(
      (c) => c.detector === "expiring",
    );
    expect(checks).toEqual([
      {
        noteId: passport.id,
        detector: "expiring",
        field: "expires",
        evidence: "Expires 2026-12-20, in 35 days",
        related: [],
      },
      {
        noteId: visa.id,
        detector: "expiring",
        field: "requirements",
        evidence: "Relies on Passport, Utopia, which expires 2026-12-20, in 35 days",
        related: [passport.id],
      },
    ]);
    const { items } = overview([...fixture, passport, visa], manifest, NOW);
    expect(items.find((i) => i.noteId === passport.id)?.mark).toBe("stale");
    expect(items.find((i) => i.noteId === visa.id)?.aside).toBe(checks[1]?.evidence);
    const renewed = note("identity/passport-uto-2036.md", { ...passport.data, expires: "2036-12-01" });
    expect(found([...fixture, passport, renewed, visa]).filter((c) => c.includes(":expiring:"))).toEqual([
      `${passport.id}:expiring:expires`,
    ]);
    const superseding = note("identity/passport-uto-2036.md", {
      ...renewed.data,
      supersedes: "passport-uto.md",
    });
    expect(found([...fixture, passport, superseding, visa]).filter((c) => c.includes(":expiring:"))).toEqual(
      [],
    );
    for (const expires of ["2027-01-15", "2026-11-14"])
      expect(
        found([...fixture, edited(passport, { expires })]).filter((c) => c.includes(":expiring:")),
      ).toEqual([]);
  });

  it("reminders fall 60, 30 and 7 days before an item expires and on the day, at the start of each (UTC)", () => {
    expect(
      [
        "2026-10-20",
        "2026-10-21",
        "2026-11-20",
        "2026-12-12",
        "2026-12-13",
        "2026-12-19",
        "2026-12-20",
        "2026-12-21",
      ].map((d) => stageOf("2026-12-20", day(d) + 3_600_000)),
    ).toEqual([undefined, 60, 30, 30, 7, 7, 0, undefined]);
    expect(nextStageAt("2026-12-20", NOW)).toBe(day("2026-11-20"));
    expect(nextStageAt("2026-12-20", day("2026-11-20"))).toBe(day("2026-12-13"));
    expect(nextStageAt("2026-12-20", day("2026-12-20"))).toBeUndefined();
    expect(nextStageAt("not a date", NOW)).toBeUndefined();
    expect(expiresIn("2026-11-16", NOW)).toBe("2026-11-16, in 1 day");
    expect(expiresIn("2026-11-15", NOW + 3_600_000)).toBe("2026-11-15, today");
  });

  it("checked over a year ago is stale", () => {
    const old = edited(IELTS, { verified: { by: "human", at: "2025-10-01", rev: 2, fields: ["overall"] } });
    const { items } = overview(replace(fixture, old), manifest, NOW);
    expect(items.find((i) => i.noteId === IELTS.id)?.mark).toBe("stale");
  });
});

interface Seed {
  readonly why: string;
  readonly notes: (base: ReadonlyArray<ReviewNote>) => Array<ReviewNote>;
  readonly expect: (notes: ReadonlyArray<ReviewNote>) => ReadonlyArray<string>;
}

const by = (notes: ReadonlyArray<ReviewNote>, path: string) => notes.find((n) => n.path === path)?.id ?? "";
const add =
  (...extra: Array<ReviewNote>) =>
  (base: ReadonlyArray<ReviewNote>) => [...base, ...extra];
const swap = (next: ReviewNote) => (base: ReadonlyArray<ReviewNote>) => replace(base, next);
const flag = (path: string, detector: Detector) => (notes: ReadonlyArray<ReviewNote>) => [
  `${by(notes, path)}:${detector}`,
];
const none = () => [];
const PROOF = [{ resource: "../../documents/transcript-bsc.md", fields: ["institution"] }];
const role = (path: string, data: Partial<Fields>) =>
  note(path, { type: "Role", kind: "job", sources: PROOF, ...data });
const score = (path: string, data: Partial<Fields>) =>
  note(path, { type: "TestScore", sources: [{ resource: "../../documents/ielts-trf-2026.md" }], ...data });

const SEEDS: Array<Seed> = [
  { why: "CGPA mistyped", notes: swap(edited(BSC, { cgpa: 3.71 })), expect: flag(BSC.path, "document") },
  { why: "scale mistyped", notes: swap(edited(BSC, { scale: 5 })), expect: flag(BSC.path, "document") },
  {
    why: "expiry off by a year",
    notes: swap(edited(IELTS, { expires: "2029-11-02" })),
    expect: flag(IELTS.path, "document"),
  },
  { why: "CGPA rounded up", notes: swap(edited(BSC, { cgpa: 3.9 })), expect: flag(BSC.path, "document") },
  {
    why: "ends before it starts",
    notes: swap(edited(ROLE, { end: "2024-09-30", sources: PROOF })),
    expect: flag(ROLE.path, "impossible"),
  },
  {
    why: "CGPA above the scale",
    notes: add(
      note("facts/education/hsc.md", {
        type: "Education",
        institution: "Lakeview College",
        degree: "HSC",
        cgpa: 5.4,
        scale: 5,
        sources: PROOF,
      }),
    ),
    expect: flag("facts/education/hsc.md", "impossible"),
  },
  {
    why: "IELTS above 9",
    notes: add(score("facts/tests/ielts-x.md", { test: "ielts-academic", overall: 9.5, date: "2024-01-10" })),
    expect: flag("facts/tests/ielts-x.md", "impossible"),
  },
  {
    why: "IELTS band not a half",
    notes: add(score("facts/tests/ielts-y.md", { test: "ielts-academic", overall: 7.3, date: "2024-02-10" })),
    expect: flag("facts/tests/ielts-y.md", "impossible"),
  },
  {
    why: "IELTS overall disagrees with its sections",
    notes: swap(edited(OLD_IELTS, { overall: 7.5 })),
    expect: flag(OLD_IELTS.path, "impossible"),
  },
  {
    why: "TOEFL above 120",
    notes: add(score("facts/tests/toefl.md", { test: "toefl-ibt", overall: 125, date: "2024-03-10" })),
    expect: flag("facts/tests/toefl.md", "impossible"),
  },
  {
    why: "GRE below 260",
    notes: add(score("facts/tests/gre.md", { test: "gre", overall: 250, date: "2024-04-10" })),
    expect: flag("facts/tests/gre.md", "impossible"),
  },
  {
    why: "issued after it expires",
    notes: swap(edited(TRF, { issued: "2029-01-01" })),
    expect: flag(TRF.path, "impossible"),
  },
  {
    why: "a role with no source",
    notes: add(
      role("facts/roles/cafe.md", {
        org: "Corner Cafe",
        title: "Barista",
        start: "2023-01-01",
        sources: undefined,
      }),
    ),
    expect: flag("facts/roles/cafe.md", "proof"),
  },
  {
    why: "a source that isn't in the record",
    notes: add(
      role("facts/roles/lab.md", {
        org: "Vision Lab",
        title: "Research Assistant",
        start: "2024-05-01",
        sources: [{ resource: "../../documents/missing.md" }],
      }),
    ),
    expect: flag("facts/roles/lab.md", "proof"),
  },
  {
    why: "two end dates for one degree",
    notes: add(note("facts/education/bsc-copy.md", { ...BSC.data, end: "2025-08-30" })),
    expect: (n) => [`${BSC.id}:conflict`, `${by(n, "facts/education/bsc-copy.md")}:conflict`],
  },
  {
    why: "a role filed twice",
    notes: add(note("facts/roles/acme-copy.md", { ...ROLE.data, sources: PROOF })),
    expect: flag("facts/roles/acme-copy.md", "duplicate"),
  },
  {
    why: "a score filed twice",
    notes: add(note("facts/tests/ielts-copy.md", { ...IELTS.data, verified: undefined })),
    expect: flag("facts/tests/ielts-copy.md", "duplicate"),
  },
  {
    why: "employer misspelt",
    notes: add(
      role("facts/roles/acme-2026.md", { org: "Acme Robtics", title: "Engineer", start: "2026-01-05" }),
      role("facts/roles/acme-2024.md", { org: "Acme Robotics", title: "Intern", start: "2024-06-01" }),
    ),
    expect: flag("facts/roles/acme-2026.md", "spelling"),
  },
  {
    why: "institution cased differently",
    notes: add(
      note("facts/education/msc.md", {
        type: "Education",
        institution: "NorthVale University",
        degree: "MSc Data Science",
        sources: PROOF,
      }),
      role("facts/roles/ta.md", { org: "Northvale University", title: "TA", start: "2023-09-01" }),
    ),
    expect: flag("facts/education/msc.md", "spelling"),
  },
  {
    why: "issuer with a transposed letter",
    notes: add(
      note("documents/ielts-2.md", { type: "Document", kind: "test-report", issuer: "British Cuoncil" }),
      note("documents/ielts-3.md", { type: "Document", kind: "test-report", issuer: "British Council" }),
    ),
    expect: flag("documents/ielts-2.md", "spelling"),
  },
  {
    why: "the only IELTS expires before the deadline",
    notes: (base) => base.filter((n) => n.id !== IELTS.id && n.id !== TRF.id),
    expect: (n) => [...flag(OLD_IELTS.path, "expired")(n), `${OLD_IELTS.id}:proof`],
  },
  {
    why: "a newer score that also runs out",
    notes: (base) =>
      replace(
        replace(base, edited(TRF, { expires: "2027-04-01" })),
        edited(IELTS, { expires: "2027-04-01" }),
      ),
    expect: flag(IELTS.path, "expired"),
  },
  {
    why: "control: a second degree",
    notes: add(
      note("facts/education/msc-x.md", {
        type: "Education",
        institution: "Northvale University",
        degree: "MSc Computer Science",
        sources: PROOF,
      }),
    ),
    expect: none,
  },
  {
    why: "control: two employers a letter apart in a short name",
    notes: add(
      role("facts/roles/a.md", { org: "Acme Labs", title: "Intern", start: "2022-06-01" }),
      role("facts/roles/b.md", { org: "Acme Robotics", title: "Intern", start: "2022-07-01" }),
    ),
    expect: none,
  },
  {
    why: "control: a valid TOEFL",
    notes: add(
      score("facts/tests/toefl-ok.md", {
        test: "toefl-ibt",
        overall: 110,
        date: "2026-01-10",
        sections: { reading: 28, listening: 29, speaking: 26, writing: 27 },
      }),
    ),
    expect: none,
  },
  {
    why: "control: an ongoing role",
    notes: add(
      role("facts/roles/now.md", {
        org: "Northvale University",
        title: "Research Assistant",
        start: "2025-09-01",
      }),
    ),
    expect: none,
  },
  {
    why: "control: the same role twice, years apart",
    notes: add(
      role("facts/roles/acme-2023.md", {
        org: "Acme Robotics",
        title: "Software Engineering Intern",
        start: "2023-07-01",
        end: "2023-09-30",
      }),
    ),
    expect: none,
  },
  {
    why: "control: a retake that supersedes",
    notes: add(
      score("facts/tests/ielts-2026-retake.md", {
        test: "ielts-academic",
        overall: 8.5,
        date: "2026-11-14",
        sections: { listening: 9, reading: 8.5, writing: 8, speaking: 8 },
        supersedes: "ielts-2026-11.md",
      }),
    ),
    expect: none,
  },
];

const researchGate = (last?: string) =>
  note("profiles/researchgate.md", {
    type: "Profile",
    title: "ResearchGate",
    site: "other",
    url: "https://www.researchgate.net/profile/Nadia-Karim",
    ...(last && { verified: { by: "human", at: last, rev: 1, fields: ["url"] } }),
  });

const drift = (notes: ReadonlyArray<ReviewNote>) =>
  detect(notes, manifest, NOW)
    .filter((c) => c.detector === "drift" || c.detector === "unchecked")
    .map(({ noteId, detector, field, evidence, paste }) => ({ noteId, detector, field, evidence, paste }));

const compared = (ago: number) => new Date(NOW - ago * 24 * 60 * 60_000).toISOString().slice(0, 10);
const askedAgain = (last?: string) => drift([...fixture, researchGate(last)]).map((c) => c.evidence);

describe("drift", () => {
  const URL = must(str(LINKEDIN.data["url"]), "linkedin url");
  const CODE = ownershipCode(LINKEDIN.id);
  const read = (synced: Partial<Fields>) =>
    replace(
      fixture,
      edited(LINKEDIN, {
        synced: { url: URL, code: CODE, checked: "2026-11-15T00:00:00Z", ...fieldsOf(synced) },
      }),
    );

  it("names the exact field LinkedIn shows differently, what it says, and the record's text to paste", () => {
    const notes = read({
      owned: true,
      says: {
        name: "Nadia Karim",
        headline: `BSc student at Northvale   ${CODE}`,
        location: "Dhaka, Bangladesh",
      },
    });
    expect(drift(notes)).toEqual([
      {
        noteId: LINKEDIN.id,
        detector: "drift",
        field: "headline",
        evidence: 'LinkedIn says "BSc student at Northvale"',
        paste: "MSc Informatics applicant · NLP for low-resource languages",
      },
    ]);
    expect(overview(notes, manifest, NOW).items.find((i) => i.noteId === LINKEDIN.id)).toMatchObject({
      mark: "wrong",
      aside: 'LinkedIn says "BSc student at Northvale"',
    });
  });

  it("a field the profile leaves empty is drift; one the record leaves empty is never compared", () => {
    const notes = read({ owned: true, says: { name: "Nadia Karim", about: "Anything at all" } });
    expect(drift(notes).map((c) => [c.field, c.evidence, c.paste])).toEqual([
      [
        "headline",
        "LinkedIn shows no headline",
        "MSc Informatics applicant · NLP for low-resource languages",
      ],
      ["location", "LinkedIn shows no location", "Dhaka, Bangladesh"],
    ]);
  });

  it("X is compared only on what X shows: its name and bio, never a headline or location", () => {
    const x = note("profiles/x.md", {
      type: "Profile",
      site: "x",
      url: "https://x.com/fixture_nadia",
      name: "Nadia Karim",
      location: "Dhaka, Bangladesh",
      about: "NLP for Swahili.",
    });
    const xRead = edited(x, {
      synced: {
        url: must(x.data["url"], "the profile's url"),
        owned: true,
        says: { name: "Nadia Karim", about: "BSc student." },
        checked: "2026-11-15T00:00:00Z",
      },
    });
    expect(drift([...fixture, xRead]).map((c) => c.field)).toEqual(["about"]);
  });

  it("GitHub is compared on what its profile shows, and says how to connect it while nobody reads it", () => {
    const github = note("profiles/github.md", {
      type: "Profile",
      site: "github",
      url: "https://github.com/nadia-karim",
      name: "Nadia Karim",
      headline: "MSc applicant",
      about: "NLP for Swahili.",
    });
    expect(drift([...fixture, github]).map((c) => [c.detector, c.evidence])).toEqual([
      ["unchecked", "Not read yet: connect this GitHub account on your account page"],
    ]);
    const says = { name: "Nadia Karim", about: "BSc student." };
    const synced = { url: "https://github.com/nadia-karim", owned: true, followers: 39, says };
    expect(
      drift([...fixture, edited(github, { synced })]).map((c) => [c.field, c.evidence, c.paste]),
    ).toEqual([["about", 'GitHub says "BSc student."', "NLP for Swahili."]]);
  });

  it("a page is compared on whether it shows each value, and not on one changed since it was read", () => {
    const team = note("profiles/team-page.md", {
      type: "Profile",
      site: "page",
      url: "https://acme.example/team/nadia",
      name: "Nadia Karim",
      headline: "Robotics intern",
      about: "Changed since.",
    });
    const shows = {
      name: { for: titleHash("Nadia Karim"), there: true },
      headline: { for: titleHash("Robotics intern"), there: false },
      about: { for: titleHash("What it said before."), there: false },
    };
    const synced = { url: "https://acme.example/team/nadia", shows, checked: "2026-11-15T00:00:00Z" };
    expect(drift([...fixture, edited(team, { synced })]).map((c) => [c.field, c.evidence, c.paste])).toEqual([
      ["headline", "The page doesn't show this headline", "Robotics intern"],
    ]);
  });

  it("ORCID is compared once it is hers: her name, her biography, and the papers it leaves out by DOI", () => {
    const url = "https://orcid.org/0000-0002-1825-0097";
    const orcid = note("profiles/orcid.md", {
      type: "Profile",
      site: "orcid",
      url,
      about: "NLP for Swahili.",
    });
    const title = str(PAPER.data["title"]) ?? "";
    const papers = { [PAPER.id]: { for: titleHash(title), says: "missing" } };
    const seen = (owned: boolean) =>
      drift([
        ...replace(fixture, edited(PAPER, { doi: "10.5555/12345678" })),
        edited(orcid, { synced: { url, owned, says: {}, papers } }),
      ]).map((c) => [c.noteId, c.evidence, c.paste]);
    expect(new Set(seen(true))).toEqual(
      new Set([
        [orcid.id, "ORCID shows no about", "NLP for Swahili."],
        [PAPER.id, "ORCID has no paper with this title", "10.5555/12345678"],
      ]),
    );
    expect(seen(false)).toEqual([
      [
        orcid.id,
        `Not shown to be yours yet: link ORCID on your account page, or add ${ownershipCode(orcid.id)} to your ORCID biography, then check again`,
        ownershipCode(orcid.id),
      ],
    ]);
  });

  it("a site no program may read is hers to compare, and to compare again after 90 days", () => {
    expect(askedAgain()).toEqual([
      "ResearchGate can't be read by Kipi. Open it, compare it with this note, then mark this correct",
    ]);
    expect(askedAgain(compared(30))).toEqual([]);
    expect(askedAgain(compared(120))).toEqual([
      `ResearchGate can't be read by Kipi, and you last compared it on ${compared(120)}. Open it, compare it with this note, then mark this correct`,
    ]);
  });

  it.each([undefined, "", "  "])(
    "compares nothing until the profile shows its code, with unchecked=%j",
    (unchecked) => {
      const notes = read({ owned: false, unchecked });
      expect(drift(notes)).toEqual([
        {
          noteId: LINKEDIN.id,
          detector: "unchecked",
          field: undefined,
          evidence: `Not shown to be yours yet: add ${CODE} to your LinkedIn about, then check again`,
          paste: CODE,
        },
      ]);
      expect(overview(notes, manifest, NOW).items.find((i) => i.noteId === LINKEDIN.id)?.mark).toBe(
        "unproven",
      );
      const profile = notes.find((n) => n.id === LINKEDIN.id)!;
      const [op] = verifyOps(profile.data, manifest, 2, NOW);
      const checked = edited(profile, { verified: op?.op === "set" ? op.value : undefined });
      expect(
        overview(replace(notes, checked), manifest, NOW).items.find((i) => i.noteId === LINKEDIN.id)?.mark,
      ).toBe("unproven");
    },
  );

  it("Correct checks a profile that couldn't be read, without checking what the connector saw", () => {
    const notes = read({ owned: false, unchecked: "drift checks aren't set up here yet" });
    const profile = notes.find((n) => n.id === LINKEDIN.id);
    const [op] = profile ? verifyOps(profile.data, manifest, 2, NOW) : [];
    expect(op).toMatchObject({ value: { fields: ["site", "url", "name", "headline", "location"] } });
    const item = overview(
      replace(
        notes,
        edited(LINKEDIN, { ...profile?.data, verified: op?.op === "set" ? op.value : undefined }),
      ),
      manifest,
      NOW,
    ).items.find((i) => i.noteId === LINKEDIN.id);
    expect(item?.checks.map((c) => c.detector)).toEqual(["unchecked"]);
    expect(item?.mark).toBe("checked");
  });

  it("a blocked read is unchecked, never drift; a block read for another link says nothing", () => {
    expect(drift(read({ owned: true, unchecked: "the read was refused (403)" }))).toEqual([
      {
        noteId: LINKEDIN.id,
        detector: "unchecked",
        field: undefined,
        evidence: "LinkedIn couldn't be checked: the read was refused (403)",
        paste: undefined,
      },
    ]);
    const moved = read({
      url: "https://www.linkedin.com/in/someone-else",
      owned: true,
      says: { headline: "x" },
    });
    expect(drift(moved)).toEqual([]);
  });

  it("Google Scholar: a different year, a paper it doesn't list, and nothing for a paper retitled since", () => {
    const paper = edited(PAPER, {
      synced: {
        published: "2026-03-14",
        venue: "Journal of Fictional Linguistics",
        authors: ["Nadia Karim", "Amara Okafor"],
      },
    });
    const scholar = note("profiles/scholar.md", {
      type: "Profile",
      site: "scholar",
      url: "https://scholar.google.com/citations?user=fixture",
    });
    const title = must(str(PAPER.data["title"]), "paper title");
    const searched = (says: YamlValue, searchedFor = title) =>
      edited(scholar, {
        synced: {
          url: must(scholar.data["url"], "the profile's url"),
          papers: { [PAPER.id]: { for: titleHash(searchedFor), says } },
          checked: "2026-11-15T00:00:00Z",
        },
      });
    const notes = (says: YamlValue, searchedFor?: string) => [
      ...replace(fixture, paper),
      searched(says, searchedFor),
    ];

    expect(drift(notes(2025))).toEqual([
      {
        noteId: PAPER.id,
        detector: "drift",
        field: "synced.published",
        evidence: "Google Scholar says 2025; the record says 2026",
        paste: "2026",
      },
    ]);
    expect(drift(notes(2026))).toEqual([]);
    expect(drift(notes("listed"))).toEqual([]);
    expect(drift(notes("missing"))).toEqual([
      {
        noteId: PAPER.id,
        detector: "drift",
        field: undefined,
        evidence: "Google Scholar has no paper with this title",
        paste: `Nadia Karim, Amara Okafor. ${title}. Journal of Fictional Linguistics, 2026.`,
      },
    ]);
    expect(drift(notes("unchecked"))[0]).toMatchObject({ noteId: PAPER.id, detector: "unchecked" });
    expect(drift(notes(2025, "An older working title"))).toEqual([]);
  });
});

const linkChecks = (notes: ReadonlyArray<ReviewNote>) =>
  detect(notes, manifest, NOW)
    .filter((c) => c.detector === "dead" || (c.detector === "unchecked" && c.field === "url"))
    .map(({ noteId, detector, evidence, related }) => ({ noteId, detector, evidence, related }));

describe("links", () => {
  const URL = "https://example.org/scholarships/daad";
  const link = (data: Partial<Fields>) =>
    note("links/daad-scholarship-database.md", {
      type: "Link",
      url: URL,
      title: "DAAD scholarship database",
      ...data,
    });
  const dead = { url: URL, status: "dead", code: 404, checked: "2026-11-14T03:00:00Z" };

  it("a dead link an open application relies on is a flag naming the application, by its own `for` or a requirement", () => {
    const forTum = link({ for: "../applications/tum-msc-informatics-2027/application.md", synced: dead });
    expect(linkChecks([...fixture, forTum])).toEqual([
      {
        noteId: forTum.id,
        detector: "dead",
        evidence: "Gone (404) when checked 2026-11-14, and TUM MSc Informatics, Winter 2027 relies on it",
        related: [TUM.id],
      },
    ]);
    expect(
      overview([...fixture, forTum], manifest, NOW).items.find((i) => i.noteId === forTum.id)?.mark,
    ).toBe("wrong");
    const existingRequirements: ReadonlyArray<YamlValue> = Array.isArray(TUM.data["requirements"])
      ? TUM.data["requirements"]
      : [];
    const needs = edited(TUM, {
      requirements: [...existingRequirements, { need: "Funding page", check: { type: "Link" } }],
    });
    const required = link({ synced: dead });
    expect(
      linkChecks([...replace(fixture, needs), forTum, required]).map((c) => [c.noteId, c.related]),
    ).toEqual([
      [forTum.id, [TUM.id]],
      [required.id, [TUM.id]],
    ]);
  });

  it("a dead link nothing open relies on, a live one, and a block for another address raise nothing", () => {
    const decided = replace(fixture, edited(TUM, { status: "decision" }));
    const forTum = { for: "../applications/tum-msc-informatics-2027/application.md" };
    expect(linkChecks([...fixture, link({ synced: dead })])).toEqual([]);
    expect(linkChecks([...decided, link({ ...forTum, synced: dead })])).toEqual([]);
    expect(
      linkChecks([
        ...fixture,
        link({ ...forTum, synced: { url: URL, status: "live", checked: dead.checked } }),
      ]),
    ).toEqual([]);
    expect(
      linkChecks([...fixture, link({ ...forTum, synced: { ...dead, url: "https://example.org/old" } })]),
    ).toEqual([]);
  });

  it("a link that couldn't be checked says why, and is never called dead", () => {
    const blocked = link({
      for: "../applications/tum-msc-informatics-2027/application.md",
      synced: { url: URL, status: "unchecked", why: "it answered 403", checked: "2026-11-14T03:00:00Z" },
    });
    expect(linkChecks([...fixture, blocked])).toEqual([
      {
        noteId: blocked.id,
        detector: "unchecked",
        evidence: "Couldn't be checked: it answered 403, and TUM MSc Informatics, Winter 2027 relies on it",
        related: [TUM.id],
      },
    ]);
  });
});

const TRANSCRIPT = at("documents/transcript-bsc.md");
const judged = (notes: ReadonlyArray<ReviewNote>, application = TUM) =>
  requirementsOf(application, notes, NOW).map(({ need, status, why }) => ({ need, status, why }));
const withRequirements = (requirements: ReadonlyArray<YamlValue>) => edited(TUM, { requirements });
const letter = (path: string, data: Partial<Fields>) =>
  note(path, {
    type: "Letter",
    status: "received",
    for: "../applications/tum-msc-informatics-2027/application.md",
    ...data,
  });

describe("requirements", () => {
  const IELTS_CHECK = {
    type: "TestScore",
    test: "ielts-academic",
    field: "overall",
    gte: 6.5,
    valid_on: "deadline",
  };

  it("the fixture TUM application lacks exactly the letters and the manual motivation", () => {
    expect(requirementsOf(TUM, fixture, NOW)).toEqual([
      { need: "Bachelor transcript", status: "met", by: [TRANSCRIPT.id] },
      { need: "IELTS 6.5 or higher, valid on the deadline", status: "met", by: [IELTS.id] },
      {
        need: "Two recommendation letters",
        status: "missing",
        by: [],
        why: "No Letter with status received for this application, 2 needed",
      },
      {
        need: "Motivation for the specialization (portal question 4)",
        status: "missing",
        by: [],
        why: "Not ticked yet: the person marks it done (done: true)",
      },
    ]);
    expect(meetsEdges(fixture, NOW)).toEqual([
      { from: TRANSCRIPT.id, to: TUM.id },
      { from: IELTS.id, to: TUM.id },
    ]);
  });

  it("thresholds, counts and validity come from the check, never from the words of its need", () => {
    const words = withRequirements([{ need: "IELTS 9.0 overall", check: IELTS_CHECK }]);
    expect(judged(fixture, words)).toEqual([{ need: "IELTS 9.0 overall", status: "met", why: undefined }]);
    const untyped = withRequirements([{ need: "IELTS 6.5 or higher", check: "IELTS 6.5 or higher" }]);
    const [only] = judged(fixture, untyped);
    expect(only?.status).toBe("missing");
    expect(only?.why).toMatch(/^Its check can't run: check must be/);
  });

  it("a failing check names the stored values that fail it", () => {
    const strict = withRequirements([{ need: "IELTS 8.5", check: { ...IELTS_CHECK, gte: 8.5 } }]);
    expect(judged(fixture, strict)[0]?.why).toBe(
      "IELTS Academic, November 2026: overall 8, needs at least 8.5",
    );
    const writing = { ...IELTS_CHECK, field: "sections.writing" };
    expect(
      judged(fixture, withRequirements([{ need: "Writing 7", check: { ...writing, gte: 7 } }]))[0]?.status,
    ).toBe("met");
    expect(
      judged(fixture, withRequirements([{ need: "Writing 7.5", check: { ...writing, gte: 7.5 } }]))[0]?.why,
    ).toBe("IELTS Academic, November 2026: sections.writing 7, needs at least 7.5");
    const march = fixture.filter((n) => n.id !== IELTS.id);
    expect(judged(march)[1]).toEqual({
      need: "IELTS 6.5 or higher, valid on the deadline",
      status: "missing",
      why: "IELTS Academic, March 2025: expires 2027-03-15, before deadline 2027-05-31",
    });
    expect(judged(fixture, edited(TUM, { deadline: undefined }))[1]?.why).toBe(
      "TUM MSc Informatics, Winter 2027 has no deadline to check it on",
    );
  });

  it("counts take that many matching notes, and `for: this` only notes for this application", () => {
    const one = letter("letters/okafor-tum.md", {});
    const elsewhere = letter("letters/okafor-kth.md", { for: "../applications/kth/application.md" });
    const asked = letter("letters/lee-tum.md", { status: "requested" });
    expect(judged([...fixture, one, elsewhere, asked])[2]?.why).toBe("1 of 2 needed");
    const two = letter("letters/lee-tum.md", {});
    expect(requirementsOf(TUM, [...fixture, one, two], NOW)[2]).toEqual({
      need: "Two recommendation letters",
      status: "met",
      by: [one.id, two.id],
    });
  });

  it("a manual check is met only once the person ticks it", () => {
    const ticked = withRequirements([{ need: "Motivation", check: "manual", done: true }]);
    expect(judged(fixture, ticked)).toEqual([{ need: "Motivation", status: "met", why: undefined }]);
  });

  it("the manifest refuses a check that isn't typed", () => {
    const issues = (requirements: YamlValue | undefined) =>
      validate(manifest, { ...TUM.data, requirements }).map((issue) => issue.message);
    expect(issues(TUM.data["requirements"])).toEqual([]);
    expect(issues([{ need: "IELTS 6.5", check: "IELTS 6.5" }])).toEqual([
      expect.stringMatching(/^requirements value at \[0\]\.check must be a typed check like/),
    ]);
    expect(issues([{ need: "IELTS 6.5", check: { type: "TestScore", gte: 6.5 } }])).toEqual([
      expect.stringMatching(/\[0\]\.check must be a check naming the field its bound compares/),
    ]);
    expect(issues([{ need: "Transcript", check: { type: "Document" }, done: true }])).toEqual([
      expect.stringMatching(/\[0\] must be done only with check: manual/),
    ]);
    expect(issues([{ need: "Letters", check: { type: "Letter", count_gte: 0 } }])[0]).toMatch(/count_gte/);
  });
});

describe("seeded errors", () => {
  it("are found with precision and recall of at least 0.90", () => {
    const baseline = new Set(found(fixture).map((f) => f.split(":").slice(0, 2).join(":")));
    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    const misses: Array<string> = [];
    for (const seed of SEEDS) {
      const notes = seed.notes(fixture);
      const raised = new Set(
        found(notes)
          .map((f) => f.split(":").slice(0, 2).join(":"))
          .filter((f) => !baseline.has(f)),
      );
      const wanted = new Set(seed.expect(notes));
      for (const want of wanted)
        if (raised.has(want)) truePositives++;
        else {
          falseNegatives++;
          misses.push(`missed ${seed.why}`);
        }
      for (const got of raised)
        if (!wanted.has(got)) {
          falsePositives++;
          misses.push(`extra on ${seed.why}: ${got}`);
        }
    }
    const precision = truePositives / (truePositives + falsePositives);
    const recall = truePositives / (truePositives + falseNegatives);
    // oxlint-disable-next-line no-console -- prints the detectors' precision and recall with the misses.
    console.info(
      `detectors on ${SEEDS.length} seeds: precision ${precision.toFixed(2)}, recall ${recall.toFixed(2)}`,
      misses,
    );
    expect(precision).toBeGreaterThanOrEqual(0.9);
    expect(recall).toBeGreaterThanOrEqual(0.9);
  });
});

describe("review", () => {
  it("walks flags first, then what an open application uses, then the rest, and skips history", () => {
    const notes = replace(
      replace(fixture, edited(BSC, { cgpa: 3.71 })),
      edited(IELTS, { verified: undefined }),
    );
    const queue = reviewQueue(overview(notes, manifest, NOW).items);
    expect(queue[0]?.noteId).toBe(BSC.id);
    const ielts = queue.findIndex((i) => i.noteId === IELTS.id);
    expect(ielts).toBeGreaterThan(0);
    expect(ielts).toBeLessThan(queue.findIndex((i) => i.noteId === ROLE.id));
    expect(queue.some((i) => i.noteId === OLD_IELTS.id)).toBe(false);
  });

  it("leaves out already-checked items, empties when all are checked, and keeps partially verified notes with checks", () => {
    const { items } = overview(fixture, manifest, NOW);
    expect(items.find((i) => i.noteId === IELTS.id)?.mark).toBe("checked");
    expect(reviewQueue(items).some((i) => i.noteId === IELTS.id)).toBe(false);

    const allChecked = [
      IELTS,
      OLD_IELTS,
      edited(TRF, { verified: { by: "human", at: "2026-11-15", rev: 1, fields: ["kind"] } }),
    ];
    const checkedOverview = overview(allChecked, manifest, NOW);
    expect(checkedOverview.counts).toMatchObject({ items: 2, checked: 2 });
    expect(reviewQueue(checkedOverview.items)).toEqual([]);

    const wrong = edited(BSC, {
      cgpa: 3.71,
      verified: { by: "human", at: "2026-11-15", rev: 2, fields: ["degree"] },
    });
    const otherRole = note("facts/roles/acme-dup.md", { ...ROLE.data, end: "2025-09-01" });
    const conflict = edited(ROLE, {
      verified: { by: "human", at: "2026-11-15", rev: 2, fields: ["org"] },
    });
    const staleIelts = edited(IELTS, {
      verified: { by: "human", at: "2025-10-01", rev: 2, fields: ["overall"] },
    });
    const unproven = edited(PAPER, {
      verified: { by: "human", at: "2026-11-15", rev: 2, fields: ["doi"] },
    });
    const mixed = [
      ...replace(replace(replace(replace(fixture, wrong), conflict), staleIelts), unproven),
      otherRole,
    ];
    const mixedItems = overview(mixed, manifest, NOW).items;
    const mixedQueue = reviewQueue(mixedItems);
    const markOfId = (id: string) => mixedItems.find((i) => i.noteId === id)?.mark;
    expect(markOfId(conflict.id)).toBe("conflict");
    expect(markOfId(wrong.id)).toBe("wrong");
    expect(markOfId(staleIelts.id)).toBe("stale");
    expect(markOfId(unproven.id)).toBe("unproven");
    const pos = (id: string) => mixedQueue.findIndex((i) => i.noteId === id);
    expect(pos(conflict.id)).toBeGreaterThanOrEqual(0);
    expect(pos(conflict.id)).toBeLessThan(pos(wrong.id));
    expect(pos(wrong.id)).toBeLessThan(pos(staleIelts.id));
    expect(pos(staleIelts.id)).toBeLessThan(pos(unproven.id));
  });

  it("Correct verifies the type's own values at the revision shown, and nothing structural", () => {
    const raw = readFileSync(join(ROOT, ROLE.path), "utf8");
    const next = patch(raw, verifyOps(ROLE.data, manifest, 3, NOW));
    expect(parseNote(next).data["verified"]).toEqual({
      by: "human",
      at: "2026-11-15",
      rev: 3,
      fields: ["org", "kind", "start", "end"],
    });
    expect(next.replace(/\nverified: .*/, "")).toBe(raw);
  });

  it("Correct on a note with no value fields checks its body; an empty list written before stays unchecked", () => {
    const fact = note("facts/piano.md", { type: "Fact", title: "Grade 8 piano", tags: ["music"] });
    const cert = note("documents/piano-cert.md", { type: "Document", proves: "../facts/piano.md" });
    const [op] = verifyOps(fact.data, manifest, 2, NOW);
    expect(op).toEqual({
      op: "set",
      path: ["verified"],
      value: { by: "human", at: "2026-11-15", rev: 2, fields: [], body: true },
    });
    const markWith = (verified: YamlValue | undefined) =>
      overview([...fixture, edited(fact, { verified }), cert], manifest, NOW).items.find(
        (i) => i.noteId === fact.id,
      )?.mark;
    expect(markWith(op?.op === "set" ? op.value : undefined)).toBe("checked");
    expect(markWith({ by: "human", at: "2026-11-15", rev: 2, fields: [] })).toBe("unproven");
    const dated = { ...fact.data, date: "2024-06-20", verified: op?.op === "set" ? op.value : undefined };
    expect(verifyOps(dated, manifest, 3, NOW)[0]).toMatchObject({ value: { fields: ["date"], body: true } });
  });

  it("falls back to built-in/starter types when manifest is null, avoids falsy-zero coercion, and uses Link synced.title", () => {
    const a = note("facts/roles/a.md", { type: "Role", title: "Intern", org: "Acme", start: "2025-01-01" });
    const b = note("facts/roles/b.md", { type: "Role", title: "Intern", org: "Acme", start: "2025-01-01" });
    expect(detect([a, b], null, NOW).some((c) => c.detector === "duplicate")).toBe(true);

    const doc = note("documents/doc.md", { type: "Document", extracted: { overall: 0 } });
    const zeroScore = note("facts/tests/s.md", {
      type: "TestScore",
      test: "ielts-academic",
      overall: "",
      date: "2026-11-02",
      sources: [{ resource: "../../documents/doc.md", fields: ["overall"] }],
    });
    expect(
      detect([doc, zeroScore], null, NOW).some((c) => c.detector === "document" && c.field === "overall"),
    ).toBe(true);

    const link = note("links/daad.md", {
      type: "Link",
      url: "https://example.org",
      synced: { title: "DAAD Scholarships" },
    });
    expect(headline(link, null)).toBe("DAAD Scholarships");

    const checkedFact = note("facts/piano.md", {
      type: "Fact",
      title: "Grade 8 piano",
      tags: ["music"],
      verified: { by: "human", at: "2026-11-15", rev: 1, fields: [], body: true },
    });
    expect(overview([checkedFact], null, NOW).items[0]?.mark).toBe("checked");
    const brokenFact = note("facts/broken.md", {
      type: "Fact",
      title: "Claimed award",
      sources: [{ resource: "../documents/missing.md" }],
    });
    expect(detect([brokenFact], null, NOW).some((c) => c.detector === "proof" && c.field === "sources")).toBe(
      true,
    );
  });
});

it("checks a project result independently and flags missing evidence without naming a hidden source", () => {
  const project = note("facts/projects/buskoi.md", { type: "Project", summary: "The team shipped BusKoi" });
  const source = note("documents/log.md", { type: "Document", issued: "2026-03-31" });
  const result = note("facts/projects/reports.md", {
    type: "ProjectClaim",
    project: project.id,
    attribution: "team",
    claim: "Stale markers",
    value: 12,
    unit: "reports per week",
    period: "March 2026",
    source: source.id,
  });
  expect(validate(manifest, result.data)).toEqual([]);
  const raw =
    "---\nid: " +
    project.id +
    "\ntype: Project\nsummary: 'The team shipped BusKoi' # team\n---\n## Progress\nHide stale markers.\n";
  expect(validate(manifest, parseNote(raw).data)).toEqual([]);
  expect(patch(raw, [{ op: "set", path: ["summary"], value: "The team shipped BusKoi" }])).toBe(raw);
  expect(verifyOps(result.data, manifest, 1, NOW)[0]).toEqual({
    op: "set",
    path: ["verified"],
    value: {
      by: "human",
      at: "2026-11-15",
      rev: 1,
      fields: ["project", "attribution", "claim", "value", "unit", "period", "source"],
    },
  });
  expect(found([project, result, source])).not.toContain(result.id + ":proof:source");
  expect(found([project, result])).toContain(result.id + ":proof:source");
  expect(validate(manifest, { ...result.data, unit: "%" })).toMatchObject([{ field: "denominator" }]);
});
