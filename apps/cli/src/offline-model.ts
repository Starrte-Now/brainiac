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
  {
    fetch,
    idleMs,
    enabled = () => true,
    threads: wanted = 1,
    script = new URL("./embed-worker.ts", import.meta.url).href,
  }: {
    fetch: boolean;
    idleMs: number;
    enabled?: () => boolean;
    threads?: number;
    script?: string;
  },
): Embedder & { prepare(): Promise<boolean>; readonly threads: number } {
  let worker: Worker | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let next = 0;
  let threads = wanted;
  let fetching: Promise<void> | undefined;
  const waiting = new Map<
    number,
    {
      texts: ReadonlyArray<string>;
      resolve: (vectors: Array<Array<number>>) => void;
      reject: (error: Error) => void;
    }
  >();
  const send = (to: Worker, id: number, texts: ReadonlyArray<string>) =>
    to.postMessage({ id, dir, texts, threads }, []);
  /** Where threads can't start, one still answers, only slower. */
  const again = (started: Worker) => {
    if (threads === 1) return false;
    threads = 1;
    started.terminate();
    worker = undefined;
    if (waiting.size === 0) return true; // the next question starts one, with its idle timer
    worker = start();
    for (const [id, { texts }] of waiting) send(worker, id, texts);
    return true;
  };
  const fail = (started: Worker, why: string) => {
    if (worker !== started || again(started)) return;
    worker = undefined;
    clearTimeout(idle);
    for (const { reject } of waiting.values()) reject(new Error(`the model's worker stopped: ${why}`));
    waiting.clear();
  };
  const start = () => {
    const started = new Worker(script);
    started.addEventListener("error", (event) => fail(started, event.message));
    started.addEventListener("close", () => fail(started, "it exited"));
    started.addEventListener("message", ({ data }: MessageEvent<Reply>) => {
      if (worker !== started) return;
      const unsupported = data.error?.includes("WebAssembly SIMD is not supported");
      if (data.error !== undefined && !data.missing && !unsupported && again(started)) return;
      const request = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.vectors) request?.resolve(data.vectors);
      else {
        const ErrorType = data.missing ? ModelMissing : unsupported ? ModelUnsupported : Error;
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
    /** How many it runs on, which is one once more have failed. */
    get threads() {
      return threads;
    },
    async embed(texts) {
      if (!(await prepare())) throw new ModelMissing("the offline search model is off or isn't downloaded");
      clearTimeout(idle);
      worker ??= start();
      const id = next++;
      const answer = new Promise<Array<Array<number>>>(
        (resolve, reject) => void waiting.set(id, { texts, resolve, reject }),
      );
      send(worker, id, texts);
      return answer;
    },
  };
}
