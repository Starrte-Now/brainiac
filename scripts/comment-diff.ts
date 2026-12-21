// Proves a change touched only comments: each changed file's code, with every comment removed and whitespace
// collapsed, must read the same before and after. It also lists deleted comments that look like something the code
// needs (a lint suppression, a quarantine reason, a license, a link) for a person to check, and fails on any file
// changed outside the allowed list.
//
//   node scripts/comment-diff.ts [--base <ref>] [--only <file listing allowed paths>]
//
// Exit code 1 when code changed or a file is out of scope. Safe to rerun; it reads git and the working tree only.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";

/** Comment syntax by extension. A file type not listed here is out of the check and reported. */
const SYNTAX: Record<string, "js" | "css" | "hash"> = {
  ts: "js",
  tsx: "js",
  js: "js",
  mjs: "js",
  cjs: "js",
  css: "css",
  yml: "hash",
  yaml: "hash",
  toml: "hash",
  sh: "hash",
};

/** Deleted comments a person must look at before they go: they may be load-bearing. */
const LOOKS_NEEDED =
  /oxlint-|eslint-|@ts-(expect-error|ignore|nocheck)|quarantine:|prettier-ignore|license|copyright|spdx|https?:\/\/|(^|[\s(])#\d+\b|@vitest-environment|@jsx|biome-ignore/i;

export interface Split {
  readonly code: string;
  readonly comments: ReadonlyArray<string>;
}

/**
 * Separates code from comments. Code comes back as its tokens, so formatting moves (a line re-joined once a comment
 * left it) read the same. Strings, template literals and regex literals are code, kept whole; a comment inside a
 * template's `${...}` is a comment.
 */
export function split(text: string, syntax: "js" | "css" | "hash"): Split {
  const comments: Array<string> = [];
  const tokens: Array<string> = [];
  let loose = "";
  const flush = () => {
    tokens.push(...(loose.match(/[\w$]+|\S/g) ?? []));
    loose = "";
  };
  // Whether a `/` here starts a regex literal rather than dividing: after an operator, a keyword, or at the start.
  const regexAllowed = () => {
    flush();
    const before = tokens.at(-1) ?? "";
    return (
      before === "" ||
      /^[(,=:[!&|?{};+\-*%<>~^]$/.test(before) ||
      /^(return|typeof|case|in|of|void|yield|await)$/.test(before)
    );
  };
  // Whether a quote here opens a string. In JSX text and YAML plain scalars an apostrophe follows a letter
  // ("it's", "stage's"); code never puts a string straight after a word, except after these keywords.
  const quoteAllowed = (at: number) => {
    if (syntax === "hash") return at === 0 || /[\s:=[{,(]/.test(text[at - 1] ?? "");
    if (syntax === "css") return true;
    flush();
    const before = tokens.at(-1) ?? "";
    return (
      !/^[\w$]+$/.test(before) ||
      /^(from|import|export|return|case|typeof|in|of|void|yield|await|else|extends|as)$/.test(before)
    );
  };
  const lineEnd = (from: number) => {
    const end = text.indexOf("\n", from);
    return end === -1 ? text.length : end;
  };

  /** Scans from `i`; inside a template's ${...} it stops at the unmatched `}` and returns its index. */
  const scan = (from: number, inTemplate: boolean): number => {
    let i = from;
    let depth = 0;
    while (i < text.length) {
      const c = text[i] ?? "";
      const next = text[i + 1];
      if (syntax !== "hash" && c === "/" && next === "*") {
        const end = text.indexOf("*/", i + 2);
        const stop = end === -1 ? text.length : end + 2;
        comments.push(text.slice(i, stop));
        loose += " ";
        i = stop;
      } else if (syntax === "js" && c === "/" && next === "/") {
        const stop = lineEnd(i);
        comments.push(text.slice(i, stop));
        i = stop;
      } else if (syntax === "hash" && c === "#" && (i === 0 || /\s/.test(text[i - 1] ?? ""))) {
        const stop = lineEnd(i);
        comments.push(text.slice(i, stop));
        i = stop;
      } else if ((c === '"' || c === "'") && quoteAllowed(i)) {
        let j = i + 1;
        while (j < text.length && text[j] !== c) j += text[j] === "\\" ? 2 : 1;
        flush();
        tokens.push(text.slice(i, j + 1));
        i = j + 1;
      } else if (syntax === "js" && c === "`") {
        flush();
        let piece = "`";
        let j = i + 1;
        while (j < text.length && text[j] !== "`") {
          if (text[j] === "\\") {
            piece += text.slice(j, j + 2);
            j += 2;
          } else if (text[j] === "$" && text[j + 1] === "{") {
            tokens.push(`${piece}\${`);
            j = scan(j + 2, true);
            flush();
            piece = "}";
            j++;
          } else piece += text[j++];
        }
        tokens.push(`${piece}\``);
        i = j + 1;
      } else if (syntax === "js" && c === "/" && regexAllowed()) {
        let j = i + 1;
        let inClass = false;
        while (j < text.length && (inClass || text[j] !== "/") && text[j] !== "\n") {
          if (text[j] === "\\") j++;
          else if (text[j] === "[") inClass = true;
          else if (text[j] === "]") inClass = false;
          j++;
        }
        j++;
        while (/[a-z]/.test(text[j] ?? "")) j++;
        tokens.push(text.slice(i, j));
        i = j;
      } else if (inTemplate && c === "}" && depth === 0) {
        return i;
      } else {
        if (inTemplate && c === "{") depth++;
        if (inTemplate && c === "}") depth--;
        loose += c;
        i++;
      }
    }
    return i;
  };
  scan(0, false);
  flush();
  // A trailing comma, or a union's leading `|`, comes and goes as the formatter rewraps; it changes nothing.
  const code = tokens.filter(
    (token, index) =>
      !(token === "," && /^[)\]}>]$/.test(tokens[index + 1] ?? "")) &&
      !(token === "|" && /^[=(<,:]$/.test(tokens[index - 1] ?? "")),
  );
  return { code: code.join("\u0001"), comments: comments.map((comment) => comment.trim()) };
}

const git = (...args: Array<string>) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"] });
const SELF = "scripts/comment-diff.ts";

if (import.meta.main) {
  const { values } = parseArgs({
    options: { base: { type: "string", default: "origin/main" }, only: { type: "string" } },
  });
  const base = values.base;
  const allowed = values.only
    ? new Set([
        SELF,
        ...readFileSync(values.only, "utf8")
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean),
      ])
    : undefined;
  const changed = git("diff", "--name-only", base, "--")
    .split("\n")
    .concat(git("ls-files", "--others", "--exclude-standard").split("\n"))
    .filter(Boolean);
  let failed = false;
  let deleted = 0;
  const review: Array<string> = [];
  for (const path of changed) {
    if (path === SELF) continue;
    if (allowed && !allowed.has(path)) {
      console.log(`OUT OF SCOPE  ${path}`);
      failed = true;
      continue;
    }
    const syntax = SYNTAX[path.split(".").pop() ?? ""];
    if (!syntax) {
      console.log(`NOT CHECKED   ${path} (no comment syntax for this file type)`);
      failed = true;
      continue;
    }
    const before = (() => {
      try {
        return git("show", `${base}:${path}`);
      } catch {
        return undefined;
      }
    })();
    if (before === undefined) {
      console.log(`NEW FILE      ${path}`);
      failed = true;
      continue;
    }
    const after = existsSync(path) ? readFileSync(path, "utf8") : "";
    const old = split(before, syntax);
    const now = split(after, syntax);
    if (old.code !== now.code) {
      const at = [...old.code].findIndex((char, index) => char !== now.code[index]);
      const near = old.code.slice(Math.max(0, at - 80), at + 80).replaceAll("\u0001", " ");
      console.log(`CODE CHANGED  ${path}: first difference near "${near}"`);
      failed = true;
      continue;
    }
    // Comments deleted, as a multiset: a comment moved or kept doesn't count.
    const kept = new Map<string, number>();
    for (const comment of now.comments) kept.set(comment, (kept.get(comment) ?? 0) + 1);
    for (const comment of old.comments) {
      const left = kept.get(comment) ?? 0;
      if (left > 0) {
        kept.set(comment, left - 1);
        continue;
      }
      deleted += comment.split("\n").length;
      if (LOOKS_NEEDED.test(comment)) review.push(`${path}: ${comment.split("\n")[0]?.slice(0, 160)}`);
    }
  }
  console.log(`${changed.length} files, ${deleted} comment lines deleted, code unchanged everywhere else.`);
  if (review.length)
    console.log(`\nDeleted comments to check by hand (${review.length}):\n${review.join("\n")}`);
  process.exit(failed ? 1 : 0);
}
