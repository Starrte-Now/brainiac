import { describe } from "vite-plus/test";

import { ruleHarness } from "../test/harness.ts";

const rule = ruleHarness("no-reference-repo-import");
const file = "apps/worker/src/auth/identity.ts";

describe("brainiac/no-reference-repo-import", () => {
  rule.valid("an installed package", `import { verifyToken } from "@clerk/backend";`, file);
  rule.valid("a file named like the folder", `import { x } from "./repos.ts";`, file);
  rule.invalid("a relative path into it", `import { x } from "../../../../.repos/clerk/src/x.ts";`, file);
  rule.invalid("a re-export", `export * from "../.repos/effect/src/index.ts";`, file);
  rule.invalid("a dynamic import", `await import(".repos/alchemy/src/index.ts");`, file);
});
