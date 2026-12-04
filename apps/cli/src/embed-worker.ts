// The laptop's model in a worker of its own (offline-model.ts `inWorker`): embedding a chunk takes a second or so of
// WebAssembly, and on the daemon's thread that would hold up sync.
import type { Embedder } from "./model.ts";
import { open } from "./wasm.ts";

declare const self: Worker;

let model: Promise<Embedder> | undefined;

self.addEventListener(
  "message",
  async ({ data }: MessageEvent<{ id: number; dir: string; texts: string[] }>) => {
    try {
      model ??= open(data.dir);
      self.postMessage({ id: data.id, vectors: await (await model).embed(data.texts) }, []);
    } catch (error) {
      model = undefined;
      self.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) }, []);
    }
  },
);
