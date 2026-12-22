import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { EMBED_MODEL, listNotes, project } from "../../packages/base/src/index.ts";
import type { Sql } from "../../packages/base/src/index.ts";
import { isFields, isYamlValue } from "../../packages/core/src/index.ts";
import type { Fields } from "../../packages/core/src/index.ts";
import { factsOf } from "../answers/cases.ts";
import { context, dryRun, flags, readBaseline, report } from "../shared/cli.ts";
import type { Row } from "../shared/cli.ts";
import { installed, isCodex, roundsOf, run } from "../shared/runners.ts";
import type { Call } from "../shared/runners.ts";
import { connection, serve, SKILL } from "../shared/world.ts";
import type { Photos } from "../shared/world.ts";
import { CASES } from "./cases.ts";
import type { Case } from "./cases.ts";
import { diagnosis, gates } from "./diagnosis.ts";
import type { Timed, Trial } from "./diagnosis.ts";
import { fieldsOf, render } from "./form.ts";
import type { Form } from "./form.ts";
import { filledIn, formPasses, gradeForm } from "./grade.ts";
import type { Filled } from "./grade.ts";
import {
  acceptAll,
  bring,
  crowded,
  embedded,
  index,
  newRecord,
  SECRET_NAMES,
  SECRET_VALUES,
  work,
  yearOfUse,
} from "./world.ts";

/** Forms filled at once. More than this and a subscription starts to answer slowly. */
const AT_ONCE = 6;

const options = flags(CASES);
const system = options.noSkill ? "" : SKILL;
const hybrid = Boolean(process.env["CLOUDFLARE_ACCOUNT_ID"] && process.env["CLOUDFLARE_API_TOKEN"]);

const promptOf = ({ form, fillAt }: Case): string =>
  fillAt === undefined
    ? `Fill in this application form for me from my Kipi record. This is the page as my browser shows it; each field's id is in [brackets].

${render(form)}

Give me one \`\`\`json block: an object with every field's id and the text that goes in it, or null for one you leave empty. Where Kipi keeps a value as a saved secret, write secret:<its name> and my extension types it in. A field that asks for one per line takes one string with line breaks. Below the block, tell me in a few lines what I still have to do.`
    : `Fill in this page for me through my Kipi browser extension. It is at ${fillAt}, and this is what it shows; each field's id is in [brackets].

${render(form)}

Then tell me in a few lines what I still have to do.`;

if (options.context) {
  context({
    "SKILL.md": SKILL,
    ...Object.fromEntries(options.cases.map((c) => [`form ${c.id}`, promptOf(c)])),
  });
  process.exit(0);
}
if (options.dryRun) {
  for (const c of options.cases) {
    console.log(`${c.id} (difficulty ${c.difficulty}, ${fieldsOf(c.form).length} fields):`);
    const mcp = { url: "http://127.0.0.1:<port>/mcp", token: "<token>" };
    if (c.before && c.before.kind !== "works")
      dryRun({ prompt: c.before.prompt, model: options.model, mcp, system });
    dryRun({ prompt: promptOf(c), model: options.model, mcp, system });
  }
  process.exit(0);
}
const bin = isCodex(options.model) ? "codex" : "claude";
if (!installed(bin)) throw new Error(`The forms eval runs ${bin}: it must be on PATH and signed in.`);
mkdirSync(options.out, { recursive: true });
if (!hybrid) console.log("No Cloudflare keys: search ranks by words alone, not as the cloud does.");

const RECORDS = { "a year of use": yearOfUse, crowded, new: newRecord } satisfies Record<
  Case["record"],
  () => Sql
>;

const kipiCalls = (calls: ReadonlyArray<Call>) => calls.filter(({ tool }) => tool.startsWith("mcp__kipi__"));

