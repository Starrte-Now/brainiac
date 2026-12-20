import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

import { bundleWorker } from "./bundle-worker.ts";

const WASM = "tesseract-wasm/tesseract-core.wasm";
const OCR = join(import.meta.dirname, "../apps/ocr");

export async function ocrWorker() {
  const require = createRequire(join(OCR, "package.json"));
  return {
    name: "ocr",
    modules: [
      {
        type: "ESModule" as const,
        path: "index.js",
        contents: await bundleWorker(join(OCR, "src/index.ts")),
      },
      { type: "CompiledWasm" as const, path: WASM, contents: await readFile(require.resolve(WASM)) },
    ],
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    assets: { directory: join(OCR, "models"), binding: "ASSETS" },
    images: { binding: "IMAGES" },
  };
}
