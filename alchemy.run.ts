import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Neon from "@alchemy.run/neon";
import * as Alchemy from "alchemy";
import * as Command from "alchemy/Command";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

import { WORKER_FLAGS } from "./apps/worker/flags.ts";
import { DIGEST_CRON, SWEEP_CRON, VAULT_SWEEP_CRON } from "./apps/worker/src/crons.ts";
import { name } from "./infra/names.ts";
import { refusal } from "./infra/stage.ts";

const stageMayRun = Layer.effectDiscard(
  Effect.gen(function* () {
    const { stage } = yield* Alchemy.Stack;
    const doppler = yield* Config.String("DOPPLER_CONFIG").pipe(Config.withDefault("(none)"));
    const ci = (yield* Config.String("GITHUB_ACTIONS").pipe(Config.withDefault(""))) === "true";
    const refused = refusal({ stage, doppler, ci });
    if (refused) return yield* Effect.die(new Error(refused));
  }).pipe(Effect.orDie),
);

export default Alchemy.Stack(
  "kipi",
  {
    providers: Neon.providers().pipe(
      Layer.provideMerge(Cloudflare.providers()),
      Layer.provideMerge(stageMayRun),
    ),
    state: Cloudflare.state({ workerName: "kipi-state" }),
  },
  Effect.gen(function* () {
    const { stage } = yield* Alchemy.Stack;
    const { dev } = yield* Alchemy.AlchemyContext;
    const prod = stage === "prod";

    const projectId = yield* Config.String("NEON_PROJECT_ID");

    const stack = Effect.gen(function* () {
      const blobs = yield* Cloudflare.R2.Bucket("blobs", { name: name(stage, "blobs"), forceDestroy: !prod });
      const jobs = yield* Cloudflare.Queues.Queue("jobs", { name: name(stage, "jobs") });
      // Reading files and asking other sites have a line of their own, so a pile of scans never holds up anyone's search.
      const fileJobs = yield* Cloudflare.Queues.Queue("file-jobs", { name: name(stage, "file-jobs") });

      const db = yield* Neon.Branch("db", {
        project: { projectId },
        name: stage,
        migrations: "infra/migrations",
      });
      const hyperdrive = yield* Cloudflare.Hyperdrive.Connection("hyperdrive", {
        name: name(stage, "hyperdrive"),
        origin: db.origin,
        caching: { disabled: true },
      });

      const authSecret = yield* Alchemy.makeRandom("auth-secret");
      const optional = Effect.fn(function* (key: string) {
        return Option.getOrUndefined(yield* Config.option(Config.String(key))) || undefined;
      });
      const devPort = Number((yield* optional("KIPI_PORT")) ?? 1337);
      const secretIf = Effect.fn(function* (key: string) {
        const value = yield* optional(key);
        return value ? { [key]: Redacted.make(value) } : {};
      });
      const secrets = yield* Cloudflare.SecretsStore.Store("secrets");
      const vaultKey = Effect.fn(function* (generation: number) {
        const id = generation === 1 ? "" : `-${generation}`;
        return yield* Cloudflare.SecretsStore.Secret(`vault-key${id}`, {
          store: secrets,
          name: `kipi_vault_key_${stage.replaceAll(/\W/g, "_")}${generation === 1 ? "" : `__g${generation}`}`,
          value: yield* Alchemy.makeRandom(`vault-key-value${id}`),
        });
      });
      const generation = Number((yield* optional("VAULT_KEY_GENERATION")) ?? 1);
      const previousGeneration = yield* optional("VAULT_KEY_PREVIOUS");
      if (
        !Number.isInteger(generation) ||
        generation < 1 ||
        (previousGeneration !== undefined && Number(previousGeneration) !== generation - 1)
      )
        return yield* Effect.die(
          new Error(
            `VAULT_KEY_GENERATION=${generation} with VAULT_KEY_PREVIOUS=${previousGeneration ?? "(unset)"}: ` +
              "the generation is a whole number from 1, and the previous one, while set, is the one before it.",
          ),
        );
      const previousKey =
        previousGeneration === undefined
          ? undefined
          : yield* vaultKey(generation - 1).pipe(Alchemy.RemovalPolicy.retain(prod));

      const clerkKey = yield* optional("CLERK_PUBLISHABLE_KEY");
      if (prod ? !clerkKey?.startsWith("pk_live_") : clerkKey?.startsWith("pk_live_")) {
        return yield* Effect.die(
          new Error(
            prod
              ? "Prod needs a production Clerk instance: set CLERK_PUBLISHABLE_KEY (pk_live_) and CLERK_SECRET_KEY in Doppler prd."
              : `Stage ${stage} can't use a production Clerk key.`,
          ),
        );
      }
      const emailFrom = yield* optional("EMAIL_FROM");
      const email = emailFrom
        ? {
            EMAIL: yield* Cloudflare.Email.SendEmail("EMAIL", { allowedSenderAddresses: [emailFrom] }),
            EMAIL_FROM: emailFrom,
          }
        : {};

      const domain = yield* optional("DOMAIN");
      const askPassages = yield* optional("ASK_PASSAGES");
      const usercontent = domain ? `usercontent.${domain}` : undefined;
      const usercontentOrigin = usercontent
        ? `https://${usercontent}`
        : dev
          ? `http://usercontent.localhost:${devPort}`
          : undefined;

      const web = yield* Command.Build("web", {
        command: "vp build",
        cwd: "apps/web",
        outdir: "dist/client",
      });

      const ocr = yield* Cloudflare.Worker("ocr", {
        name: name(stage, "ocr"),
        main: "apps/ocr/src/index.ts",
        assets: { directory: "apps/ocr/models" },
        compatibility: { flags: ["nodejs_compat"] },
        workersDev: false,
        limits: { cpuMs: 60_000 },
        env: { IMAGES: Cloudflare.Images.Images() },
        dev: { port: devPort + 1 },
      });

      const typst = yield* Cloudflare.Worker("typst", {
        name: name(stage, "typst"),
        main: "apps/typst/src/index.ts",
        assets: { directory: "apps/typst/fonts" },
        compatibility: { flags: ["nodejs_compat"] },
        workersDev: false,
        limits: { cpuMs: 30_000 },
        dev: { port: devPort + 2 },
      });

      const reader = yield* Cloudflare.Worker("reader", {
        name: name(stage, "reader"),
        main: "apps/reader/src/index.ts",
        assets: { directory: "apps/reader/assets" },
        compatibility: { flags: ["nodejs_compat"] },
        workersDev: false,
        limits: { cpuMs: 30_000 },
        dev: { port: devPort + 3 },
      });

      const worker = yield* Cloudflare.Worker("worker", {
        name: name(stage, "worker"),
        ...(domain && usercontent && { domain: { name: domain, aliases: [usercontent] } }),
        main: "apps/worker/src/index.ts",
        dev: { port: devPort, strictPort: true },
        // The build's output hash is set whenever it memoizes, which it does by default.
        assets: { directory: web.outdir, hash: web.hash.output.as<string>() },
        compatibility: { flags: WORKER_FLAGS },
        crons: [DIGEST_CRON, SWEEP_CRON, ...(previousKey ? [VAULT_SWEEP_CRON] : [])],
        env: {
          BASE: Cloudflare.DurableObject("Base"),
          BLOBS: blobs,
          AI: Cloudflare.Workers.AI(),
          BROWSER: Cloudflare.Workers.Browser(),
          OCR: ocr,
          TYPST: typst,
          READER: reader,
          VAULT_KEY: yield* vaultKey(generation),
          ...(previousKey && { VAULT_KEY_PREVIOUS: previousKey }),
          JOBS: jobs,
          FILE_JOBS: fileJobs,
          HYPERDRIVE: hyperdrive,
          SIGNING_SECRET: authSecret,
          STAGE: stage,
          ...(askPassages && { ASK_PASSAGES: askPassages }),
          ...(usercontentOrigin && { USERCONTENT_ORIGIN: usercontentOrigin }),
          ...(domain && { SITE_ORIGIN: `https://${domain}` }),
          ...(!prod && (yield* secretIf("DEV_SIGN_IN_TOKEN"))),
          ...(yield* secretIf("CLERK_PUBLISHABLE_KEY")),
          ...(yield* secretIf("CLERK_SECRET_KEY")),
          ...(yield* secretIf("CLERK_JWT_KEY")),
          ...(yield* secretIf("CLERK_PORTAL_OFF")),
          ...(yield* secretIf("GITHUB_APP_SLUG")),
          ...(yield* secretIf("GITHUB_APP_CLIENT_ID")),
          ...(yield* secretIf("GITHUB_APP_CLIENT_SECRET")),
          ...(yield* secretIf("GITHUB_APP_PRIVATE_KEY")),
          ...(yield* secretIf("GITHUB_APP_WEBHOOK_SECRET")),
          ...(yield* secretIf("ORCID_CLIENT_ID")),
          ...(yield* secretIf("ORCID_CLIENT_SECRET")),
          ...(yield* secretIf("TREG_TOKEN")),
          ...(yield* secretIf("POLAR_ACCESS_TOKEN")),
          ...(yield* secretIf("POLAR_WEBHOOK_SECRET")),
          ...(yield* secretIf("POLAR_PRODUCT_ID")),
          USAGE: yield* Cloudflare.AnalyticsEngine.Dataset("usage", { dataset: name(stage, "usage") }),
          SEARCH: yield* Cloudflare.AnalyticsEngine.Dataset("search", { dataset: name(stage, "search") }),
          ...email,
        },
      });
      yield* Cloudflare.Queues.Consumer("jobs-consumer", {
        queueId: jobs.queueId,
        scriptName: worker.workerName,
        settings: { batchSize: 10, maxWaitTimeMs: 100 },
      });
      // Two are read at a time, so a larger batch would only leave files waiting on each other.
      yield* Cloudflare.Queues.Consumer("file-jobs-consumer", {
        queueId: fileJobs.queueId,
        scriptName: worker.workerName,
        settings: { batchSize: 2, maxWaitTimeMs: 100 },
      });
      const siteDomain = yield* optional("SITE_DOMAIN");
      const marketing = yield* Command.Build("marketing-pages", {
        command: "npx astro build",
        cwd: "apps/marketing",
        outdir: "dist",
        env: { PUBLIC_APP_ORIGIN: domain ? `https://${domain}` : worker.url.as<string>() },
      });
      const site = yield* Cloudflare.Worker("marketing", {
        name: name(stage, "marketing"),
        ...(siteDomain && { domain: siteDomain }),
        dev: { port: devPort + 3 },
        assets: { directory: marketing.outdir, hash: marketing.hash.output.as<string>() },
      });

      return { url: worker.url, site: site.url };
    });

    return yield* stack.pipe(Alchemy.RemovalPolicy.protect(prod));
  }),
);
