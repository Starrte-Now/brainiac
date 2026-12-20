import type { Page } from "playwright";

import type { Agent } from "./agent.ts";

export interface Scenario {
  readonly empty?: boolean;
  readonly next?: string;
  readonly agent?: Grants;
  readonly steps: ReadonlyArray<Step>;
}

export interface Grants {
  readonly level?: "read" | "propose" | "write";
  readonly sensitive?: boolean;
  readonly hold?: string;
}

export interface Step {
  readonly name: string;
  readonly run: (page: Page, account: Account) => Promise<void>;
}

export interface Account {
  readonly tag: string;
  readonly agent: Agent;
  readonly freshAgent: () => Agent;
}
