import { type } from "arktype";
import { recordStub } from "./record.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parseNote, patch, verifyOps } from "@kipi/core";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { bundleWorker } from "../../../scripts/bundle-worker.ts";
import { Miniflare } from "../../../scripts/miniflare.ts";

const SITE = "https://kipi.test";
const FIXTURE = join(import.meta.dirname, "../../../fixtures/nadia");
const ROLE = readFileSync(join(FIXTURE, "facts/roles/acme-intern-2025.md"), "utf8");
const BSC = readFileSync(join(FIXTURE, "facts/education/bsc-northvale.md"), "utf8");
const NOW = Date.UTC(2026, 10, 15);

let mf: Miniflare;
beforeAll(async () => {
  mf = new Miniflare({
    modules: true,
    script: await bundleWorker(join(import.meta.dirname, "harness.ts")),
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    durableObjects: { BASE: { className: "TestBase", useSQLite: true } },
    queueProducers: { JOBS: { queueName: "jobs" } },
  });
});
afterAll(() => mf.dispose());

async function record(name: string) {
  const stub = await recordStub(mf);
  return stub(name);
}

function person(user: string) {
  const post = (path: string, body: unknown, proved = false) =>
    mf.dispatchFetch(`${SITE}${path}`, {
      method: "POST",
      headers: {
        cookie: `user=${user}${proved ? "; proof=1" : ""}`,
        origin: SITE,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  const start = async (noteIds: ReadonlyArray<string>) => {
    const { nonce } = type({ nonce: "string" }).assert(await (await post("/api/review", { noteIds })).json());
    return nonce;
  };
  const open = async (noteIds: ReadonlyArray<string>) => {
    const nonce = await start(noteIds);
    expect(await (await post("/api/review/open", { nonce }, true)).json()).toEqual({ review: nonce });
    return nonce;
  };
  return { post, start, open };
}

const verified = (raw: string, rev: number) => patch(raw, verifyOps(parseNote(raw).data, null, rev, NOW));

describe("review mode", () => {
  it("rejects a nested array even when it stringifies to a note id", async () => {
    const { post } = person("invalid-review");
    expect((await post("/api/review", { noteIds: [["01M7AAAAAAAAAAAAAAAAAAAAAA"]] })).status).toBe(400);
  });

  it("one passkey check lets Correct verify, and undo, each note it was opened over", async () => {
    const base = await record("correct");
    const [role = ""] = await base.seed([
      { path: "facts/roles/acme-intern-2025.md", raw: ROLE, class: "normal" },
    ]);
    const { post, open } = person("correct");
    const plain = await post(`/api/notes/${role}`, { raw: verified(ROLE, 1), baseRev: 1 });
    expect(plain.status).toBe(409);
    expect(await plain.json()).toMatchObject({ needsApproval: true });

    const review = await open([role]);
    const correct = await post(`/api/notes/${role}`, { raw: verified(ROLE, 1), baseRev: 1, review });
    expect(await correct.json()).toEqual({ rev: 2 });
    expect(await base.actorOf(role)).toBe("human");
    const undo = await post(`/api/notes/${role}`, { raw: ROLE, baseRev: 2, review });
    expect(await undo.json()).toEqual({ rev: 3 });
  });

  it("a session never reaches past its items, and is only the person's own", async () => {
    const base = await record("scoped");
    const [role = "", bsc = ""] = await base.seed([
      { path: "facts/roles/acme-intern-2025.md", raw: ROLE, class: "normal" },
      { path: "facts/education/bsc-northvale.md", raw: BSC, class: "normal" },
    ]);
    const { post, open } = person("scoped");
    const review = await open([role]);
    const beyond = await post(`/api/notes/${bsc}`, { raw: verified(BSC, 1), baseRev: 1, review });
    expect(beyond.status).toBe(409);
    expect(await beyond.json()).toMatchObject({
      needsApproval: true,
      error: expect.stringContaining("review session"),
    });
    expect(await base.rev(bsc)).toBe(1);

    const other = person("other");
    expect(
      (await other.post(`/api/notes/${role}`, { raw: verified(ROLE, 1), baseRev: 1, review })).status,
    ).not.toBe(200);
    expect(await base.rev(role)).toBe(1);
  });

  it("opens only with the person's passkey check, for a nonce their own record gave, once", async () => {
    const base = await record("signer");
    const [role = ""] = await base.seed([
      { path: "facts/roles/acme-intern-2025.md", raw: ROLE, class: "normal" },
    ]);
    const { post, start } = person("signer");
    const nonce = await start([role]);
    const unproved = await post("/api/review/open", { nonce });
    expect(unproved.status).toBe(403);
    expect(await unproved.json()).toMatchObject({ needsPasskey: true });
    expect(
      (await post(`/api/notes/${role}`, { raw: verified(ROLE, 1), baseRev: 1, review: nonce })).status,
    ).toBe(409);
    expect((await person("other").post("/api/review/open", { nonce }, true)).status).toBe(403);
    expect((await post("/api/review/open", { nonce: "not-the-nonce" }, true)).status).toBe(403);
    expect((await post("/api/review/open", { nonce }, true)).status).toBe(200);
    expect((await post("/api/review/open", { nonce }, true)).status).toBe(403);
    expect((await post("/api/review", { noteIds: ["not an id"] })).status).toBe(400);
  });
});