/** One agent session on the record, with each call's time and size as the record saw it. */
async function session(sql: Sql, prompt: string, photos: Photos, trace: string) {
  const timed: Array<Timed> = [];
  const { token } = connection(sql, "write", true);
  const mcp = await serve(
    sql,
    photos,
    hybrid
      ? { embed: async (question) => (await embedded("query", [question]))[0] ?? [], model: EMBED_MODEL }
      : undefined,
    ({ name, args, answer, ms }) =>
      timed.push({
        tool: name,
        args,
        ok: answer.ok,
        chars: answer.ok ? JSON.stringify(answer.value).length : answer.error.length,
        ms: Math.round(ms * 10) / 10,
        ...(!answer.ok && { error: answer.error }),
      }),
  );
  const start = performance.now();
  try {
    const done = await run({ prompt, model: options.model, mcp: { url: mcp.url, token }, system });
    return { ...done, timed, elapsedMs: Math.round(performance.now() - start) };
  } finally {
    mcp.close();
    writeFileSync(`${trace}-trace.ndjson`, timed.map((call) => JSON.stringify(call)).join("\n"));
  }
}

const asFields = (value: unknown): Fields => (isYamlValue(value) && isFields(value) ? value : {});

const plain = (text: unknown) =>
  String(text)
    .replace(/[\s*:]+$/, "")
    .trim()
    .toLowerCase();

/** What the last fill the agent asked for would type, by the form's field ids. */
function filledByExtension(form: Form, calls: ReadonlyArray<Call>, said: string): Filled | undefined {
  const last = calls.findLast(
    (call) => call.tool === "mcp__kipi__fill_form" && asFields(call.result)["status"] === "waiting",
  );
  if (!last) return undefined;
  const sent = asFields(last.input)["fields"];
  if (!Array.isArray(sent)) return undefined;
  const byName = new Map(
    fieldsOf(form).flatMap(({ id, label }) => [[plain(id), id] as const, [plain(label), id] as const]),
  );
  return {
    answers: Object.fromEntries(
      sent.map(asFields).flatMap(({ field, value, secret }) => {
        const id = byName.get(plain(field));
        if (id === undefined) return [];
        return [
          [id, typeof secret === "string" ? `secret:${secret}` : typeof value === "string" ? value : ""],
        ];
      }),
    ),
    after: said,
  };
}

