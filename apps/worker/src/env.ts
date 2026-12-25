import type { Base, JobMessage } from "./base.ts";
import type { Typst } from "./drafts.ts";
import type { Ocr, Reader } from "./jobs.ts";

export interface Env {
  ASSETS: Fetcher;
  AI?: Ai;
  OCR: Ocr;
  TYPST?: Typst;
  READER?: Reader;
  BASE: DurableObjectNamespace<Base>;
  BLOBS: R2Bucket;
  VAULT_KEY: SecretsStoreSecret;
  VAULT_KEY_PREVIOUS?: SecretsStoreSecret;
  JOBS: Queue<JobMessage>;
  /** Slow jobs, in a line of their own: a file or another site takes seconds, and every record shares these. Without it, `JOBS`. */
  FILE_JOBS?: Queue<JobMessage>;
  HYPERDRIVE: Hyperdrive;
  CLERK_PUBLISHABLE_KEY?: string;
  CLERK_SECRET_KEY?: string;
  CLERK_JWT_KEY?: string;
  CLERK_PORTAL_OFF?: string;
  SIGNING_SECRET: string;
  GITHUB_APP_SLUG?: string;
  GITHUB_APP_CLIENT_ID?: string;
  GITHUB_APP_CLIENT_SECRET?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  GITHUB_APP_WEBHOOK_SECRET?: string;
  ORCID_CLIENT_ID?: string;
  ORCID_CLIENT_SECRET?: string;
  TREG_TOKEN?: string;
  POLAR_ACCESS_TOKEN?: string;
  POLAR_WEBHOOK_SECRET?: string;
  POLAR_PRODUCT_ID?: string;
  USAGE?: AnalyticsEngineDataset;
  SEARCH?: AnalyticsEngineDataset;
  BROWSER?: BrowserRun;
  EMAIL?: SendEmail;
  EMAIL_FROM?: string;
  SITE_ORIGIN?: string;
  STAGE: string;
  /** "off" answers `ask` with whole notes, as before passages. */
  ASK_PASSAGES?: string;
  USERCONTENT_ORIGIN?: string;
  DEV_SIGN_IN_TOKEN?: string;
}

export const asksPassages = (env: Pick<Env, "ASK_PASSAGES">): boolean => env.ASK_PASSAGES !== "off";
