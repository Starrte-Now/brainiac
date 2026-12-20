import { quantize } from "@kipi/base";
import type { ChunkInput } from "@kipi/base";

import type { Dataset } from "../src/telemetry.ts";
import { TestBase } from "../test/harness.ts";

export { default } from "../test/harness.ts";

const DIMS = 768;

function embedding(text: string): Array<number> {
  let x = 2166136261;
  for (let i = 0; i < text.length; i++) x = Math.imul(x ^ text.charCodeAt(i), 16777619);
  x ||= 1;
  return Array.from({ length: DIMS }, () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 2 ** 31 - 1;
  });
}

export class BenchBase extends TestBase {
  #points: Array<Parameters<Dataset["writeDataPoint"]>[0]> = [];

  protected override telemetry(): Dataset {
    return { writeDataPoint: (point) => void this.#points.push(point) };
  }

  takePoints(): Array<Record<string, string | number>> {
    return this.#points.splice(0).map((point) => ({
      ...Object.fromEntries(point.blobs.map((blob, i) => [`blob${i + 1}`, blob])),
      ...Object.fromEntries(point.doubles.map((double, i) => [`double${i + 1}`, double])),
    }));
  }

  protected override models() {
    return {
      run: async (_model: string, inputs: { input: Array<string> }) => ({
        data: inputs.input.map((text) => ({ embedding: embedding(text) })),
      }),
    };
  }

  override installIndex(jobId: string, chunks: ReadonlyArray<ChunkInput>): "installed" | "dropped" {
    return super.installIndex(
      jobId,
      chunks.map((chunk) => (chunk.vector ? { ...chunk, vector: quantize(embedding(chunk.text)) } : chunk)),
    );
  }
}
