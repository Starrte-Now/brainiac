import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { bundleWorker } from "./bundle-worker.ts";

const ENGINE = "reader.wasm";
const READER = join(import.meta.dirname, "../apps/reader");

export async function readerWorker() {
  // The bundle imports the engine from beside its source, a path above it that workerd takes no module at.
  const bundle = await bundleWorker(join(READER, "src/index.ts"));
  const contents = bundle.replace(/(["'])[^"']*\/reader\.wasm\1/, JSON.stringify(ENGINE));
  return {
    name: "reader",
    modules: [
      { type: "ESModule" as const, path: "index.js", contents },
      {
        type: "CompiledWasm" as const,
        path: ENGINE,
        contents: await readFile(join(READER, "engine/reader.wasm")),
      },
    ],
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    assets: { directory: join(READER, "assets"), binding: "ASSETS" },
  };
}
