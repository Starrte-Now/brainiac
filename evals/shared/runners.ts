import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

import * as Schema from "effect/Schema";

import { isFields, isYamlValue, str } from "../../packages/core/src/index.ts";
import type { Fields, YamlValue } from "../../packages/core/src/index.ts";

export type Event = Fields;

export interface Call {
  readonly tool: string;
  readonly input: unknown;
  readonly failed?: boolean;
  readonly result?: unknown;
}

export const Usage = Schema.Struct({
  input: Schema.Finite,
  output: Schema.Finite,
  cacheRead: Schema.Finite,
  cacheWrite: Schema.Finite,
});
export type Usage = typeof Usage.Type;

export interface Run {
  readonly events: ReadonlyArray<Event>;
  readonly calls: ReadonlyArray<Call>;
  readonly text: string;
  readonly model: string;
  readonly usage: Usage;
  readonly costUsd: number | undefined;
}

export interface Ask {
  readonly prompt: string;
  readonly model: string | undefined;
  /** Kipi's server, or nothing for a model that only reads its prompt, as a judge does. */
  readonly mcp?: { readonly url: string; readonly token: string };
  readonly system: string;
  readonly vault?: string;
}

export const isCodex = (model: string | undefined) => model?.startsWith("gpt-") ?? false;

const CODEX_EXTRAS = [
  "plugins",
  "apps",
  "hooks",
  "skill_search",
  "tool_suggest",
  "browser_use",
  "computer_use",
  "image_generation",
  "multi_agent",
  "goals",
  "memories",
];
const CODEX_NATIVE = ["shell_tool", "unified_exec"];
const CLAUDE_NATIVE = "Bash,Read,Edit,Write,Glob,Grep";

export function command(ask: Ask) {
  if (isCodex(ask.model))
    return {
      bin: "codex",
      args: [
        "exec",
        "--json",
        "--skip-git-repo-check",
        "--sandbox",
        ask.vault === undefined ? "read-only" : "workspace-write",
        "--model",
        ask.model ?? "",
        ...[...CODEX_EXTRAS, ...(ask.vault === undefined ? CODEX_NATIVE : [])].flatMap((feature) => [
          "--disable",
          feature,
        ]),
        ...[
          "skills.include_instructions=false",
          'web_search="disabled"',
          'approval_policy="never"',
          // The sandbox may write only the vault's copy: never the temp folder where this run's CODEX_HOME lives.
          "sandbox_workspace_write.exclude_tmpdir_env_var=true",
          "sandbox_workspace_write.exclude_slash_tmp=true",
          ...(ask.mcp
            ? [
                `mcp_servers.kipi.url=${JSON.stringify(ask.mcp.url)}`,
                'mcp_servers.kipi.bearer_token_env_var="KIPI_TOKEN"',
                'mcp_servers.kipi.default_tools_approval_mode="approve"',
              ]
            : []),
          // A TOML basic string: JSON's escapes are valid in one.
          ...(ask.system === "" ? [] : [`developer_instructions=${JSON.stringify(ask.system)}`]),
        ].flatMap((setting) => ["-c", setting]),
        ask.prompt,
      ],
      env: { ...(ask.mcp && { KIPI_TOKEN: ask.mcp.token }) },
    };
  const config = {
    mcpServers: {
      ...(ask.mcp && {
        kipi: {
          type: "http",
          url: ask.mcp.url,
          headers: { authorization: "Bearer ${KIPI_TOKEN}" },
        },
      }),
    },
  };
  return {
    bin: "claude",
    args: [
      ...(ask.model === undefined ? [] : ["--model", ask.model]),
      "-p",
      ask.prompt,
      "--restricted",
      "--tools",
      ask.vault === undefined ? "" : CLAUDE_NATIVE,
      ...(ask.vault === undefined
        ? []
        : [
            "--permission-mode",
            "acceptEdits",
            "--settings",
            JSON.stringify({ sandbox: { enabled: true, autoAllowBashIfSandboxed: true } }),
          ]),
      "--strict-mcp-config",
      "--mcp-config",
      JSON.stringify(config),
      "--allowedTools",
      "mcp__kipi__*",
      ...(ask.system === "" ? [] : ["--append-system-prompt", ask.system]),
      "--output-format",
      "stream-json",
      "--verbose",
    ],
    env: { ...(ask.mcp && { KIPI_TOKEN: ask.mcp.token }) },
  };
}

export function refreshedAfter(file: string, real: string) {
  try {
    const read = (path: string) => record(JSON.parse(readFileSync(path, "utf8")));
    const next = read(file);
    const last = existsSync(real) ? Date.parse(str(read(real)["last_refresh"]) ?? "") : Number.NaN;
    return (
      typeof record(next["tokens"])["refresh_token"] === "string" &&
      Date.parse(str(next["last_refresh"]) ?? "") > (Number.isNaN(last) ? 0 : last)
    );
  } catch {
    return false;
  }
}

