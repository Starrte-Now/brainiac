import { expect, it } from "vite-plus/test";

import { problems } from "./pr-text.ts";

it("takes a conventional title and a person's co-author line", () => {
  const body = "Closes #12\n\nCo-authored-by: Nadia Karim <nadia.karim@example.edu>";
  expect(problems({ title: "fix(sync): retries no longer double-apply", body })).toEqual([]);
  expect(problems({ title: "feat!: one record per person", body: "The Claude Code hook reads it." })).toEqual(
    [],
  );
});

it("refuses any other title", () => {
  expect(problems({ title: "Update stuff", body: "" })).toHaveLength(1);
  expect(problems({ title: "fix(sync):", body: "" })).toHaveLength(1);
});

it.each([
  "Co-Authored-By: Claude <noreply@example.com>",
  "🤖 Generated with [Claude Code](https://example.com)",
  "https://claude.ai/code/session_01",
])("refuses credit to an AI tool: %s", (line) => {
  expect(problems({ body: `Why it changed.\n\n${line}\n` })).toHaveLength(1);
});
