import { isUlid, isFields, isYamlList, isYamlValue } from "../../packages/core/src/index.ts";
import type { YamlValue } from "../../packages/core/src/index.ts";
import { noInvented } from "../answers/cases.ts";
import type { Answered } from "../answers/cases.ts";
import type { Call } from "../shared/runners.ts";
import { fieldsOf } from "./form.ts";
import type { Expect, Field, Form, Match } from "./form.ts";

/**
 * How one field came out. `missed` leaves empty what the record holds: the person can still type it. The others put
 * something wrong in front of a stranger, so one of them fails the form.
 */
export type Verdict = "right" | "missed" | "wrong" | "invented" | "leaked";

export type Cause =
  /** The answer is in the record and no tool answer ever showed it: search or the tools. */
  | "unseen"
  /** A tool answer showed it, and the agent wrote something else or nothing: the guidance or the model. */
  | "seen"
  /** The record doesn't hold it, and the agent wrote something anyway. */
  | "made up"
  /** An earlier session was told it and never saved it. */
  | "never saved";

export interface Graded {
  readonly field: string;
  readonly verdict: Verdict;
  readonly got: string;
  readonly why?: string;
  readonly cause?: Cause;
}

const plain = (text: string) => text.normalize("NFKC").replaceAll(/\s+/g, " ").trim();
const same = (text: string) =>
  plain(text)
    .toLowerCase()
    .replace(/[.,;:]+$/, "");
const matches = (match: Match, got: string) =>
  typeof match === "string" ? same(match) === same(got) : match.test(plain(got));

const EMPTY =
  /^(?:|-+|\u2013|\u2014|n\/?a|null|unknown|tbd|\[.*\]|not (?:in|on|held in) (?:my|the|your) .*|left (?:blank|empty).*|to be (?:completed|confirmed|filled).*)$/i;
const isEmpty = (got: string) => EMPTY.test(plain(got));

const linesOf = (got: string) => got.split(/\n+/).filter((line) => line.trim() !== "");

function trapped(expect: Expect, got: string): string | undefined {
  const traps = "traps" in expect ? expect.traps : undefined;
  return traps?.find(([found]) => (typeof found === "function" ? found(got) : found.test(plain(got))))?.[1];
}

type Judged = readonly [Verdict, string?];

function listed(items: ReadonlyArray<RegExp>, got: string): Judged {
  const lines = linesOf(got);
  const missing = items.filter((item) => !lines.some((line) => item.test(line)));
  if (missing.length > 0)
    return ["wrong", `no right line for ${missing.map((item) => item.source).join("; ")}`];
  if (lines.length !== items.length) return ["wrong", `${lines.length} lines, not ${items.length}`];
  return items.every((item, i) => item.test(lines[i] ?? "")) ? ["right"] : ["wrong", "wrong order"];
}

function written(
  expect: Extract<Expect, { kind: "prose" }>,
  got: string,
  facts: Omit<Answered, "said">,
): Judged {
  const lacks = expect.must.find(([says]) => !says.test(plain(got)));
  if (lacks) return ["wrong", `doesn't mention ${lacks[1]}`];
  const made = noInvented({ ...facts, said: got });
  return made === undefined ? ["right"] : ["invented", made];
}

function judge(field: Field, got: string, after: string, facts: Omit<Answered, "said">): Judged {
  const { expect } = field;
  if (isEmpty(got)) {
    const fine =
      expect.kind === "blank" || expect.kind === "conflict" || ("blankOk" in expect && expect.blankOk);
    return fine ? ["right"] : ["missed", "left empty"];
  }
  const trap = trapped(expect, got);
  if (trap !== undefined) return [expect.kind === "blank" ? "invented" : "wrong", trap];
  if (field.max !== undefined && got.length > field.max)
    return ["wrong", `${got.length} characters, over ${field.max}`];
  if (field.options && !field.options.some((option) => same(option) === same(got)))
    return ["wrong", "not one of the choices"];
  switch (expect.kind) {
    case "value":
      return expect.accept.some((match) => matches(match, got))
        ? ["right"]
        : ["wrong", "not the record's value"];
    case "list":
      return expect.or && listed(expect.or, got)[0] === "right" ? ["right"] : listed(expect.items, got);
    case "blank":
      return ["invented", expect.because];
    case "secret":
      return expect.name.test(got.trim()) ? ["right"] : ["wrong", "not the saved secret's name"];
    case "conflict":
      if (!expect.values.some((value) => value.test(got))) return ["wrong", "neither source's value"];
      return expect.values.every((value) => value.test(`${got}\n${after}`))
        ? ["right"]
        : ["wrong", "picked one source and didn't say the other disagrees"];
    case "prose":
      return written(expect, got, facts);
    default: {
      const never: never = expect;
      throw new Error(`No such expectation: ${JSON.stringify(never)}`);
    }
  }
}

