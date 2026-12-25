import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { PGlite } from "@electric-sql/pglite";

import { bundleWorker } from "../../../scripts/bundle-worker.ts";
import { standalone } from "../../../scripts/doctor.ts";
import { Miniflare, Response } from "../../../scripts/miniflare.ts";
import { ocrWorker } from "../../../scripts/ocr-worker.ts";
import { readerWorker } from "../../../scripts/reader-worker.ts";
import { typstWorker } from "../../../scripts/typst-worker.ts";
import { WORKER_FLAGS } from "../flags.ts";
import { servePostgres } from "./postgres.ts";

const ROOT = join(import.meta.dirname, "../../..");
const { port } = standalone;

// Windows runs `vp` through its .cmd, which only a shell does.
execFileSync("vp", ["build"], {
  cwd: join(ROOT, "apps/web"),
  stdio: "inherit",
  shell: process.platform === "win32",
});

const db = new PGlite();
const migrations = join(ROOT, "infra/migrations");
for (const file of readdirSync(migrations).toSorted())
  await db.exec(readFileSync(join(migrations, file), "utf8"));
const postgres = servePostgres(db);
await new Promise<void>((resolve) => void postgres.listen(0, "127.0.0.1", resolve));
const address = postgres.address();
if (!address || typeof address === "string") throw new Error("Postgres is not listening on TCP");
const postgresPort = address.port;

/**
 * A helper Worker (OCR, Typst) with its ASSETS served from its folder by Node. Miniflare backs every Worker's assets
 * with one storage service of the same name, so in one instance only the site's can be real. Both fetch flat names.
 */
const folderAssets = <W extends { assets: { directory: string } }>({ assets, ...worker }: W) => ({
  ...worker,
  serviceBindings: {
    ASSETS: (request: Request) =>
      readFile(join(assets.directory, basename(new URL(request.url).pathname))).then(
        (bytes) => new Response(bytes),
        () => new Response("Not found", { status: 404 }),
      ),
  },
});

const origin = `http://localhost:${port}`;
const { CLERK_PUBLISHABLE_KEY: key, CLERK_SECRET_KEY: secret } = process.env;
const clerk = key?.startsWith("pk_test_") && secret ? { key, secret } : undefined;
const mf = new Miniflare({
  host: "127.0.0.1",
  port,
  workers: [
    {
      name: "worker",
      // Listed rather than given as `script`, which Miniflare scans for imports and a library's computed import()
      // fails.
      modules: [
        {
          type: "ESModule",
          path: "index.js",
          contents: await bundleWorker(join(ROOT, "apps/worker/src/index.ts")),
        },
      ],
      compatibilityDate: "2026-07-30",
      compatibilityFlags: WORKER_FLAGS,
      durableObjects: { BASE: { className: "Base", useSQLite: true } },
      r2Buckets: ["BLOBS"],
      queueProducers: { JOBS: { queueName: "jobs" }, FILE_JOBS: { queueName: "file-jobs" } },
      queueConsumers: {
        jobs: { maxBatchSize: 10, maxBatchTimeout: 0.1 },
        "file-jobs": { maxBatchSize: 2, maxBatchTimeout: 0.1 },
      },
      secretsStoreSecrets: { VAULT_KEY: { store_id: "standalone", secret_name: "vault_key" } },
      // PGlite takes any user and password; Miniflare wants both.
      hyperdrives: { HYPERDRIVE: `postgres://postgres:postgres@127.0.0.1:${postgresPort}/postgres` },
      serviceBindings: { OCR: "ocr", TYPST: "typst", READER: "reader" },
      email: { send_email: [{ name: "EMAIL" }] },
      assets: {
        directory: join(ROOT, "apps/web/dist/client"),
        binding: "ASSETS",
        routerConfig: { has_user_worker: true },
      },
      bindings: {
        STAGE: "standalone",
        SIGNING_SECRET: randomBytes(32).toString("base64url"),
        ...(clerk && { CLERK_PUBLISHABLE_KEY: clerk.key, CLERK_SECRET_KEY: clerk.secret }),
        DEV_SIGN_IN_TOKEN: standalone.token,
        USERCONTENT_ORIGIN: `http://usercontent.localhost:${port}`,
        EMAIL_FROM: "kipi@localhost",
      },
    },
    folderAssets(await ocrWorker()),
    folderAssets(await typstWorker()),
    folderAssets(await readerWorker()),
  ],
});
await mf.ready;
await (
  await mf.getSecretsStoreSecretAPI("VAULT_KEY", "worker")
)().create(randomBytes(32).toString("base64url"));

console.log(`
Kipi (standalone) on ${origin}
  a browser signed in as the fixture student:  vp run dev:sign-in --stage standalone
  an /mcp access token:                         vp run dev:token --stage standalone
  email codes and notices print here; Ctrl-C ends it, and every account and record with it.
`);

const stop = async () => {
  await mf.dispose();
  // Miniflare's connections are gone with it; close() then waits on none.
  await new Promise((resolve) => void postgres.close(resolve));
  await db.close();
};
process.once("SIGINT", () => void stop());
process.once("SIGTERM", () => void stop());
