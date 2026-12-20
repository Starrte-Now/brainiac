import { download, downloaded, MODEL_FILES, ModelMissing, ModelUnsupported } from "./model.ts";
import type { Embedder } from "./model.ts";

const MB = Math.round(MODEL_FILES.reduce((total, file) => total + file.size, 0) / 1e6);

type Reply = {
  readonly id: number;
  readonly vectors?: Array<Array<number>>;
  readonly error?: string;
  readonly missing?: boolean;
};

export function inWorker(
  dir: string,
  { fetch, idleMs, enabled = () => true }: { fetch: boolean; idleMs: number; enabled?: () => boolean },
): Embedder & { prepare(): Promise<boolean> } {
  let worker: Worker | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let next = 0;
  let fetching: Promise<void> | undefined;
  const waiting = new Map<
    number,
    { resolve: (vectors: Array<Array<number>>) => void; reject: (error: Error) => void }
  >();
  const fail = (started: Worker, why: string) => {
    if (worker !== started) return;
    worker = undefined;
    clearTimeout(idle);
    for (const { reject } of waiting.values()) reject(new Error(`the model's worker stopped: ${why}`));
    waiting.clear();
  };
  const start = () => {
    const started = new Worker(new URL("./embed-worker.ts", import.meta.url).href);
    started.addEventListener("error", (event) => fail(started, event.message));
    started.addEventListener("close", () => fail(started, "it exited"));
    started.addEventListener("message", ({ data }: MessageEvent<Reply>) => {
      if (worker !== started) return;
      const request = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.vectors) request?.resolve(data.vectors);
      else {
        const ErrorType = data.missing
          ? ModelMissing
          : data.error?.includes("WebAssembly SIMD is not supported")
            ? ModelUnsupported
            : Error;
        request?.reject(new ErrorType(data.error));
      }
      if (waiting.size > 0) return;
      idle = setTimeout(() => {
        if (worker === started) worker = undefined;
        started.terminate();
      }, idleMs);
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- older timers lack unref
      idle.unref?.();
    });
    started.unref();
    return started;
  };
  const prepare = async () => {
    if (!enabled()) return false;
    if (downloaded(dir)) return true;
    if (!fetch) return false;
    fetching ??= (async () => {
      console.log(`kipi: downloading the offline search model (EmbeddingGemma 300M, ${MB} MB).`);
      await download(dir);
    })().finally(() => {
      fetching = undefined;
    });
    await fetching;
    return enabled();
  };
  return {
    prepare,
    async embed(texts) {
      if (!(await prepare())) throw new ModelMissing("the offline search model is off or isn't downloaded");
      clearTimeout(idle);
      worker ??= start();
      const id = next++;
      const answer = new Promise<Array<Array<number>>>(
        (resolve, reject) => void waiting.set(id, { resolve, reject }),
      );
      worker.postMessage({ id, dir, texts }, []);
      return answer;
    },
  };
}
