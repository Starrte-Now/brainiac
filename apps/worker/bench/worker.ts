import { quantize } from "@kipi/base";
import type { ChunkInput } from "@kipi/base";
import { merge3 } from "@kipi/core";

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

const LARGE = Array.from({ length: 10_000 }, (_, i) => `Line ${i} of a long note.`);

const bodyOf = (edits: ReadonlyMap<number, string>) =>
  `${LARGE.map((line, i) => edits.get(i) ?? line).join("\n")}\n`;

export class BenchBase extends TestBase {
  mergeLarge(): number {
    const mine = bodyOf(
      new Map([
        [10, "Mine, near the start."],
        [9_000, "Mine, near the end."],
      ]),
    );
    const theirs = bodyOf(
      new Map([
        [500, "Theirs, near the start."],
        [9_500, "Theirs, near the end."],
      ]),
    );
    const merged = merge3(bodyOf(new Map()), mine, theirs);
    if (merged === undefined) throw new Error("the large bodies didn't merge");
    return merged.length;
  }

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

  /** Which way `ask` answers. Kept in storage, so it holds through the crash a cold sample starts with. */
  setPassages(on: boolean): void {
    this.ctx.storage.kv.put("bench:passages", on);
  }

  protected override passages(): boolean {
    return this.ctx.storage.kv.get<boolean>("bench:passages") ?? false;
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
