// Repro for #292: a Project can't hold a personal contribution or a result apart from its prose, and a check covers
// the body only as a whole. The first test asserts the wanted behaviour, so it fails on main. The rest pass and
// record today's behaviour.
import { describe, expect, it } from "vite-plus/test";

import { parseNote } from "./note.ts";
import { bodyVerified, reviewFields, reviewsBody, verifyOps } from "./review.ts";
import { BUILT_IN_TYPES, validate } from "./schema.ts";
import type { Manifest } from "./schema.ts";

const manifest: Manifest = { schema_version: 1, types: BUILT_IN_TYPES };
const project = BUILT_IN_TYPES["Project"];

// A fictional project: one team result and one personal contribution with a dated, measurable outcome.
const raw = `---
id: 01M8RETR1EVA00000000000013
type: Project
title: BusKoi
role: Android developer (team of 3)
summary: Arrival times come from the operator's GPS feed.
---

## Progress

- The team shipped BusKoi to the Play Store.
- I built its map view; it cut stale-marker reports from 40 to 12 a week (Mar 2026, support log).
`;

describe("#292 project contributions", () => {
  it("Project has a field for a personal contribution or a result", () => {
    expect(Object.keys(project?.fields ?? {})).toEqual(
      expect.arrayContaining([expect.stringMatching(/contribut|outcome|result/i)]),
    );
  });

  it("Project holds only role, summary, sources and synced", () => {
    expect(Object.keys(project?.fields ?? {})).toEqual(["role", "summary", "sources", "synced"]);
  });

  it("the person's contribution and the team result share the one body, which Correct leaves off the card", () => {
    const { data, body } = parseNote(raw);
    expect(validate(manifest, data)).toEqual([]);
    // Both claims are prose in the same body: no field tells them apart.
    expect(body).toContain("The team shipped BusKoi");
    expect(body).toContain("I built its map view");
    // Correct checks role and summary; the body isn't on the card at all while the Project has value fields.
    expect(reviewFields(data, manifest)).toEqual(["role", "summary"]);
    expect(reviewsBody(data, manifest)).toBe(false);
    expect(verifyOps(data, manifest, 1, Date.UTC(2026, 11, 19))[0]).toMatchObject({
      value: { by: "human", at: "2026-12-19", rev: 1, fields: ["role", "summary"] },
    });
  });

  it("a body check is one flag: it can't name one result", () => {
    // Naming just the map-view result doesn't count; only `body: true`, which covers the whole body, does.
    const one = { verified: { by: "human", at: "2026-12-19", rev: 1, fields: [], body: ["map view"] } };
    const whole = { verified: { by: "human", at: "2026-12-19", rev: 1, fields: [], body: true } };
    expect(bodyVerified(one)).toBe(false);
    expect(bodyVerified(whole)).toBe(true);
  });
});
