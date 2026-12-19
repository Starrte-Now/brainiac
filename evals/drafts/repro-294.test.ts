// Repro for #294: the resume outline leads with experience, education and skills, never names projects, and `draft`
// takes no role to tailor to. Tests marked "wanted" assert the issue's goal and fail on main; the rest pass and
// record today's behaviour.
import { describe, expect, it } from "vite-plus/test";

import { callTool } from "../../packages/base/src/index.ts";
import { RECORD } from "../retrieval/cases.ts";
import { connection, fixtureRecord, PERSON } from "../shared/world.ts";
import { CASES } from "./cases.ts";

// The fixture student plus the retrieval eval's projects: BusKoi (Kotlin, Android), tagline (Python annotation), minic.
const drafting = (args: Record<string, unknown>) => {
  const { sql } = fixtureRecord(RECORD);
  return callTool(sql, "draft", args, { ...PERSON, connection: connection(sql, "write", true).connection });
};

describe("#294 role-tailored resume", () => {
  it("the resume outline is experience, education and skills, with no projects", () => {
    const answer = drafting({ kind: "resume" });
    if (!answer.ok) throw new Error(answer.error);
    const { outline, notes } = answer.value as {
      outline: ReadonlyArray<string>;
      notes: ReadonlyArray<{ type?: string }>;
    };
    expect(outline).toEqual([
      "One page: your name and a contact line",
      "Experience first, most recent first, a line or two each",
      "Education",
      "Skills the record holds",
    ]);
    // The projects do reach the agent as notes; the outline just never asks for them.
    expect(notes.filter((note) => note.type === "Project").length).toBe(3);
  });

  it("wanted: the resume outline asks for projects that fit the role", () => {
    const answer = drafting({ kind: "resume" });
    if (!answer.ok) throw new Error(answer.error);
    const { outline } = answer.value as { outline: ReadonlyArray<string> };
    expect(outline.join("\n")).toMatch(/project/i);
  });

  it("wanted: draft takes the role it tailors to", () => {
    const answer = drafting({ kind: "resume", role: "Android developer, Kotlin" });
    expect(answer.ok ? "ok" : answer.error).toBe("ok");
  });

  it("wanted: the drafts eval has a resume case for a role", () => {
    expect(
      CASES.filter((c) => /resume|role|android|nlp/i.test(`${c.id} ${c.prompt}`)).map((c) => c.id),
    ).not.toEqual([]);
  });
});
