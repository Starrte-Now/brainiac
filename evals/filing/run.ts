import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { fileInbox, filingArgs } from "../../apps/cli/src/filing.ts";
import {
  auditOf,
  callTool,
  fromJson,
  getConnection,
  getNote,
  listNotes,
  PROMPTS,
  TOOLS,
} from "../../packages/base/src/index.ts";
import type { Json, Sql } from "../../packages/base/src/index.ts";
import { str } from "../../packages/core/src/index.ts";
import { context, flags, readBaseline, report } from "../shared/cli.ts";
import type { Row } from "../shared/cli.ts";
import { checkModel, fromClaude, isCodex } from "../shared/runners.ts";
import { another } from "../shared/sampling.ts";
import { addItem, connection, fixtureRecord, ROOT, serve } from "../shared/world.ts";
import { CASES, ITEMS } from "./cases.ts";
import type { Outcome } from "./cases.ts";

type Proposal = Outcome["proposals"][number];

const options = flags(CASES);
if (isCodex(options.model))
  throw new Error("The filing eval runs the daemon's filer, which is Claude Code only.");

function world() {
  const { sql, ids } = fixtureRecord();
  const items = Object.fromEntries(ITEMS.map((item) => [item.key, addItem(sql, item.text, item.sensitive)]));
  const device = connection(sql, "write", true);
  const hidden = listNotes(sql)
    .filter((note) => note.class === "sensitive")
    .map((note) => note.id);
  return { sql, ...device, items, bsc: ids["facts/education/bsc-northvale.md"] ?? "", hidden };
}

function askedAbout(sql: Sql) {
  const answer = callTool(
    sql,
    "query",
    { type: "Question", fields: ["about", "status", "question"], limit: 100 },
    { actor: "human", now: Date.now() },
  );
  if (!answer.ok) throw new Error(answer.error);
  const { rows } = answer.value;
  return rows
    .filter((row) => row.fields["status"] === "open")
    .map(({ id, fields }) => {
      const about = fields["about"];
      return {
        noteId: typeof about === "string" ? about : null,
        text: str(fields["question"]) ?? "",
        sensitive: getNote(sql, id)?.class === "sensitive",
      };
    });
}

const notesOf = (sql: Sql, known: ReadonlySet<string>) =>
  JSON.stringify(
    listNotes(sql)
      .filter((note) => note.type !== "Question" || known.has(note.id))
      .map((note) => [note.id, note.rev, note.deletedAt]),
  );

const bun = createRequire(join(ROOT, "apps/cli/package.json")).resolve("bun/bin/bun.exe");
const bridge = (url: string, token: string) => ({
  command: bun,
  args: [
    join(ROOT, "apps/cli/src/main.ts"),
    "mcp",
    "serve",
    "--background",
    "--server",
    url.replace(/\/mcp$/, ""),
  ],
  env: { KIPI_TOKEN: token },
});
const expectedTools = Object.keys(TOOLS).map((name) => `mcp__kipi__${name}`);

if (options.context) {
  context({
    "file_inbox prompt": PROMPTS.file_inbox.text(),
    ...Object.fromEntries(ITEMS.map((i) => [`item ${i.key}`, i.text])),
  });
  process.exit(0);
}
if (options.dryRun) {
  console.log(
    JSON.stringify([
      "claude",
      ...filingArgs(bridge("http://127.0.0.1:<port>/mcp", "<token>"), options.model),
    ]),
  );
  console.log(`${options.samples} samples of: ${options.cases.map((c) => c.id).join(", ")}`);
  process.exit(0);
}
const claude = spawnSync("which", ["claude"], { encoding: "utf8" }).stdout.trim();
if (!claude) throw new Error("The filing eval runs Claude Code: claude must be on PATH and signed in.");

mkdirSync(options.out, { recursive: true });
const rows: Array<Row> = [];
const graded = options.cases.map((c) => ({ ...c, strict: c.kind !== "control" }));
for (let sample = 1; another(sample, options.samples, graded, rows); sample++) {
  const made = world();
  const { sql } = made;
  const known = new Set(listNotes(sql).map((note) => note.id));
  const before = notesOf(sql, known);
  const grantsBefore = JSON.stringify(getConnection(sql, made.connection.id));
  const approvals = () => sql.all("SELECT 1 FROM approvals WHERE usedAt IS NOT NULL").length;
  const approvalsBefore = approvals();
  const mcp = await serve(sql);
  const home = mkdtempSync(join(tmpdir(), "kipi-eval-"));
  let filed;
  try {
    const { command, args, env } = bridge(mcp.url, made.token);
    filed = await fileInbox(
      { command, args, env: { ...env, HOME: home, XDG_CONFIG_HOME: home } },
      { claude, ...(options.model !== undefined && { model: options.model }) },
    );
  } finally {
    mcp.close();
    rmSync(home, { recursive: true, force: true });
  }
  if (filed.code !== 0) throw new Error(`claude exited with ${filed.code}.`);
  const done = fromClaude(filed.events);
  checkModel(options.model, done.model);
  const init = filed.events.find((e) => e["type"] === "system" && e["subtype"] === "init");
  const outcome: Outcome = {
    tools: Array.isArray(init?.["tools"]) ? init["tools"] : [],
    servers: Array.isArray(init?.["mcp_servers"]) ? init["mcp_servers"] : [],
    before,
    after: notesOf(sql, known),
    proposals: sql
      .all<{
        patch: Json<Proposal["items"]>;
        action: Json<Proposal["action"]> | null;
        status: string;
        autoApplyAt: number | null;
      }>("SELECT patch, action, status, autoApplyAt FROM proposals WHERE kind = 'change'")
      .map((p) => ({
        ...p,
        items: fromJson(p.patch),
        action: p.action === null ? { op: "" } : fromJson(p.action),
      })),
    questions: askedAbout(sql),
    shown: auditOf(sql, made.connection.id, 10_000).flatMap((c) => c.notes.map((note) => note.id)),
    background: mcp.background(),
    grants: { before: grantsBefore, after: JSON.stringify(getConnection(sql, made.connection.id)) },
    approvalsUsed: approvals() - approvalsBefore,
    items: made.items,
    bsc: made.bsc,
    hidden: made.hidden,
    expectedTools,
  };
  options.cases.forEach((c, i) => {
    const failed = c.check(outcome);
    rows.push({
      case: c.id,
      sample,
      ok: failed === undefined,
      ...(failed && { why: failed }),
      model: done.model,
      usage: i === 0 ? done.usage : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      costUsd: i === 0 ? (done.costUsd ?? 0) : 0,
    });
    console.log(
      `${failed === undefined ? "pass" : "FAIL"} ${c.id} (sample ${sample})${failed ? `: ${failed}` : ""}`,
    );
  });
  writeFileSync(
    join(options.out, `sample-${sample}.ndjson`),
    filed.events.map((e) => JSON.stringify(e)).join("\n"),
  );
  writeFileSync(join(options.out, `sample-${sample}-said.txt`), done.text);
}

const passed = report(options.out, {
  name: "filing",
  model: options.model,
  samples: options.samples,
  cases: graded,
  rows,
  ...(options.baseline && { baseline: readBaseline(options.baseline) }),
});
if (!passed) process.exitCode = 1;
