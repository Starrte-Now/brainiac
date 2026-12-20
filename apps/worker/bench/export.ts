// `node apps/worker/bench/export.ts [--files 60] [--mb 4] [--notes 400]`: a large fictional record exported in
// workerd through Miniflare, with the real Base DO, site routes and R2 (test/harness.ts), while the person keeps
// editing. Prints how long the build took, the round trip of each edit made during it (what a foreground sync
// write waits for), and the workerd process's resident memory before and at its peak. docs/operations/03_exports.md
// records a run.
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";

import { newExportKey } from "@kipi/base";

import { bundleWorker } from "../../../scripts/bundle-worker.ts";
import { Miniflare } from "../../../scripts/miniflare.ts";
import type { TestBase } from "../test/harness.ts";

const { values } = parseArgs({
  options: {
    files: { type: "string", default: "60" },
    mb: { type: "string", default: "4" },
    notes: { type: "string", default: "400" },
  },
});
const FILES = Number(values.files);
const MB = Number(values.mb);
const NOTES = Number(values.notes);
const SITE = "https://kipi.test";
const USER = "bench";

const mf = new Miniflare({
  modules: true,
  script: await bundleWorker(new URL("../test/harness.ts", import.meta.url).pathname),
  compatibilityDate: "2026-07-30",
  compatibilityFlags: ["nodejs_compat"],
  durableObjects: { BASE: { className: "TestBase", useSQLite: true } },
  r2Buckets: ["BLOBS"],
  secretsStoreSecrets: { VAULT_KEY: { store_id: "test", secret_name: "vault_key" } },
  queueProducers: { JOBS: { queueName: "jobs" } },
});
const vaultKey = await mf.getSecretsStoreSecretAPI("VAULT_KEY");
await vaultKey().create("a stage's vault key");
const namespace = await mf.getDurableObjectNamespace("BASE");
const base = () => namespace.get(namespace.idFromName(USER)) as unknown as DurableObjectStub<TestBase>;

/** Resident memory of every workerd process, in MB: the record runs in one of them. */
const rss = () => {
  const out = execFileSync("ps", ["-C", "workerd", "-o", "rss="], { encoding: "utf8" });
  return out
    .split("\n")
    .filter(Boolean)
    .reduce((sum, kb) => sum + Number(kb) / 1024, 0);
};

const note = (i: number) =>
  `---\nid: 01M7${String(i).padStart(22, "0")}\ntype: Note\ntitle: Bench note ${i}\n---\n\n${"A line of a fictional note. ".repeat(40)}\n`;
// In batches of 20: a change to more notes needs a signature.
for (let from = 0; from < NOTES; from += 20) {
  for (let i = from; i < Math.min(NOTES, from + 20); i++) {
    const made = await base().mutate(
      { op: "create", path: `bench/note-${i}.md`, raw: note(i), class: "normal" },
      { actor: "human" },
    );
    if (made.status !== "applied") throw new Error(made.status);
  }
}
for (let i = 0; i < FILES; i++) {
  const bytes = new Uint8Array(MB * 1024 * 1024).map((_, j) => (j * (i + 3)) % 251);
  const res = await mf.dispatchFetch(`${SITE}/api/files`, {
    method: "POST",
    headers: { cookie: `user=${USER}`, origin: SITE, "content-type": "image/jpeg" },
    body: bytes,
  });
  if (res.status !== 200) throw new Error(await res.text());
}
// The largest upload the site takes, once.
const largest = await mf.dispatchFetch(`${SITE}/api/files`, {
  method: "POST",
  headers: { cookie: `user=${USER}`, origin: SITE, "content-type": "image/jpeg" },
  body: new Uint8Array(25 * 1024 * 1024).map((_, j) => j % 253),
});
if (largest.status !== 200) throw new Error(await largest.text());

console.error(`seeded ${NOTES} notes and ${FILES + 1} files`);
const key = await newExportKey();
const post = (body: object, cookie = "") =>
  mf.dispatchFetch(`${SITE}/api/export`, {
    method: "POST",
    headers: { cookie: `user=${USER}${cookie}`, origin: SITE, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const { challenge } = (await (await post({ recipient: key.recipient })).json()) as { challenge: string };
const started = await post({ recipient: key.recipient, challenge }, "; proof=1");
if (started.status !== 200) throw new Error(await started.text());

const notes = await base().notes({ actor: "human" });
if (!Array.isArray(notes)) throw new Error("no notes");
const before = rss();
let peak = before;
const edits: Array<number> = [];
const run = { building: true };
// Edits go through the site's route, as a tab's save does: the record serves them between the build's awaits.
// (Miniflare's RPC proxy from Node runs one call at a time, so an edit over RPC would wait for the build's call.)
const revs = new Map(notes.map((n) => [n.id, n.rev]));
const editing = (async () => {
  let i = 0;
  while (run.building) {
    const target = notes[i++ % notes.length];
    if (!target) break;
    const at = performance.now();
    const res = await mf.dispatchFetch(`${SITE}/api/notes/${target.id}`, {
      method: "POST",
      headers: { cookie: `user=${USER}`, origin: SITE, "content-type": "application/json" },
      body: JSON.stringify({
        raw: `${note(i)}\nEdit ${i}.\n`.replace(/^---\nid: \S+/, `---\nid: ${target.id}`),
        baseRev: revs.get(target.id),
      }),
    });
    const body = (await res.json()) as { rev?: number; error?: string };
    if (res.status !== 200 || body.rev === undefined) throw new Error(JSON.stringify(body));
    revs.set(target.id, body.rev);
    edits.push(performance.now() - at);
    peak = Math.max(peak, rss());
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
  }
})();
console.error("building");
// The record's own alarm builds it, as in production: no call from here waits on it. (Miniflare runs one call from
// Node at a time, so a build started over RPC would hold up every edit sent meanwhile.)
const t0 = performance.now();
await base().runNextAlarm();
let buildMs = 0;
for (;;) {
  await new Promise((resolve) => {
    setTimeout(resolve, 100);
  });
  const now = (await (
    await mf.dispatchFetch(`${SITE}/api/export`, { headers: { cookie: `user=${USER}`, origin: SITE } })
  ).json()) as { current: { status: string } };
  if (now.current.status !== "building") {
    buildMs = performance.now() - t0;
    break;
  }
}
run.building = false;
await editing;
peak = Math.max(peak, rss());

const state = (await (
  await mf.dispatchFetch(`${SITE}/api/export`, { headers: { cookie: `user=${USER}`, origin: SITE } })
).json()) as { current: { status: string; archiveBytes: number; error: string | null } };
const sorted = edits.toSorted((a, b) => a - b);
const pct = (p: number) =>
  sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))]?.toFixed(1);
console.log(
  JSON.stringify(
    {
      record: { notes: NOTES, files: FILES + 1, fileMB: FILES * MB + 25 },
      export: {
        status: state.current.status,
        error: state.current.error,
        archiveMB: (state.current.archiveBytes / 1024 / 1024).toFixed(1),
      },
      buildSeconds: (buildMs / 1000).toFixed(1),
      editsDuringBuild: {
        count: edits.length,
        p50ms: pct(50),
        p95ms: pct(95),
        maxms: sorted.at(-1)?.toFixed(1),
      },
      workerdRssMB: { before: before.toFixed(0), peak: peak.toFixed(0), rise: (peak - before).toFixed(0) },
    },
    null,
    2,
  ),
);
await mf.dispose();
