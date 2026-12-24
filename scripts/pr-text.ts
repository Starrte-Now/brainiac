#!/usr/bin/env node
import { readFileSync } from "node:fs";

const TITLE = /^(build|chore|ci|docs|feat|fix|perf|refactor|revert|test)(\([a-z\d-]+\))?!?: \S/;
const AGENT = "(?:anthropic|chatgpt|claude|codex|copilot|cursor|devin|gemini|gpt|grok|openai)";
const CREDITS = [
  new RegExp(String.raw`^\s*co-authored-by:.*\b${AGENT}\b.*$`, "im"),
  new RegExp(String.raw`^.*\bgenerated (?:with|by)\b.*\b${AGENT}\b.*$`, "im"),
  /^.*\bclaude\.ai\/code\/\S*.*$/im,
];

/** What is wrong with a commit's or a pull request's words. Squash merges put a PR's title and body in history. */
export function problems({ title, body }: { readonly title?: string; readonly body: string }): Array<string> {
  return [
    ...(title !== undefined && !TITLE.test(title)
      ? [`"${title}" isn't a conventional title, like "fix(sync): retries no longer double-apply"`]
      : []),
    ...CREDITS.flatMap((credit) => {
      const line = credit.exec(body)?.[0].trim();
      return line ? [`credits an AI tool: "${line}"`] : [];
    }),
  ];
}

if (import.meta.main) {
  const [file] = process.argv.slice(2);
  // The commit-msg hook passes the message's file. CI passes the pull request in the environment.
  const found = file
    ? problems({ body: readFileSync(file, "utf8") })
    : problems({ title: process.env["PR_TITLE"] ?? "", body: process.env["PR_BODY"] ?? "" });
  for (const problem of found) console.error(problem);
  if (found.length > 0) process.exitCode = 1;
}
