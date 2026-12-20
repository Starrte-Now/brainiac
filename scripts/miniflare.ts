import * as S from "effect/Schema";
import { mkdtempSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

import { Miniflare as BaseMiniflare } from "miniflare";
import type { MiniflareOptions } from "miniflare";

export { Response, type MiniflareOptions } from "miniflare";

const MINIFLARE_TMP = /^miniflare-[0-9a-f]{32}$/;

const persistKeys = new Map<string, string>([
  ["cache", "cachePersist"],
  ["d1", "d1Persist"],
  ["do", "durableObjectsPersist"],
  ["kv", "kvPersist"],
  ["r2", "r2Persist"],
  ["workflows", "workflowsPersist"],
  ["secrets-store", "secretsStorePersist"],
  ["images", "imagesPersist"],
  ["stream", "streamPersist"],
  ["hello-world", "helloWorldPersist"],
]);

// Miniflare publishes its options through Zod 3 but only installs Zod as a dev dependency.
const rootOption = S.decodeUnknownSync(S.Struct({ defaultPersistRoot: S.optional(S.String) }));
const persistOption = S.optional(S.Union([S.String, S.Boolean]));
const pluginOptions = S.decodeUnknownSync(
  S.Struct(Object.fromEntries([...persistKeys.values()].map((key) => [key, persistOption] as const))),
);

/** Miniflare's own `/tmp/miniflare-*` directory, where plugins like `email` still write outside `defaultPersistRoot`. */
function internalTmpPath(mf: BaseMiniflare, options: ReturnType<typeof pluginOptions>): string | undefined {
  const root = resolve(tmpdir());
  for (const [plugin, persistPath] of mf.unsafeGetPersistPaths()) {
    const optionKey = persistKeys.get(plugin);
    if (!optionKey) continue;
    const configured = options[optionKey];
    // Only plugins with no custom persistence path resolve to Miniflare's internal `#tmpPath/<plugin>`.
    if (configured !== undefined && configured !== false) continue;
    const dir = dirname(resolve(persistPath));
    if (dirname(dir) === root && MINIFLARE_TMP.test(basename(dir))) return dir;
  }
  return undefined;
}

/**
 * Miniflare's `dispose()` removes its exit hook and then deletes its internal `#tmpPath` fire-and-forget,
 * so Vitest workers and short-lived scripts exit before `rm` finishes and leave `/tmp/miniflare-*` behind.
 * Giving each instance a `defaultPersistRoot` we own keeps standard plugin state out of `#tmpPath`, and
 * `dispose()` awaits removal of both our persist root and Miniflare's internal `#tmpPath` (used by `email`).
 */
export class Miniflare extends BaseMiniflare {
  readonly persistRoot: string;
  readonly #ownedRoot: string | undefined;
  readonly #internalTmp: string | undefined;
  readonly #onExit: () => void;

  constructor(options: MiniflareOptions) {
    const { defaultPersistRoot } = rootOption(options);
    const persistRoot = defaultPersistRoot ?? mkdtempSync(join(tmpdir(), "kipi-mf-"));
    const ownedRoot = defaultPersistRoot === undefined ? persistRoot : undefined;
    const cleanupDirs: Array<string> = ownedRoot ? [ownedRoot] : [];
    const onExit = () => {
      for (const dir of cleanupDirs) {
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {}
      }
    };
    if (ownedRoot) process.once("exit", onExit);
    super(ownedRoot ? { ...options, defaultPersistRoot: ownedRoot } : options);
    const internalTmp = internalTmpPath(this, pluginOptions(options));
    if (internalTmp) {
      cleanupDirs.push(internalTmp);
      if (!ownedRoot) process.once("exit", onExit);
    }
    this.persistRoot = persistRoot;
    this.#ownedRoot = ownedRoot;
    this.#internalTmp = internalTmp;
    this.#onExit = onExit;
  }

  override setOptions(options: MiniflareOptions): Promise<void> {
    const { defaultPersistRoot } = rootOption(options);
    return super.setOptions(
      this.#ownedRoot && defaultPersistRoot === undefined
        ? { ...options, defaultPersistRoot: this.#ownedRoot }
        : options,
    );
  }

  override async dispose(): Promise<void> {
    try {
      await super.dispose();
    } finally {
      const dirs = [this.#ownedRoot, this.#internalTmp].filter((dir): dir is string => dir !== undefined);
      await Promise.all(
        dirs.map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
      );
      if (dirs.length > 0) process.off("exit", this.#onExit);
    }
  }
}
