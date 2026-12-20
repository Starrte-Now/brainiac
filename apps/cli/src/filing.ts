import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { createInterface } from "node:readline";

import { PROMPTS } from "@kipi/base";
import type { Remote } from "@kipi/sync";
import type { Fields } from "@kipi/core";
import { isFields, isYamlValue } from "@kipi/core";
import { type } from "arktype";

export interface Bridge {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env?: Readonly<Record<string, string>>;
}

/**
 * Claude Code's arguments for one filing run. `--restricted --tools ""`: no built-in tool (no shell, no files, no
 * web) and none of the person's settings, hooks or plugins. `--strict-mcp-config` with a config holding only
 * Kipi: none of their other MCP servers. `--allowedTools "mcp__kipi__*"`: Kipi's tools run without
 * asking, since nobody is there to ask. The prompt comes before them, so no list-taking flag reads it as a value.
 */
export function filingArgs(bridge: Bridge, model?: string): Array<string> {
  const config = { mcpServers: { kipi: { type: "stdio", ...bridge } } };
  return [
    ...(model === undefined ? [] : ["--model", model]),
    "-p",
    PROMPTS.file_inbox.text(),
    "--restricted",
    "--tools",
    "",
    "--strict-mcp-config",
    "--mcp-config",
    JSON.stringify(config),
    "--allowedTools",
    "mcp__kipi__*",
    "--output-format",
    "stream-json",
    "--verbose",
  ];
}

const RUN_MS = 30 * 60_000;

export interface Filed {
  readonly code: number | null;
  readonly events: ReadonlyArray<Fields>;
}

const EventLine = type("string.json.parse");

async function readEvents(input: NodeJS.ReadableStream): Promise<Array<Fields>> {
  const events: Array<Fields> = [];
  for await (const line of createInterface({ input })) {
    if (!line.trimStart().startsWith("{")) continue;
    const event = EventLine(line);
    if (!(event instanceof type.errors) && isYamlValue(event) && isFields(event)) events.push(event);
  }
  return events;
}

export async function fileInbox(
  bridge: Bridge,
  { claude, model }: { readonly claude: string; readonly model?: string },
): Promise<Filed> {
  const cwd = mkdtempSync(join(tmpdir(), "kipi-filing-"));
  try {
    const PATH = [dirname(claude), process.env["PATH"]].filter(Boolean).join(delimiter);
    const child = spawn(claude, filingArgs(bridge, model), {
      cwd,
      env: { ...process.env, PATH },
      stdio: ["ignore", "pipe", "inherit"],
    });
    let kill: ReturnType<typeof setTimeout> | undefined;
    const stop = setTimeout(() => {
      child.kill();
      kill = setTimeout(() => child.kill("SIGKILL"), 10_000);
    }, RUN_MS);
    const ended = new Promise<number | null>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", resolve);
    });
    try {
      const [code, events] = await Promise.all([ended, readEvents(child.stdout)]);
      return { code, events };
    } finally {
      clearTimeout(stop);
      clearTimeout(kill);
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

export const fileable = (note: Remote | undefined): boolean =>
  note !== undefined && note.class === "normal" && note.path.toLowerCase().startsWith("inbox/");

export function filer(run: () => Promise<void>): (ids: Iterable<string>) => void {
  const seen = new Set<string>();
  let running = false;
  let again = false;
  const start = () => {
    if (running) return void (again = true);
    running = true;
    void run()
      .catch((error: unknown) => console.error("kipi filing failed:", error))
      .finally(() => {
        running = false;
        if (again) {
          again = false;
          start();
        }
      });
  };
  return (ids) => {
    const fresh = [...ids].filter((id) => !seen.has(id));
    for (const id of fresh) seen.add(id);
    if (fresh.length > 0) start();
  };
}
