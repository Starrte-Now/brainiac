// The laptop's model (model.ts) as Bun runs it. ONNX Runtime's WebAssembly binary is a file import, so
// `bun build --compile` carries it inside the binary: one file for every platform, and nothing to download besides
// the model.
import { readFileSync } from "node:fs";

import path from "onnxruntime-web/ort-wasm-simd-threaded.wasm" with { type: "file" };

import { openModel } from "./model.ts";
import type { Embedder } from "./model.ts";

/**
 * The model in `dir` (`openModel`), with the files it read collected at once: ONNX Runtime has copied them into its
 * own memory, and left to the collector they hold some 300 MB more for a while.
 */
export async function open(dir: string): Promise<Embedder> {
  const model = await openModel(dir, readFileSync(path));
  Bun.gc(true);
  return model;
}