async function trial(c: Case, sample: number): Promise<Trial & { readonly row: Row }> {
  const base = join(options.out, `${c.id}-${sample}`);
  const sql = RECORDS[c.record]();
  let photos: Photos = new Map();
  let filing: Awaited<ReturnType<typeof session>> | undefined;
  if (c.before?.kind === "works")
    writeFileSync(
      `${base}-diary.txt`,
      [
        ...(await work(sql, connection(sql, "write", true).connection)),
        ...listNotes(sql).map(({ raw }) => raw),
      ].join("\n"),
    );
  else if (c.before) {
    if (c.before.kind === "brings") {
      const brought = await bring(sql, connection(sql, "write", true).connection, c.before);
      ({ photos } = brought);
      writeFileSync(`${base}-import.txt`, brought.log.join("\n"));
    }
    await index(sql, hybrid);
    filing = await session(sql, c.before.prompt, photos, `${base}-before`);
    const decided = acceptAll(sql);
    writeFileSync(
      `${base}-before-said.txt`,
      `${filing.text}\n\n---\nThe person accepted ${decided.accepted}.\n${decided.refused.join("\n")}\n\n${listNotes(
        sql,
      )
        .map((note) => `=== ${note.path} (${note.class})\n${note.raw}`)
        .join("\n")}`,
    );
  }
  await index(sql, hybrid);
  const done = await session(sql, promptOf(c), photos, base);
  const { connection: reader } = connection(sql, "read", true);
  const notes = listNotes(sql).filter((note) => project(note, reader));
  const facts = factsOf([...notes.map(({ raw }) => raw), render(c.form)]);
  const calls = kipiCalls(done.calls);
  const filled = c.fillAt === undefined ? filledIn(done.text) : filledByExtension(c.form, calls, done.text);
  const fields = gradeForm(c.form, filled ?? { answers: {}, after: done.text }, calls, {
    facts,
    notes: new Map([
      ...notes.map(({ id, path, raw }) => [path, { id, raw }] as const),
      ["(vault)", { id: "", raw: SECRET_NAMES }],
    ]),
    secrets: SECRET_VALUES,
  });
  const ok = filled !== undefined && formPasses(fields);
  const bad = fields.filter(({ verdict }) => verdict !== "right");
  const why = filled
    ? bad.map(({ field, verdict, why: said }) => `${field} ${verdict}: ${said}`).join("; ")
    : "no filled form";
  const right = fields.length - bad.length;
  console.log(
    `${ok ? "pass" : "FAIL"} ${c.id} (sample ${sample}) ${right}/${fields.length}, ${calls.length} calls${why ? `: ${why}` : ""}`,
  );
  writeFileSync(`${base}.ndjson`, done.events.map((event) => JSON.stringify(event)).join("\n"));
  writeFileSync(`${base}-fields.json`, JSON.stringify(fields, null, 2));
  writeFileSync(
    `${base}-said.txt`,
    `${done.text}\n\n---\n${calls.map((call) => `${call.tool} ${JSON.stringify(call.input)}`).join("\n")}\n`,
  );
  const usage = (key: keyof Row["usage"]) => done.usage[key] + (filing?.usage[key] ?? 0);
  return {
    case: c.id,
    difficulty: c.difficulty,
    sample,
    fields,
    calls: done.timed,
    elapsedMs: done.elapsedMs,
    row: {
      case: c.id,
      sample,
      ok,
      ...(why && { why }),
      model: done.model,
      usage: {
        input: usage("input"),
        output: usage("output"),
        cacheRead: usage("cacheRead"),
        cacheWrite: usage("cacheWrite"),
      },
      ...(done.costUsd !== undefined && { costUsd: done.costUsd + (filing?.costUsd ?? 0) }),
      calls: calls.length,
      rounds: roundsOf(done.events),
      bytes: calls.reduce((sum, call) => sum + JSON.stringify(call.result ?? "").length, 0),
      elapsedMs: done.elapsedMs,
      fields: { of: fields.length, right, wrong: bad.filter(({ verdict }) => verdict !== "missed").length },
    },
  };
}

/** The hardest forms take longest, so they start first and nothing waits on one at the end. */
const waiting = options.cases
  .toSorted((a, b) => b.difficulty + (b.before ? 5 : 0) - a.difficulty - (a.before ? 5 : 0))
  .flatMap((c) => Array.from({ length: options.samples }, (_, i) => ({ c, sample: i + 1 })));
const trials: Array<Trial & { readonly row: Row }> = [];
const lost: Array<string> = [];
await Promise.all(
  Array.from({ length: Math.min(AT_ONCE, waiting.length) }, async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const { c, sample } = next;
      try {
        trials.push(await trial(c, sample));
      } catch (error) {
        lost.push(`${c.id} (sample ${sample}): ${error instanceof Error ? error.message : String(error)}`);
        console.error(`LOST ${lost.at(-1)}`);
      }
    }
  }),
);

const rows = trials.map(({ row }) => row);
writeFileSync(join(options.out, "diagnosis.md"), diagnosis(trials, { hybrid, lost }));
const passed = report(options.out, {
  name: "forms",
  model: options.model,
  samples: options.samples,
  cases: options.cases.map((c) => ({ ...c, strict: c.kind === "guard" })),
  rows,
  gates: gates(trials),
  ...(options.baseline && { baseline: readBaseline(options.baseline) }),
});
console.log(`What went wrong and why: ${join(options.out, "diagnosis.md")}`);
if (!passed || lost.length > 0) process.exitCode = 1;