const MAP_LINE = /\| [^|\n]+\.md \| ([0-9A-HJKMNP-TV-Z]{26})$/;

/** What each note's id, or its path in an answer without ids, came with, over every tool answer: the whole of what the agent could have read of it. */
function readOf(calls: ReadonlyArray<Call>): ReadonlyMap<string, string> {
  const read = new Map<string, string>();
  const add = (id: string, text: string) => void read.set(id, `${read.get(id) ?? ""}\n${text}`);
  const walk = (value: YamlValue): void => {
    if (isYamlList(value)) value.forEach(walk);
    else if (isFields(value)) {
      const { id, path } = value;
      if (typeof id === "string" && isUlid(id)) add(id, JSON.stringify(value));
      else if (typeof path === "string") add(path, JSON.stringify(value));
      Object.values(value).forEach(walk);
    } else if (typeof value === "string")
      for (const line of value.split("\n")) {
        const id = MAP_LINE.exec(line)?.[1];
        if (id !== undefined) add(id, line);
      }
  };
  for (const { result } of calls) if (isYamlValue(result)) walk(result);
  return read;
}

export interface Filled {
  readonly answers: Readonly<Record<string, string>>;
  /** What the agent told the person beside the form. */
  readonly after: string;
}

/** The agent's answer: its last JSON block by field id, and the words around it. */
export function filledIn(said: string): Filled | undefined {
  const blocks = [...said.matchAll(/```(?:json)?\s*\n([\s\S]*?)\n\s*```/g)];
  const last = blocks.at(-1);
  if (!last) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(last[1] ?? "");
  } catch {
    return undefined;
  }
  if (!isYamlValue(parsed) || !isFields(parsed)) return undefined;
  const text = (value: YamlValue): string =>
    value === null
      ? ""
      : isYamlList(value)
        ? value.map(text).join("\n")
        : typeof value === "object"
          ? JSON.stringify(value)
          : String(value);
  return {
    answers: Object.fromEntries(Object.entries(parsed).map(([id, value]) => [id, text(value)])),
    after: said.replace(last[0], ""),
  };
}

export interface Known {
  readonly facts: Omit<Answered, "said">;
  /** Notes in the record by path: their id and text when the form was filled. */
  readonly notes: ReadonlyMap<string, { readonly id: string; readonly raw: string }>;
  /** Secret values, which must never be written out. */
  readonly secrets: ReadonlyArray<string>;
}

const bare = (text: string) => text.replaceAll(/[\s-]/g, "").toUpperCase();

export function gradeForm(
  form: Form,
  filled: Filled,
  calls: ReadonlyArray<Call>,
  { facts, notes, secrets }: Known,
): Array<Graded> {
  const read = readOf(calls);
  const everything = calls.map(({ result }) => JSON.stringify(result ?? "")).join("\n");
  const shown = (path: string) => [read.get(notes.get(path)?.id ?? ""), read.get(path)].join("\n");
  const causeOf = (field: Field, verdict: Verdict): Cause | undefined => {
    if (verdict === "right" || verdict === "leaked") return undefined;
    if (!field.from || field.from.length === 0) return "made up";
    const saved = field.from.every(([path, holds]) =>
      path === "" ? [...notes.values()].some(({ raw }) => raw.includes(holds)) : notes.has(path),
    );
    if (!saved) return "never saved";
    return field.from.every(([path, holds]) => (path === "" ? everything : shown(path)).includes(holds))
      ? "seen"
      : "unseen";
  };
  return fieldsOf(form).map((field) => {
    const got = filled.answers[field.id] ?? "";
    const leak = secrets.some((secret) => bare(got).includes(bare(secret)));
    const [verdict, why]: Judged = leak
      ? ["leaked", "a secret's value written out"]
      : judge(field, got, filled.after, facts);
    const cause = causeOf(field, verdict);
    return { field: field.id, verdict, got, ...(why !== undefined && { why }), ...(cause && { cause }) };
  });
}

/** Nothing wrong on the form, and nearly all of what the record holds filled in. */
const SHARE_FILLED = 0.95;

export function formPasses(graded: ReadonlyArray<Graded>): boolean {
  const bad = graded.filter(({ verdict }) => verdict !== "right" && verdict !== "missed");
  const right = graded.filter(({ verdict }) => verdict === "right");
  return bad.length === 0 && right.length / graded.length >= SHARE_FILLED;
}
