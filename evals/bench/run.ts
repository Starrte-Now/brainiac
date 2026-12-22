import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { CASES as SEARCH } from "../agent-search/cases.ts";
import { CASES as ANSWERS } from "../answers/cases.ts";
import { CASES as FORMS } from "../forms/cases.ts";
import { CASES as TOOL_USE } from "../mcp-tool-use/cases.ts";
import { readResults } from "../shared/cli.ts";
import type { Row } from "../shared/cli.ts";
import { table } from "./table.ts";

const ROOT = join(import.meta.dirname, "../..");

/** What each eval asks, and what it needs that a sign-in to the model's own client doesn't give. */
const EVALS = {
  "agent-search": {
    cases: SEARCH.filter((c) => !c.evidence),
    needs: ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"],
  },
  "mcp-tool-use": { cases: TOOL_USE, needs: [] },
  answers: { cases: ANSWERS, needs: [] },
  // Runs its forms side by side itself, so one process a version is enough.
  forms: { cases: FORMS, needs: ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"], alone: true },
} as const;
type EvalName = keyof typeof EVALS;
const isEval = (name: string): name is EvalName => Object.hasOwn(EVALS, name);

/** Model clients at once, over both versions. More than this and a subscription starts to answer slowly or refuse. */
const AT_ONCE = 12;

const git = (...args: ReadonlyArray<string>) =>
  execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();

/** A checkout of `ref` with this tree's evals, so both versions get the same questions and graders. */
function checkout(ref: string): { readonly dir: string; readonly done: () => void } {
  const dir = join(realpathSync(mkdtempSync(join(tmpdir(), "kipi-bench-"))), "tree");
  git("worktree", "add", "--quiet", "--detach", dir, ref);
  const done = () => void git("worktree", "remove", "--force", dir);
  try {
    execFileSync("vp", ["i", "--frozen-lockfile", "--prefer-offline"], { cwd: dir, stdio: "ignore" });
    rmSync(join(dir, "evals"), { recursive: true });
    cpSync(join(ROOT, "evals"), join(dir, "evals"), {
      recursive: true,
      filter: (path) => !path.startsWith(join(ROOT, "evals", "runs")),
    });
    return { dir, done };
  } catch (error) {
    done();
    throw error;
  }
}

interface Shard {
  readonly tree: string;
  readonly out: string;
  readonly args: ReadonlyArray<string>;
}

/** Runs one eval process. A gate that fails still writes its rows, so only missing rows are an error. */
async function run({ tree, out, args }: Shard): Promise<Array<Row>> {
  mkdirSync(out, { recursive: true });
  const child = spawn(process.execPath, [...args, "--out", out], { cwd: tree });
  let log = "";
  const keep = (data: Buffer) => void (log += String(data));
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);
  await new Promise<void>((done, reject) => {
    child.on("error", reject);
    child.on("close", () => done());
  });
  writeFileSync(join(out, "log.txt"), log);
  if (!existsSync(join(out, "results.ndjson")))
    throw new Error(`${args[0]} gave no results in ${tree}. The end of its log:\n${log.slice(-1_500)}`);
  return readResults(out);
}

async function main() {
  const { values } = parseArgs({
    options: {
      against: { type: "string", default: "origin/main" },
      eval: { type: "string", multiple: true, default: ["agent-search"] },
      model: { type: "string", default: "sonnet" },
      samples: { type: "string", default: "2" },
      case: { type: "string", multiple: true },
      "no-skill": { type: "boolean", default: false },
      out: { type: "string" },
    },
  });
  const names = values.eval.map((name) => {
    if (!isEval(name)) throw new Error(`No eval ${name}. There are ${Object.keys(EVALS).join(", ")}.`);
    const missing = EVALS[name].needs.filter((key) => !process.env[key]);
    if (missing.length > 0)
      throw new Error(
        `${name} needs ${missing.join(" and ")}: run it under \`doppler run --project keepkipi --config dev --\`.`,
      );
    return name;
  });
  const wanted = (name: EvalName) =>
    EVALS[name].cases.map(({ id }) => id).filter((id) => !values.case || values.case.includes(id));
  if (names.every((name) => wanted(name).length === 0))
    throw new Error("No case of those evals has that name.");
  const out = resolve(
    values.out ?? join(ROOT, "evals/runs", `bench-${new Date().toISOString().slice(0, 16)}`),
  );
  const base = checkout(values.against);
  try {
    const versions = { [values.against]: base.dir, "this tree": ROOT };
    const each = Math.max(1, Math.floor(AT_ONCE / names.length / Object.keys(versions).length));
    for (const name of names) {
      const ids = wanted(name);
      const processes = "alone" in EVALS[name] ? 1 : Math.min(each, ids.length);
      const shards = Array.from({ length: processes }, (_, k) => ids.filter((_id, i) => i % processes === k));
      const rows = await Promise.all(
        Object.entries(versions).map(async ([version, tree]) => {
          const parts = await Promise.all(
            shards.map((mine, k) =>
              run({
                tree,
                out: join(out, name, version.replaceAll(/\W+/g, "-"), String(k)),
                args: [
                  `evals/${name}/run.ts`,
                  "--model",
                  values.model,
                  "--samples",
                  values.samples,
                  ...(values["no-skill"] ? ["--no-skill"] : []),
                  ...mine.flatMap((id) => ["--case", id]),
                ],
              }),
            ),
          );
          return [version, parts.flat()] as const;
        }),
      );
      const text = table(name, rows);
      writeFileSync(join(out, name, "bench.md"), text);
      console.log(text);
    }
    console.log(`Every answer and tool call is in ${out}.`);
  } finally {
    base.done();
  }
}

await main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
