// The engine (apps/reader/engine, built by its build.sh) is Darkline's, by Anomaly (Apache-2.0 or MIT). The fonts and
// character maps (apps/reader/assets, served as this Worker's assets) are Foxit's and Adobe's, under the licenses there.
import { WorkerEntrypoint } from "cloudflare:workers";

import { fresh, install, pages } from "../engine/reader.js";
import wasm from "../engine/reader.wasm";

export interface Env {
  ASSETS: Fetcher;
}

let assets: Promise<readonly [Uint8Array, Uint8Array]> | undefined;

async function load(from: Fetcher, name: string): Promise<Uint8Array> {
  const response = await from.fetch(`https://assets.local/${name}`);
  if (!response.ok) throw new Error(`${name} is missing from this Worker's assets`);
  return new Uint8Array(await response.arrayBuffer());
}

export default class Reader extends WorkerEntrypoint<Env> {
  /** Nothing over HTTP: Cloudflare won't take a Worker without a handler, and RPC methods don't count as one. */
  override fetch(): Response {
    return new Response("Not found", { status: 404 });
  }

  /** A PDF's pages with each row on its own line, or undefined when it can't be read. */
  async pages(pdf: Uint8Array): Promise<Array<string> | undefined> {
    const [fonts, cmaps] = await (assets ??= Promise.all([
      load(this.env.ASSETS, "fonts.bin"),
      load(this.env.ASSETS, "cmaps.bin"),
    ]).catch((error: unknown) => {
      assets = undefined;
      throw error;
    }));
    // Nobody's file is read in memory that held another's, and one that breaks the engine breaks only its own.
    fresh(wasm);
    if (!install(fonts, cmaps)) throw new Error("the reader's fonts are damaged");
    try {
      return pages(pdf);
    } catch (error) {
      // The message names no text of the file's, only what is wrong with its structure.
      console.error("pdf not laid out", { error: String(error).slice(0, 200) });
      return undefined;
    }
  }
}
