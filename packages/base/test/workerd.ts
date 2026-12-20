import { doSql } from "../src/index.ts";
import type { DurableObjectSql } from "../src/index.ts";
import { runCase } from "./cases.ts";
import type { Fixture } from "./cases.ts";
import { answers } from "./parity.ts";

export class CaseRunner {
  readonly #storage: DurableObjectSql;

  constructor(state: { readonly storage: DurableObjectSql }) {
    this.#storage = state.storage;
  }

  async fetch(request: Request): Promise<Response> {
    const { name, fixtures } = (await request.json()) as { name: string; fixtures: Array<Fixture> };
    const sql = doSql(this.#storage);
    return Response.json(name === "parity" ? answers(sql, fixtures) : runCase(name, sql, fixtures));
  }
}

export default {
  fetch: () => new Response("Not found", { status: 404 }),
};
