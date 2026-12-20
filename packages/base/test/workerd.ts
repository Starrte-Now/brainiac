import { type } from "arktype";

import { doSql } from "../src/index.ts";
import type { DurableObjectSql } from "../src/index.ts";
import { runCase } from "./cases.ts";
import { answers } from "./parity.ts";

const Fixtures = type({ path: "string", raw: "string" }).array();
const Input = type({ kind: "'case'", name: "string", fixtures: Fixtures }).or({
  kind: "'parity'",
  fixtures: Fixtures,
});

export class CaseRunner {
  readonly #storage: DurableObjectSql;

  constructor(state: { readonly storage: DurableObjectSql }) {
    this.#storage = state.storage;
  }

  async fetch(request: Request): Promise<Response> {
    const input = Input.assert(await request.json());
    const sql = doSql(this.#storage);
    return Response.json(
      input.kind === "parity" ? answers(sql, input.fixtures) : runCase(input.name, sql, input.fixtures),
    );
  }
}

export default {
  fetch: () => new Response("Not found", { status: 404 }),
};
