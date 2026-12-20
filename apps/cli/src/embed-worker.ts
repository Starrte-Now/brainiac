import { ModelMissing } from "./model.ts";
import type { Embedder } from "./model.ts";
import { open } from "./wasm.ts";

declare const self: Worker;

let model: Promise<Embedder> | undefined;

self.addEventListener(
  "message",
  // oxlint-disable-next-line typescript/no-misused-promises -- nothing awaits a listener, so an async one runs as before.
  async ({ data }: MessageEvent<{ id: number; dir: string; texts: Array<string> }>) => {
    try {
      model ??= open(data.dir);
      self.postMessage({ id: data.id, vectors: await (await model).embed(data.texts) }, []);
    } catch (error) {
      model = undefined;
      const why = error instanceof Error ? error.message : String(error);
      self.postMessage({ id: data.id, error: why, missing: error instanceof ModelMissing }, []);
    }
  },
);
