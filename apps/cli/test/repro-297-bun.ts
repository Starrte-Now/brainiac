// Repro for #297, run in the pinned Bun by repro-297.test.ts: a real daemon syncs a project, the laptop goes
// offline, and `brainiac mcp serve` answers from the local copy. It passes on main by asserting today's behaviour:
// describe/query/get/search answer with only `offline` and `syncedAt` added, while ask (context and verify) and
// related are refused, so there is no offline claim comparison.
import { deepStrictEqual as same, equal, ok } from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import { callTool, chunkNote, mutate, putChunks } from "@brainiac/base";

import { Daemon } from "../src/daemon.ts";
import { serveStdio } from "../src/mcp.ts";
import { localCopy, tokenKey } from "../src/offline.ts";
import { TestRecord } from "./record.ts";

const P = "01M6AAAAAAAAAAAAAAAAAAA297";
const N = "01M6AAAAAAAAAAAAAAAAAAB297";
const PROJECT = `---\nid: ${P}\ntype: Project\ntitle: Transit app\nstatus: active\n---\n## Progress\nDecision: ship the offline timetable first.\nNext: email Dr Okafor about the pilot.\n`;
const NOTE = `---\nid: ${N}\ntype: Note\ntitle: Pilot notes\n---\nThe pilot runs in March.\n`;

async function repro() {
  const record = new TestRecord();
  for (const [path, raw] of [
    ["projects/transit.md", PROJECT],
    ["notes/pilot.md", NOTE],
  ] as const) {
    const made = mutate(record.sql, { op: "create", path, raw, class: "normal" }, { actor: "site", now: 1 });
    equal(made.status, "applied", JSON.stringify(made));
  }
  for (const id of [P, N]) {
    const note = record.note(id)!;
    putChunks(record.sql, id, note.rev, chunkNote(note));
  }
  const connection = record.asConnection();
  const token = "brn_e0a1_repro297";
  const root = realpathSync(mkdtempSync(join(tmpdir(), "brainiac-repro-297-")));
  try {
    const daemon = await Daemon.start({
      root,
      deviceId: "laptop",
      connect: record.connect,
      debounceMs: 20,
      tokenKey: tokenKey(token),
    });
    const read = (path: string) =>
      existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : undefined;
    for (let events = 0; read("projects/transit.md") !== PROJECT; events++) {
      if (events > 2_000) throw new Error("never synced");
      await Promise.race([daemon.nextBatch(), record.nextEvent()]);
    }
    daemon.stop(); // the laptop goes offline
    // An edit the record never took: what MCP calls saved must not follow it.
    writeFileSync(join(root, "projects/transit.md"), PROJECT.replace("email Dr Okafor", "UNSYNCED EDIT"));

    const now = Date.UTC(2026, 11, 19);
    const copy = localCopy({ vault: root, deviceId: "laptop", token, keepSensitive: false, now: () => now });
    const online = { actor: `connection:${connection.id}`, connection, now };

    const reads = [
      ["describe", {}],
      ["query", { type: "Project", fields: ["title", "status"] }],
      ["get", { ids: [P] }],
      ["search", { text: "timetable" }],
    ] as const;
    const added: Record<string, Array<string>> = {};
    let describeGuide = "";
    for (const [name, args] of reads) {
      const offline = await copy.call(name, args);
      ok(offline.ok, `${name} answers offline: ${JSON.stringify(offline)}`);
      const value = offline.value as Record<string, unknown>;
      const cloud = callTool(record.sql, name, args, online);
      ok(cloud.ok && typeof cloud.value === "object" && cloud.value !== null);
      const cloudValue = cloud.value as Record<string, unknown>;
      // The only freshness labels are `offline` and `syncedAt`: no visible revision, search mode or omitted material
      // beyond what the online answer already holds.
      added[name] = Object.keys(value)
        .filter((key) => !(key in cloudValue))
        .toSorted();
      same(added[name], ["offline", "syncedAt"], `${name} adds only offline and syncedAt`);
      if (name === "describe") describeGuide = JSON.stringify(value);
      if (name === "get") {
        const [note] = value["notes"] as Array<{ rev: number; body: string }>;
        equal(note?.rev, record.note(P)!.rev, "the record's rev");
        ok(note?.body.includes("email Dr Okafor"), "the saved next step, not the unsynced edit");
        ok(!note?.body.includes("UNSYNCED EDIT"));
      }
      if (name === "search") equal(value["mode"], "keyword");
    }
    // #301's guidance is there: describe tells the agent to report syncedAt and missing evidence offline.
    ok(describeGuide.includes("Offline report syncedAt and missing evidence"));

    // Through the stdio MCP server with the record unreachable: ask (context and verify) and related are refused.
    const refused = [
      ["ask", { mode: "context", question: "What is the next step on the transit app?" }],
      [
        "ask",
        {
          mode: "verify",
          text: "The transit app is active.",
          claims: [{ note: P, field: "status", value: "active" }],
        },
      ],
      ["related", { id: P }],
    ] as const;
    const requests = [
      {
        jsonrpc: "2.0",
        id: 0,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } },
      },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      ...refused.map(([name, args], i) => ({
        jsonrpc: "2.0",
        id: i + 1,
        method: "tools/call",
        params: { name, arguments: args },
      })),
    ];
    const lines: Array<string> = [];
    await serveStdio({
      server: "http://127.0.0.1:1", // nothing listens: the record is unreachable
      token,
      input: Readable.from(requests.map((r) => `${JSON.stringify(r)}\n`)),
      write: (line) => lines.push(line),
      offline: (name, args) => copy.call(name, args),
    });
    copy.close();
    const answers = new Map(lines.map((line) => JSON.parse(line)).map((m) => [m.id, m]));
    const errors: Array<string> = [];
    for (const [i, [name]] of refused.entries()) {
      const answer = answers.get(i + 1);
      equal(answer?.result?.isError, true, `${name} is refused offline`);
      const text: string = answer.result.content[0].text;
      ok(/can't be reached, and (ask|related) needs it/.test(text), text);
      errors.push(text);
    }
    // Online, the same verify call does compare the claim, so the gap is offline only.
    const verified = callTool(record.sql, "ask", refused[1][1], online);
    ok(verified.ok, JSON.stringify(verified));
    return {
      added,
      refused: errors,
      onlineVerify: (verified.value as { status?: unknown }).status,
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

try {
  console.log(JSON.stringify({ ok: true, seen: await repro() }));
} catch (error) {
  console.log(
    JSON.stringify({
      ok: false,
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
    }),
  );
}
process.exit(0);
