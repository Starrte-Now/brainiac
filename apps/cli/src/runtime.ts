import { availableParallelism } from "node:os";
import workers from "node:worker_threads";

// @ts-expect-error -- the package ships this module without types
import factory from "onnxruntime-web/ort-wasm-simd-threaded.mjs";

const START_MS = 5_000;

/** Half the machine's hardware threads, up to 3. A fourth was slower on an Apple M4 and saved 25 ms on a 14-core Intel laptop. */
export const threadsFor = (cores = availableParallelism()) => Math.max(1, Math.min(3, Math.floor(cores / 2)));

/**
 * ONNX Runtime's WebAssembly build on this many threads. It starts its helper threads by loading its own script file
 * again, and a compiled binary has no such file. So it gets the module that is bundled here, and its threads start
 * from `embed-thread.ts`, which `bun build` compiles in as it does `embed-worker.ts`.
 */
export async function runtime(wasm: Uint8Array, threads: number) {
  const ort = await import("onnxruntime-web/wasm");
  ort.env.wasm.numThreads = threads;
  ort.env.wasm.wasmBinary = wasm;
  if (threads === 1) return ort;
  const { Worker } = workers;
  workers.Worker = class extends Worker {
    constructor(...[url, options]: ConstructorParameters<typeof Worker>) {
      super(
        options?.workerData === "em-pthread" ? new URL("./embed-thread.ts", import.meta.url) : url,
        options,
      );
      this.unref();
    }
  };
  Reflect.set(globalThis, "kipiOrtModule", factory);
  ort.env.wasm.wasmPaths = { mjs: "data:text/javascript,export default globalThis.kipiOrtModule" };
  ort.env.wasm.initTimeout = START_MS;
  return ort;
}
