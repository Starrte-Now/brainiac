import { once } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { buffer } from "node:stream/consumers";

import {
  authenticate,
  BACKGROUND_HEADER,
  callTool,
  chunkNote,
  classifyFile,
  connect,
  dataKey,
  dueJobs,
  fileOwner,
  fromJson,
  grant,
  installFile,
  listNotes,
  migrate,
  mintToken,
  mutate,
  photoImages,
  putChunks,
  questionOf,
  readText,
  recordApproval,
  recordUpload,
  sealFile,
} from "../../packages/base/src/index.ts";
import type { Answer, Json, Level, Observed, Sql } from "../../packages/base/src/index.ts";
import { serveTools } from "../../packages/base/src/mcp.ts";
import { nodeSql } from "../../packages/base/src/node.ts";
import type { PlanItem } from "../../packages/core/src/index.ts";

export const ROOT = join(import.meta.dirname, "../..");
export const FIXTURES = join(ROOT, "fixtures/nadia");
export const SKILL = readFileSync(join(ROOT, "apps/cli/plugin/skills/kipi/SKILL.md"), "utf8");
const BASE_ID = "e0a1";

export const PERSON = { actor: "human", now: Date.now() };

let signatures = 0;
export const signature = () => ({
  credentialId: "eval",
  counter: ++signatures,
  assertion: `{"n":${signatures}}`,
});

const SENSITIVE = ["facts/tests/", "identity/", "finance/", "history/"];

export function fixtureRecord(...more: ReadonlyArray<string>) {
  const sql = nodeSql(new DatabaseSync(":memory:"));
  migrate(sql);
  sql.all(
    "INSERT INTO schema (version, manifest) VALUES (1, ?)",
    readFileSync(join(FIXTURES, "okf-base.yaml"), "utf8"),
  );
  const ids = addNotes(sql, [FIXTURES, ...more]);
  indexNotes(sql);
  return { sql, ids };
}

/** Writes each folder's notes as the person would, a sensitive area's as sensitive, and gives their ids by path. */
export function addNotes(
  sql: Sql,
  dirs: ReadonlyArray<string>,
  written: (raw: string) => string = (raw) => raw,
): Record<string, string> {
  const ids: Record<string, string> = {};
  const files = dirs.flatMap((dir) =>
    readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((p) => p.endsWith(".md"))
      .map((path) => ({ path, raw: written(readFileSync(join(dir, path), "utf8")) })),
  );
  for (const { path, raw } of files) {
    const mutation = {
      op: "create",
      path,
      raw,
      class: SENSITIVE.some((folder) => path.startsWith(folder)) ? "sensitive" : "normal",
    } as const;
    let result = mutate(sql, mutation, PERSON);
    if (result.status === "needsApproval") {
      const approved = recordApproval(sql, result.items, signature(), PERSON.now);
      if (!("approvalId" in approved))
        throw new Error(`fixture approval failed: ${JSON.stringify(approved)}`);
      result = mutate(sql, mutation, { ...PERSON, approvalId: approved.approvalId });
    }
    if (result.status !== "applied") throw new Error(`${path}: ${JSON.stringify(result)}`);
    ids[path] = result.noteId;
  }
  return ids;
}

/** Indexes every note, as the record's jobs do. A job left waiting makes every answer say that search is incomplete. */
export function indexNotes(sql: Sql): void {
  for (const note of listNotes(sql)) putChunks(sql, note.id, note.rev, chunkNote(note));
  sql.all("DELETE FROM jobs WHERE kind = 'index'");
}

export function openChanges(sql: Sql) {
  return sql
    .all<{ patch: Json<ReadonlyArray<PlanItem>> }>(
      "SELECT patch FROM proposals WHERE status = 'open' AND kind = 'change'",
    )
    .flatMap(({ patch }) => fromJson(patch));
}

export function connection(sql: Sql, level: Level, sensitive: boolean) {
  const floor = connect(sql, { kind: "cli" }, PERSON.now);
  const granted = grant(
    sql,
    { connectionId: floor.id, rev: floor.rev, level, sensitive, holdDays: 0 },
    signature(),
  );
  if (!("connection" in granted)) throw new Error(granted.error);
  return { connection: granted.connection, token: mintToken(sql, BASE_ID, floor.id, PERSON.now) };
}

export function addItem(sql: Sql, text: string, sensitive = false) {
  const added = callTool(sql, "add", { text, sensitive }, PERSON);
  if (!added.ok) throw new Error(added.error);
  if (!("id" in added.value)) throw new Error(JSON.stringify(added.value));
  return added.value.id;
}

const CERTIFICATE =
  "Northvale Language Centre\nCertificate of proficiency in German\nLevel B2, issued 2026-02-20\n";

const CV = "Nadia Karim\nMSc in Data Science, Lindholm Institute of Technology, 2024\n";

