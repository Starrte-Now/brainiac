// Where the laptop's model runs (model.ts): the daemon's background embedding in a worker, and a question
// `brainiac mcp serve` searches with offline in its own process, where it is all the call is waiting for.
import { download, downloaded, MODEL_FILES, type Embedder } from "./model.ts";
import { open } from "./wasm.ts";

/** A worker no note has needed for this long is ended, and the model's memory goes with it. */
const IDLE_MS = 60_000;

const MB = Math.round(MODEL_FILES.reduce((total, file) => total + file.size, 0) / 1e6);

/**
 * The daemon's embedder: downloads the model on first use (a failed download rejects, and the caller tries again
 * later), then runs it in a worker, one request at a time.
 */
export function inWorker(dir: string): Embedder {
  let worker: Worker | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let next = 0;
  const waiting = new Map<
    number,
    { resolve: (vectors: number[][]) => void; reject: (error: Error) => void }
  >();
  const start = () => {
    const started = new Worker(new URL("./embed-worker.ts", import.meta.url).href);
    // A worker that dies (out of memory, say) fails what it was asked, and the next request starts another.
    started.addEventListener("error", (event) => {
      if (worker === started) worker = undefined;
      for (const { reject } of waiting.values())
        reject(new Error(`the model's worker stopped: ${event.message}`));
      waiting.clear();
    });
    started.addEventListener(
      "message",
      ({ data }: MessageEvent<{ id: number; vectors?: number[][]; error?: string }>) => {
        const request = waiting.get(data.id);
        waiting.delete(data.id);
        if (data.vectors) request?.resolve(data.vectors);
        else request?.reject(new Error(data.error));
        if (waiting.size > 0) return;
        idle = setTimeout(() => {
          started.terminate();
          if (worker === started) worker = undefined;
        }, IDLE_MS);
        idle.unref?.();
      },
    );
    started.unref();
    return started;
  };
  let fetched: Promise<void> | undefined;
  return {
    async embed(texts) {
      fetched ??= (async () => {
        if (downloaded(dir)) return;
        console.log(`brainiac: downloading the offline search model (EmbeddingGemma 300M, ${MB} MB).`);
        await download(dir);
      })().catch((error: unknown) => {
        fetched = undefined;
        throw error;
      });
      await fetched;
      clearTimeout(idle);
      worker ??= start();
      const id = next++;
      const answer = new Promise<number[][]>((resolve, reject) => waiting.set(id, { resolve, reject }));
      worker.postMessage({ id, dir, texts }, []);
      return answer;
    },
  };
}

/** `brainiac mcp serve`'s embedder for questions: the model as downloaded, never downloading it itself. */
export const inProcess = (dir: string) => open(dir);
