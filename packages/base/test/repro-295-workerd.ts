// A Worker for repro-295.test.ts: runs the #295 repro in a Durable Object's SQLite.
import { doSql } from "../src/index.ts";
import type { DurableObjectSql } from "../src/index.ts";
import { runRepro295 } from "./repro-295-cases.ts";

export class ReproRunner {
  readonly #storage: DurableObjectSql;

  constructor(state: { readonly storage: DurableObjectSql }) {
    this.#storage = state.storage;
  }

  fetch(): Response {
    return Response.json(runRepro295(doSql(this.#storage)));
  }
}

export default {
  fetch: () => new Response("Not found", { status: 404 }),
};
