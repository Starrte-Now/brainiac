import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { Miniflare } from "./miniflare.ts";
import type { MiniflareOptions } from "./miniflare.ts";

const COUNTER_SCRIPT = `
import { DurableObject } from "cloudflare:workers";
export class Counter extends DurableObject {
  fetch() {
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS hits (id INTEGER PRIMARY KEY)");
    this.ctx.storage.sql.exec("INSERT INTO hits DEFAULT VALUES");
    const count = this.ctx.storage.sql.exec("SELECT COUNT(*) AS n FROM hits").one().n;
    return Response.json({ count });
  }
}
export default { fetch() { return new Response("ok"); } };
`;

const counterOptions = (extra: Partial<MiniflareOptions> = {}): MiniflareOptions => ({
  modules: true,
  script: COUNTER_SCRIPT,
  compatibilityDate: "2026-07-30",
  durableObjects: { COUNTER: { className: "Counter", useSQLite: true } },
  ...extra,
});

async function bump(mf: Miniflare, name: string): Promise<number> {
  const ns = await mf.getDurableObjectNamespace("COUNTER");
  const res = await ns.get(ns.idFromName(name)).fetch("http://counter/");
  const body = await res.json();
  if (!body || typeof body !== "object" || !("count" in body) || typeof body.count !== "number")
    throw new Error("Counter returned no count");
  return body.count;
}

describe("Miniflare wrapper", () => {
  it("writes DO state under its own persist root and removes it before dispose() resolves", async () => {
    const mf = new Miniflare(counterOptions());
    const root = mf.persistRoot;
    try {
      expect(await bump(mf, "one")).toBe(1);
      expect(existsSync(join(root, "do"))).toBe(true);
    } finally {
      await mf.dispose();
    }
    expect(existsSync(root)).toBe(false);
  });

  it("removes Miniflare's internal tmp directory used by the email binding without touching custom plugin persist dirs", async () => {
    const callerDir = join(tmpdir(), `miniflare-${randomBytes(16).toString("hex")}`);
    mkdirSync(callerDir, { recursive: true });
    const marker = join(callerDir, "keep");
    writeFileSync(marker, "caller-owned");
    try {
      const mf = new Miniflare(
        counterOptions({
          cachePersist: join(callerDir, "cache"),
          email: { send_email: [{ name: "EMAIL" }] },
        }),
      );
      const root = mf.persistRoot;
      const d1Path = mf.unsafeGetPersistPaths().get("d1");
      expect(d1Path).toBeDefined();
      const internalTmp = dirname(resolve(d1Path!));
      try {
        await mf.ready;
        const emailDir = join(internalTmp, "email");
        expect(existsSync(emailDir)).toBe(true);
        for (let i = 0; i < 50; i++) writeFileSync(join(emailDir, `msg-${i}.eml`), "x".repeat(4096));
      } finally {
        await mf.dispose();
      }
      expect(existsSync(root)).toBe(false);
      expect(existsSync(internalTmp)).toBe(false);
      expect(existsSync(marker)).toBe(true);
    } finally {
      await rm(callerDir, { recursive: true, force: true });
    }
  });

  it("keeps the same persist root across setOptions() so DO state survives option updates", async () => {
    const mf = new Miniflare(counterOptions());
    const root = mf.persistRoot;
    try {
      expect(await bump(mf, "persist")).toBe(1);
      await mf.setOptions(counterOptions({ bindings: { GENERATION: "2" } }));
      expect(await bump(mf, "persist")).toBe(2);
    } finally {
      await mf.dispose();
    }
    expect(existsSync(root)).toBe(false);
  });

  it("does not delete a caller-supplied defaultPersistRoot on dispose()", async () => {
    const root = mkdtempSync(join(tmpdir(), "kipi-mf-explicit-"));
    try {
      const mf = new Miniflare(counterOptions({ defaultPersistRoot: root }));
      try {
        expect(await bump(mf, "caller")).toBe(1);
      } finally {
        await mf.dispose();
      }
      expect(existsSync(join(root, "do"))).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