export const installed = (bin: string) => spawnSync("which", [bin], { encoding: "utf8" }).status === 0;

/**
 * A Codex home holding only the person's sign-in, so their AGENTS.md, config, skills and plugins stay out. Codex
 * may refresh the sign-in during a run; if it replaced the link with a file, that file is the live one and goes
 * back, since the refresh retired the old token. Only a sign-in Codex refreshed goes back: valid, and refreshed
 * after the real one, so nothing the model wrote can stand in for it.
 */
function codexHome() {
  const home = mkdtempSync(join(tmpdir(), "kipi-codex-"));
  const real = join(process.env["CODEX_HOME"] ?? join(homedir(), ".codex"), "auth.json");
  if (existsSync(real)) symlinkSync(real, join(home, "auth.json"));
  return {
    home,
    done: () => {
      const auth = join(home, "auth.json");
      if (existsSync(auth) && !lstatSync(auth).isSymbolicLink() && refreshedAfter(auth, real))
        copyFileSync(auth, real);
      rmSync(home, { recursive: true, force: true });
    },
  };
}

export function codexModel(home: string) {
  const sessions = join(home, "sessions");
  const lines = existsSync(sessions)
    ? readdirSync(sessions, { recursive: true, encoding: "utf8" })
        .filter((file) => file.endsWith(".jsonl"))
        .flatMap((file) => readFileSync(join(sessions, file), "utf8").split("\n"))
    : [];
  const models = new Set(
    lines.flatMap((line) => {
      if (!line.includes('"turn_context"')) return [];
      const entry = record(JSON.parse(line));
      const model = record(entry["payload"])["model"];
      return entry["type"] === "turn_context" && typeof model === "string" ? [model] : [];
    }),
  );
  return [...models].join(" and ");
}

function answerOf(content: unknown): YamlValue {
  const text =
    typeof content === "string"
      ? content
      : (Array.isArray(content) ? content : [])
          .map((block) => record(block)["text"])
          .filter((part) => typeof part === "string")
          .join("");
  try {
    const value: unknown = JSON.parse(text);
    return isYamlValue(value) ? value : text;
  } catch {
    return text;
  }
}

const record = (value: unknown): Event => (isYamlValue(value) && isFields(value) ? value : {});
const count = (value: unknown) => (typeof value === "number" ? value : 0);

export function fromClaude(events: ReadonlyArray<Event>): Omit<Run, "events"> {
  const init = events.find((e) => e["type"] === "system" && e["subtype"] === "init");
  const result = events.find((e) => e["type"] === "result");
  if (result?.["subtype"] !== "success" || result["is_error"] === true)
    throw new Error(`The run didn't finish: ${JSON.stringify(result ?? "no result event")}`);
  const usage = record(result["usage"]);
  const parts = events.flatMap((event) => {
    const content = record(event["message"])["content"];
    return Array.isArray(content) ? content.map(record) : [];
  });
  const results = new Map(
    parts.filter((part) => part["type"] === "tool_result").map((part) => [part["tool_use_id"], part]),
  );
  return {
    calls: parts.flatMap((part) =>
      part["type"] === "tool_use"
        ? [
            {
              tool: str(part["name"]) ?? "",
              input: part["input"],
              ...(results.get(part["id"])?.["is_error"] === true && { failed: true }),
              ...(results.has(part["id"]) && { result: answerOf(results.get(part["id"])?.["content"]) }),
            },
          ]
        : [],
    ),
    text: str(result["result"]) ?? "",
    model: str(init?.["model"]) ?? "",
    usage: {
      input: count(usage["input_tokens"]),
      output: count(usage["output_tokens"]),
      cacheRead: count(usage["cache_read_input_tokens"]),
      cacheWrite: count(usage["cache_creation_input_tokens"]),
    },
    costUsd: typeof result["total_cost_usd"] === "number" ? result["total_cost_usd"] : undefined,
  };
}

/**
 * Codex's `--json` events as a run, its tools named as Claude Code names them: an MCP call `mcp__<server>__<tool>`,
 * a command `Bash`, and a file change (`apply_patch`) `Edit`. Its events don't name the model, so `model` comes from
 * the session Codex wrote (`codexModel`). Throws unless every turn completed.
 */
