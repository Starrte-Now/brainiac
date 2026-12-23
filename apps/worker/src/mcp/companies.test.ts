import type { Agent, Answer } from "@kipi/base";
import { expect, it } from "vite-plus/test";

import type { Via } from "../base.ts";
import { callCompany } from "./companies.ts";
import type { CompanyCaller, TheirCompany } from "./companies.ts";

const ORIGIN = "https://kipi.test";
const AGENT: Agent = { level: "write", sensitive: false, holdDays: 3 };

interface Ran {
  readonly in: string;
  readonly via: Via;
  readonly name: string;
  readonly args: unknown;
}

function world(answer: Answer = { ok: true, value: { hits: 1 } }) {
  const ran: Array<Ran> = [];
  const company = (id: string, name: string, role: TheirCompany["role"]): TheirCompany => ({
    id,
    name,
    role,
    rev: 4,
    record: { tool: async (via, tool, args) => (ran.push({ in: id, via, name: tool, args }), answer) },
  });
  const companies = [
    company("c1", "Acme Robotics", "editor"),
    company("c2", "Twin", "owner"),
    company("c3", "twin", "viewer"),
  ];
  const call = (args: unknown, over: Partial<CompanyCaller> = {}) =>
    callCompany(args, { userId: "nadia", agent: AGENT, companies, origin: ORIGIN, ...over });
  return { ran, call };
}

it("lists the person's companies and roles when asked nothing else", async () => {
  const { ran, call } = world();
  expect(await call({})).toMatchObject({
    ok: true,
    value: { companies: [{ id: "c1", name: "Acme Robotics", role: "editor" }, { id: "c2" }, { id: "c3" }] },
  });
  expect(ran).toEqual([]);
});

it("runs the tool in the named company as the person, in their role, and says which record answered", async () => {
  const { ran, call } = world();
  const args = { kind: "form", page: "Company name" };
  expect(await call({ company: " acme robotics", tool: "draft", args })).toEqual({
    ok: true,
    value: { company: "Acme Robotics", role: "editor", answer: { hits: 1 } },
  });
  expect(ran).toEqual([
    {
      in: "c1",
      via: { member: { userId: "nadia", role: "editor", rev: 4 }, agent: AGENT, origin: `${ORIGIN}/c/c1` },
      name: "draft",
      args,
    },
  ]);
});

it("asks which, rather than guess between two of one name, and never reaches one they aren't in", async () => {
  const { ran, call } = world();
  expect(await call({ company: "Twin", tool: "describe" })).toMatchObject({ ok: false });
  expect(await call({ company: "Globex", tool: "describe" })).toMatchObject({ ok: false });
  expect(await call({ tool: "describe" })).toMatchObject({ ok: false });
  expect(ran).toEqual([]);
  await call({ company: "c2", tool: "describe" });
  expect(ran.map((each) => each.in)).toEqual(["c2"]);
});

it("runs nothing for an agent the person didn't let in, and doesn't say what companies there are", async () => {
  const { ran, call } = world();
  const refused = await call({}, { agent: { error: "Not let in." } });
  expect(refused).toEqual({ ok: false, error: "Not let in." });
  expect(await call({ company: "c1", tool: "describe" }, { agent: { error: "Not let in." } })).toEqual(
    refused,
  );
  expect(ran).toEqual([]);
});

it.each(["company", "fill_form", "log", "report", "toString", "nope"])(
  "doesn't run %s in a company",
  async (tool) => {
    const { ran, call } = world();
    expect(await call({ company: "c1", tool })).toMatchObject({ ok: false });
    expect(ran).toEqual([]);
  },
);

it("names the company when a tool there fails", async () => {
  const { call } = world({ ok: false, error: "No note." });
  expect(await call({ company: "c1", tool: "get", args: { ids: ["x"] } })).toEqual({
    ok: false,
    error: "In Acme Robotics: No note.",
  });
});
