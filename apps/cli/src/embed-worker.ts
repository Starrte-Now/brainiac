import { ModelMissing } from "./model.ts";
import type { Embedder } from "./model.ts";
import { open } from "./wasm.ts";

declare const self: Worker;

let model: Promise<Embedder> | undefined;

type Request = MessageEvent<{ id: number; dir: string; texts: Array<string>; threads: number }>;

self.addEventListener("message", (event: Request) => void handle(event));

async function handle({ data }: Request) {
  try {
    model ??= open(data.dir, data.threads);
    self.postMessage({ id: data.id, vectors: await (await model).embed(data.texts) }, []);
  } catch (error) {
    model = undefined;
    const why = error instanceof Error ? error.message : String(error);
    self.postMessage({ id: data.id, error: why, missing: error instanceof ModelMissing }, []);
  }
}
