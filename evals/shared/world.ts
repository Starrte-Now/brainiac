// The world every eval runs in: the fictional fixture student's record (fixtures/README.md) on node:sqlite in
// packages/base, and its `/mcp` on a local port, served by the Worker's own tool server, so every Brainiac tool
// returns a real result and no model plays the server.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  authenticate,
  BACKGROUND_HEADER,
  callTool,
  questionOf,
  chunkNote,
  classifyFile,
  connect,
  dataKey,
  dueJobs,
  fileOwner,
  grant,
  installFile,
  listNotes,
  migrate,
  mintToken,
  mutate,
  photoImages,
  putChunks,
  readText,
  recordApproval,
  recordUpload,
  sealFile,
} from "../../packages/base/src/index.ts";
import type { Answer, Observed, Level, Sql } from "../../packages/base/src/index.ts";
import { serveTools } from "../../packages/base/src/mcp.ts";
import { nodeSql } from "../../packages/base/src/node.ts";

export const ROOT = join(import.meta.dirname, "../..");
export const FIXTURES = join(ROOT, "fixtures/nadia");
/** The agent skill the plugin loads (#18), as every eval hands it to the model. */
export const SKILL = readFileSync(join(ROOT, "apps/cli/plugin/skills/brainiac/SKILL.md"), "utf8");
const BASE_ID = "e0a1";

/** The person, as the fixture was made: changes from them apply, the verified ones with their passkey. */
export const PERSON = { actor: "human", now: Date.now() };

let signatures = 0;
/** A passkey signature from the person, for what the record asks them to approve. */
export const signature = () => ({
  credentialId: "eval",
  counter: ++signatures,
  assertion: `{"n":${signatures}}`,
});

/** The folders whose notes the person keeps sensitive. */
const SENSITIVE = ["facts/tests/", "identity/", "finance/"];

/**
 * A new in-memory record holding the fixture student's notes (and those of each `more` folder) as the person made
 * them, test scores, identity and finance sensitive,
 * indexed as a laptop's copy is (keyword only: no model embeds here). Returns note ids by path.
 */
export function fixtureRecord(...more: ReadonlyArray<string>) {
  const sql = nodeSql(new DatabaseSync(":memory:"));
  migrate(sql);
  sql.all(
    "INSERT INTO schema (version, manifest) VALUES (1, ?)",
    readFileSync(join(FIXTURES, "okf-base.yaml"), "utf8"),
  );
  const ids: Record<string, string> = {};
  const files = [FIXTURES, ...more].flatMap((dir) =>
    readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((p) => p.endsWith(".md"))
      .map((path) => ({ path, raw: readFileSync(join(dir, path), "utf8") })),
  );
  for (const { path, raw } of files) {
    const mutation = {
      op: "create",
      path,
      raw,
      class: SENSITIVE.some((folder) => path.startsWith(folder)) ? "sensitive" : "normal",
    } as const;
    let result = mutate(sql, mutation, PERSON);
    // The November score arrives verified, which takes the person's passkey.
    if (result.status === "needsApproval") {
      const approved = recordApproval(sql, result.items, signature(), PERSON.now);
      if (!("approvalId" in approved))
        throw new Error(`fixture approval failed: ${JSON.stringify(approved)}`);
      result = mutate(sql, mutation, { ...PERSON, approvalId: approved.approvalId });
    }
    if (result.status !== "applied") throw new Error(`${path}: ${JSON.stringify(result)}`);
    ids[path] = result.noteId;
  }
  for (const note of listNotes(sql)) putChunks(sql, note.id, note.rev, chunkNote(note));
  return { sql, ids };
}

/** A device connection the person granted `level` (and the sensitive scope when asked), with its `/mcp` token. */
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

/** Adds an inbox item as the person, returning its note id. */
export function addItem(sql: Sql, text: string, sensitive = false) {
  const added = callTool(sql, "add", { text, sensitive }, PERSON);
  if (!added.ok) throw new Error(added.error);
  return String((added.value as { id: string }).id);
}

/** What the fixture student's uploaded certificate says: a fact the rest of her record doesn't hold. */
const CERTIFICATE =
  "Northvale Language Centre\nCertificate of proficiency in German\nLevel B2, issued 2026-02-20\n";

/** A CV as the fixture student's PDF holds it beside her headshot: what only this file says. */
const CV = "Nadia Karim\nMSc in Data Science, Lindholm Institute of Technology, 2024\n";

/**
 * Her CV, a PDF with a picture, uploaded as the person, its text read and her kind confirmed: it stays unclassified
 * and its text is only in search (`textRead` 2). Returns its sidecar note's id.
 */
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

/**
 * The certificate uploaded on the site as the person, its kind confirmed and its text read, as the record leaves an
 * upload its agents may read: returns its sidecar note's id, what the site's prompt names.
 */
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

/** A photo's bytes, by sha256, as R2 would hold them. */
export type Photos = ReadonlyMap<string, { readonly bytes: Buffer; readonly mime: string }>;

/**
 * This record's `/mcp` on a local port, answering as the Worker does: as the token's connection, narrowed when a
 * request comes through the daemon's background bridge, with the photo a `photos` answer names attached from
 * `photos`, as the record attaches it from R2. `background()` says whether every request came through the bridge,
 * and `handed()` which photos went to the agent. Given `meaning`, a call that asks a question (`questionOf`) has it
 * embedded first, as the Worker does, so `search` and `ask` rank by meaning too; without it they are keyword-only.
 */
export async function serve(
  sql: Sql,
  photos: Photos = new Map(),
  meaning?: { readonly embed: (question: string) => Promise<ReadonlyArray<number>>; readonly model: string },
  /** Told each call and what it observed (`ToolContext.observe`): what search did, as the record's telemetry sees it. */
  onCall?: (call: {
    readonly name: string;
    readonly args: unknown;
    readonly observed: ReadonlyArray<Observed>;
  }) => void,
) {
  let background = true;
  const handed: Array<string> = [];
  // oxlint-disable-next-line typescript/no-misused-promises -- nothing awaits a listener, so an async one runs as before.
  const server = createServer(async (req, res) => {
    const chunks: Array<Buffer> = [];
    for await (const chunk of req) chunks.push(chunk);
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
      ...(req.method === "POST" && { body: Buffer.concat(chunks) }),
    });
    const response = await serveTools(request, async (name, args): Promise<Answer> => {
      const question = meaning && questionOf(name, args);
      const vector = meaning && question !== undefined ? await meaning.embed(question) : undefined;
      const observed: Array<Observed> = [];
      const answer = callTool(sql, name, args, {
        ...(onCall && { observe: (event: Observed) => observed.push(event) }),
        ...(meaning && vector && { vector, model: meaning.model }),
        actor: `connection:${caller.id}`,
        connection: caller,
        now: Date.now(),
        ...(behind && { background: true }),
        // The site this record's `/mcp` is on, as the Worker gives it, for an approval's link.
        origin: `http://${req.headers.host ?? "127.0.0.1"}`,
      });
      onCall?.({ name, args, observed });
      if (!answer.ok || answer.attach === undefined) return answer;
      const { attach, ...rest } = answer;
      const photo = photos.get(attach.sha256);
      if (!photo) return { ok: false, error: "That photo is gone." };
      const shown = photoImages(photo.mime, photo.bytes);
      if ("error" in shown) return { ok: false, error: shown.error };
      handed.push(attach.sha256);
      return { ...rest, images: shown.images };
    });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  const port = await new Promise<number>(
    (resolve) => void server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
  );
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    background: () => background,
    handed: () => [...handed],
    close: () => server.close(),
  };
}