export function uploadCv(sql: Sql): string {
  const key = dataKey(sql, { current: "the eval's vault key", previous: undefined });
  const bytes = Buffer.from("%PDF-1.7\nfixture CV with a headshot");
  const { sha256 } = sealFile(key, bytes);
  const upload = { sha256, r2Key: `blobs/eval/${sha256}`, mime: "application/pdf", bytes: bytes.length };
  const uploaded = recordUpload(sql, key, { ...upload, text: undefined }, PERSON);
  if (!("sidecar" in uploaded) || !uploaded.sidecar) throw new Error(JSON.stringify(uploaded));
  const read = () => {
    const job = dueJobs(sql, PERSON.now).find((j) => j.noteId === fileOwner(sha256));
    if (!job) throw new Error("the CV has no file job");
    installFile(sql, key, job.id, { text: CV, pages: [CV], more: true }, [], PERSON.now);
  };
  read();
  classifyFile(sql, sha256, "cv", PERSON);
  read();
  return uploaded.sidecar;
}

export function uploadCertificate(sql: Sql): string {
  const key = dataKey(sql, { current: "the eval's vault key", previous: undefined });
  const bytes = Buffer.from(CERTIFICATE);
  const { sha256 } = sealFile(key, bytes);
  const upload = { sha256, r2Key: `blobs/eval/${sha256}`, mime: "text/plain", bytes: bytes.length };
  const uploaded = recordUpload(
    sql,
    key,
    { ...upload, text: readText(bytes, "text/plain"), kind: "certificate", name: "German-B2.txt" },
    PERSON,
  );
  if (!("sidecar" in uploaded) || !uploaded.sidecar) throw new Error(JSON.stringify(uploaded));
  const job = dueJobs(sql, PERSON.now).find((j) => j.noteId === fileOwner(sha256));
  if (!job) throw new Error("the certificate has no file job");
  installFile(sql, key, job.id, { text: CERTIFICATE, pages: [CERTIFICATE] }, [], PERSON.now);
  return uploaded.sidecar;
}

export type Photos = ReadonlyMap<string, { readonly bytes: Buffer; readonly mime: string }>;

export async function serve(
  sql: Sql,
  photos: Photos = new Map(),
  meaning?: { readonly embed: (question: string) => Promise<ReadonlyArray<number>>; readonly model: string },
  onCall?: (call: {
    readonly name: string;
    readonly args: unknown;
    readonly observed: ReadonlyArray<Observed>;
    readonly answer: Answer;
    /** The record's own time for the call, without the model or the network. */
    readonly ms: number;
  }) => void,
) {
  const passages = process.env["ASK_PASSAGES"] !== "off";
  let background = true;
  const handed: Array<string> = [];
  async function handle(req: IncomingMessage, res: ServerResponse) {
    const body = await buffer(req);
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers))
      if (typeof value === "string") headers.set(key, value);
    const caller = authenticate(sql, headers.get("authorization")?.replace(/^Bearer /, "") ?? "", Date.now());
    if (!caller) return void res.writeHead(401).end();
    const behind = headers.get(BACKGROUND_HEADER) === "1";
    background &&= behind;
    const request = new Request(`http://127.0.0.1${req.url}`, {
      method: req.method ?? "POST",
      headers,
      ...(req.method === "POST" && { body }),
    });
    const response = await serveTools(
      request,
      async (name, args): Promise<Answer> => {
        const question = meaning && questionOf(name, args);
        const vector = meaning && question !== undefined ? await meaning.embed(question) : undefined;
        const observed: Array<Observed> = [];
        const started = performance.now();
        const answer = callTool(sql, name, args, {
          ...(onCall && {
            observe: (event: Observed) => {
              observed.push(event);
            },
          }),
          passages,
          ...(meaning && vector && { vector, model: meaning.model }),
          actor: `connection:${caller.id}`,
          connection: caller,
          now: Date.now(),
          ...(behind && { background: true }),
          origin: `http://${req.headers.host ?? "127.0.0.1"}`,
        });
        onCall?.({ name, args, observed, answer, ms: performance.now() - started });
        if (!answer.ok || answer.attach === undefined) return answer;
        const { attach, ...rest } = answer;
        const photo = photos.get(attach.sha256);
        if (!photo) return { ok: false, error: "That photo is gone." };
        const shown = photoImages(photo.mime, photo.bytes);
        if ("error" in shown) return { ok: false, error: shown.error };
        handed.push(attach.sha256);
        return { ...rest, images: shown.images };
      },
      { passages },
    );
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  }
  const server = createServer((req, res) => {
    void handle(req, res).catch((error: unknown) => {
      console.error("Eval MCP request failed", error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected an MCP TCP listener.");
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    background: () => background,
    handed: () => [...handed],
    close: () => server.close(),
  };
}
