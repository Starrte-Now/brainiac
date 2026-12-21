import { deepStrictEqual as same, equal, ok } from "node:assert/strict";

import { parseNote } from "@kipi/core";
import type { PlanItem } from "@kipi/core";

import {
  decide,
  getNote,
  linkedOrcid,
  linkOrcid,
  listNotes,
  migrate,
  mutate,
  ORCID_ACTOR,
  unlinkOrcid,
} from "../src/index.ts";
import type { Sql, Work } from "../src/index.ts";
import { fromJson } from "../src/sql.ts";
import type { Json } from "../src/sql.ts";
import type { Case, Fixture } from "./cases.ts";

const T0 = Date.UTC(2026, 10, 15);
const human = (now = T0) => ({ actor: "human", now });
const NADIA = "0000-0000-0000-0001";

const NER: Work = {
  putCode: "101",
  title: "Named Entity Recognition for Low-Resource Swahili News",
  doi: "10.5555/KIPI.SWAHILI-NER.2026",
};
const SEATS: Work = {
  putCode: "102",
  title: "Finding Library Seats with Occupancy Sensors",
  doi: "https://doi.org/10.5555/kipi.seats.2025",
};
const POSTER: Work = { putCode: "103", title: "Tokenizing Swahili Morphology" };

function withPaper(sql: Sql, fixtures: ReadonlyArray<Fixture>) {
  migrate(sql);
  const paper = fixtures.find((f) => f.path === "facts/papers/swahili-ner-2026.md");
  ok(paper);
  equal(
    mutate(sql, { op: "create", path: paper.path, raw: paper.raw, class: "normal" }, human()).status,
    "applied",
  );
}

const openProposals = (sql: Sql) =>
  sql.all<{ id: string; actor: string; patch: Json<Array<PlanItem>> }>(
    "SELECT id, actor, patch FROM proposals WHERE status = 'open' ORDER BY json_extract(patch, '$[0].path')",
  );

export const orcidCases: Record<string, Case> = {
  "each ORCID work the record doesn't have is proposed as a paper once, and one turned down never comes back":
    (sql, fixtures) => {
      withPaper(sql, fixtures);
      same(linkOrcid(sql, NADIA, [NER, SEATS, POSTER], T0), { proposed: 2 });
      equal(linkedOrcid(sql), NADIA);
      const proposals = openProposals(sql);
      same(
        proposals.map((p) => [p.actor, fromJson(p.patch)[0]?.path]),
        [
          [ORCID_ACTOR, "facts/papers/finding-library-seats-with-occupancy-sensors.md"],
          [ORCID_ACTOR, "facts/papers/tokenizing-swahili-morphology.md"],
        ],
      );
      equal(listNotes(sql, { type: "Paper" }).length, 1);

      const [seats, poster] = proposals;
      ok(seats && poster);
      const accepted = decide(sql, seats.id, "accept", human(T0 + 1));
      ok(accepted.status === "applied", JSON.stringify(accepted));
      const note = listNotes(sql, { type: "Paper" }).find((n) => n.title?.startsWith("Finding"));
      ok(note);
      const data = parseNote(getNote(sql, note.id)?.raw ?? "").data;
      same([data["type"], data["doi"], data["position"]], ["Paper", "10.5555/kipi.seats.2025", undefined]);
      equal(decide(sql, poster.id, "reject", human(T0 + 1)).status, "rejected");

      equal(
        mutate(sql, { op: "delete", noteId: note.id, baseRev: note.rev }, human(T0 + 2)).status,
        "applied",
      );
      same(linkOrcid(sql, NADIA, [NER, SEATS, POSTER], T0 + 3), { proposed: 0 });
      const posterWithDoi = { ...POSTER, doi: "10.5555/kipi.poster.2026" };
      same(linkOrcid(sql, NADIA, [posterWithDoi], T0 + 3), { proposed: 0 });
      same(linkOrcid(sql, NADIA, [{ ...posterWithDoi, putCode: "203" }], T0 + 3), { proposed: 0 });
      same(openProposals(sql), []);

      unlinkOrcid(sql, T0 + 4);
      equal(linkedOrcid(sql), undefined);
      equal(listNotes(sql, { type: "Paper" }).length, 1);
    },
};