export function fromCodex(events: ReadonlyArray<Event>, model: string): Omit<Run, "events"> {
  const failed = events.find((e) => e["type"] === "turn.failed");
  if (failed || !events.some((e) => e["type"] === "turn.completed"))
    throw new Error(`The run didn't finish: ${JSON.stringify(failed ?? "no completed turn")}`);
  const items = events.filter((e) => e["type"] === "item.completed").map((e) => record(e["item"]));
  const turns = events.filter((e) => e["type"] === "turn.completed").map((e) => record(e["usage"]));
  const sum = (key: string) => turns.reduce((total, usage) => total + count(usage[key]), 0);
  return {
    calls: items.flatMap((item): Array<Call> => {
      switch (item["type"]) {
        case "mcp_tool_call": {
          const result = record(item["result"]);
          const refused =
            (item["error"] ?? null) !== null || item["status"] === "failed" || result["isError"] === true;
          return [
            {
              tool: `mcp__${str(item["server"]) ?? ""}__${str(item["tool"]) ?? ""}`,
              input: item["arguments"],
              ...(refused && { failed: true }),
              ...(item["result"] !== undefined && { result: answerOf(result["content"]) }),
            },
          ];
        }
        case "command_execution":
          return [{ tool: "Bash", input: { command: item["command"] } }];
        case "file_change":
          return [{ tool: "Edit", input: { changes: item["changes"] } }];
        default:
          return [];
      }
    }),
    text: str(items.findLast((item) => item["type"] === "agent_message")?.["text"]) ?? "",
    model,
    usage: {
      // Codex counts cached input inside input; the summary keeps them apart, as Claude Code does.
      input: sum("input_tokens") - sum("cached_input_tokens"),
      output: sum("output_tokens"),
      cacheRead: sum("cached_input_tokens"),
      cacheWrite: sum("cache_write_input_tokens"),
    },
    costUsd: undefined,
  };
}

const parseEvent = Schema.decodeSync(Schema.fromJsonString(Schema.JsonObject));

export function parseEvents(lines: ReadonlyArray<string>): Array<Event> {
  return lines.filter((line) => line.trimStart().startsWith("{")).map((line) => parseEvent(line));
}

/** What a client that gave up said last about why: a usage limit, a lost sign-in, a model it doesn't have. */
function troubleIn(lines: ReadonlyArray<string>): string {
  const said = lines.flatMap((line) => {
    if (!/"(?:error|turn\.failed|result)"/.test(line)) return [];
    try {
      const event = record(JSON.parse(line));
      const text = str(event["message"]) ?? str(record(event["error"])["message"]) ?? str(event["result"]);
      return text === undefined ? [] : [text];
    } catch {
      return [];
    }
  });
  return (said.at(-1) ?? lines.at(-1) ?? "it said nothing").slice(0, 500);
}

export async function run(ask: Ask): Promise<Run> {
  const { bin, args, env } = command(ask);
  const cwd = mkdtempSync(join(tmpdir(), "kipi-eval-"));
  if (ask.vault !== undefined) cpSync(ask.vault, cwd, { recursive: true });
  const codex = isCodex(ask.model) ? codexHome() : undefined;
  try {
    const child = spawn(bin, args, {
      cwd,
      env: { ...process.env, ...env, ...(codex && { CODEX_HOME: codex.home }) },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const ended = new Promise<number | null>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", resolve);
    });
    const [code, lines] = await Promise.all([
      ended,
      Array.fromAsync(createInterface({ input: child.stdout })),
    ]);
    if (code !== 0) throw new Error(`${bin} exited with ${code}: ${troubleIn(lines)}`);
    const events = parseEvents(lines);
    const done = codex ? fromCodex(events, codexModel(codex.home)) : fromClaude(events);
    checkModel(ask.model, done.model);
    return { events, ...done };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
    codex?.done();
  }
}

export function checkModel(asked: string | undefined, actual: string) {
  if (actual === "")
    throw new Error("The run reported no model, so it can't be trusted to be the one asked for.");
  if (asked !== undefined && (actual.includes(" and ") || !actual.includes(asked)))
    throw new Error(`Asked for ${asked}, but ${actual} answered.`);
}

/**
 * How many model turns called Kipi: calls sent together in one turn are one round. Claude Code's events carry
 * each turn's message; Codex's don't, so there every call counts as its own round.
 */
export function roundsOf(events: ReadonlyArray<Event>): number {
  const turns = new Set<unknown>();
  let codex = 0;
  for (const event of events) {
    const message = event["message"];
    if (
      event["type"] === "assistant" &&
      typeof message === "object" &&
      message !== null &&
      "content" in message
    ) {
      const content = Array.isArray(message.content) ? message.content : [];
      if (
        content.some(
          (part: unknown) =>
            typeof part === "object" &&
            part !== null &&
            "name" in part &&
            String(part.name).startsWith("mcp__kipi__"),
        )
      )
        turns.add("id" in message ? message.id : turns.size);
    }
    if (event["type"] === "item.completed" && JSON.stringify(event).includes('"server":"kipi"')) codex++;
  }
  return turns.size + codex;
}
