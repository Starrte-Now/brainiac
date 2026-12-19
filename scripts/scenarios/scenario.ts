import type { Page } from "playwright";

import type { Agent } from "./agent.ts";

/**
 * One behaviour shown in the real site: a deployed stage or `vp run dev`, a real browser, and a fresh fixture
 * account per run. Each file beside this one default-exports one; scripts/e2e.ts runs them, and
 * scripts/prove-scenario.ts shows one failing before a fix and passing after it.
 */
export interface Scenario {
  /** Start from an empty record instead of the fixture student's seeded one (fixtures/nadia). */
  readonly empty?: boolean;
  /** Where the dev sign-in link lands. */
  readonly next?: string;
  /**
   * What the account's agent may do, where the scenario needs more than the floor every MCP client starts at
   * (propose, no sensitive notes): the dev token sets it (apps/worker/src/dev.ts), as her passkey would for a real one.
   */
  readonly agent?: Grants;
  /** In order. Each waits for what it shows; with `--evidence` the runner screenshots the page after it. */
  readonly steps: ReadonlyArray<Step>;
}

/** A connection's grants, as `vp run dev:token` takes them. */
export interface Grants {
  readonly level?: "read" | "propose" | "write";
  readonly sensitive?: boolean;
  /** Days a change to an existing value of a held type waits before it applies; "0" for at once. */
  readonly hold?: string;
}

export interface Step {
  readonly name: string;
  readonly run: (page: Page, account: Account) => Promise<void>;
}

/** The fresh fixture account a run signs in as. */
export interface Account {
  /** What makes this run's account its own: the `+<tag>` in its address (dev.ts). */
  readonly tag: string;
  /** Its scripted agent (agent.ts): MCP calls on this account's record, as an agent connected at the floor. */
  readonly agent: Agent;
  /** Another stateless MCP client on the same dev connection, with no chat history. */
  readonly freshAgent: () => Agent;
}
