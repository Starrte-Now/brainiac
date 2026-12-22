import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { promisify } from "node:util";

import { repoKey } from "@kipi/base";
import type { DiaryWork, WorkMonth } from "@kipi/base";
import { isFields, isYamlList, redact, str } from "@kipi/core";
import type { Fields } from "@kipi/core";

const run = promisify(execFile);

/** A folder someone downloaded brings its own git config, and these are the keys that name a program for git to run. */
const INERT = [
  "core.fsmonitor=false",
  "core.hooksPath=/dev/null",
  "core.pager=cat",
  "core.sshCommand=false",
  "diff.external=",
  "log.showSignature=false",
  "gpg.program=false",
  "gpg.ssh.program=false",
  "gpg.x509.program=false",
].flatMap((setting) => ["-c", setting]);

/** Reads a repo with git alone: no model, no network, and nothing in the repo is run. */
async function git(dir: string, ...args: ReadonlyArray<string>): Promise<string> {
  const { stdout } = await run("git", ["-C", dir, ...INERT, ...args], {
    maxBuffer: 256 * 1024 * 1024,
    timeout: 60_000,
    env: {
      ...process.env,
      GIT_OPTIONAL_LOCKS: "0",
      GIT_TERMINAL_PROMPT: "0",
      // A partial clone fetches what it lacks. This reads what is here and asks no one.
      GIT_NO_LAZY_FETCH: "1",
      GIT_ALLOW_PROTOCOL: "none",
    },
  });
  return stdout;
}
const tried = (dir: string, ...args: ReadonlyArray<string>) =>
  git(dir, ...args).then(
    (out) => out.trim(),
    () => "",
  );

const DEEP = 4;
const PASSED_OVER = new Set(["node_modules", "vendor", "dist", "build", "target", "Library"]);

/** The git repos in a folder, or the folder itself when it is one. A repo inside a repo is that repo's own business. */
export function reposIn(folder: string, depth = DEEP): Array<string> {
  if (existsSync(join(folder, ".git"))) return [folder];
  if (depth === 0) return [];
  let inside;
  try {
    inside = readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
  return inside
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && !PASSED_OVER.has(entry.name))
    .flatMap((entry) => reposIn(join(folder, entry.name), depth - 1));
}

const LANGUAGES: Readonly<Record<string, string>> = {
  ".ts": "TypeScript",
  ".tsx": "TypeScript",
  ".js": "JavaScript",
  ".jsx": "JavaScript",
  ".py": "Python",
  ".rs": "Rust",
  ".go": "Go",
  ".java": "Java",
  ".kt": "Kotlin",
  ".swift": "Swift",
  ".rb": "Ruby",
  ".php": "PHP",
  ".c": "C",
  ".h": "C",
  ".cc": "C++",
  ".cpp": "C++",
  ".cs": "C#",
  ".dart": "Dart",
  ".ex": "Elixir",
  ".vue": "Vue",
  ".svelte": "Svelte",
  ".sql": "SQL",
  ".ipynb": "Jupyter",
  ".r": "R",
  ".sol": "Solidity",
  ".tf": "Terraform",
};
/** Dependencies worth a word on a CV. Everything else a package lists is plumbing. */
const NOTABLE =
  /^(react|react-native|expo|next|vue|nuxt|svelte|astro|@angular\/core|express|fastify|hono|@nestjs\/core|effect|convex|prisma|drizzle-orm|tailwindcss|three|d3|electron|playwright|torch|tensorflow|transformers|scikit-learn|pandas|numpy|spacy|fastapi|django|flask|langchain|tokio|axum|actix-web|bevy|flutter)$/;

function stackOf(files: ReadonlyArray<string>, dir: string): Array<string> {
  const counts = new Map<string, number>();
  for (const file of files) {
    const language = LANGUAGES[extname(file).toLowerCase()];
    if (language) counts.set(language, (counts.get(language) ?? 0) + 1);
  }
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
  const languages = [...counts]
    .toSorted((a, b) => b[1] - a[1])
    .filter(([, count]) => count / total >= 0.05)
    .slice(0, 4)
    .map(([language]) => language);
  const named = files
    .filter((file) =>
      /(^|\/)(package\.json|requirements\.txt|pyproject\.toml|Cargo\.toml|pubspec\.yaml)$/.test(file),
    )
    .slice(0, 30)
    .flatMap((file) => {
      try {
        const text = readFileSync(join(dir, file), "utf8");
        return [...text.matchAll(/^\s*"?([@\w/.-]+)"?\s*(?:[:=<>~^[]|$)/gm)].map(([, name = ""]) =>
          name.toLowerCase(),
        );
      } catch {
        return [];
      }
    })
    .filter((name) => NOTABLE.test(name));
  return [...new Set([...languages, ...named])].slice(0, 12);
}

/** Text without its HTML tags and comments. One left open takes the rest with it, so no half of a tag stays. */
function withoutTags(text: string): string {
  let out = "";
  let from = 0;
  for (let open = text.indexOf("<"); open >= 0; open = text.indexOf("<", from)) {
    out += text.slice(from, open);
    const end = text.startsWith("<!--", open) ? "-->" : ">";
    const close = text.indexOf(end, open);
    if (close < 0) return out;
    from = close + end.length;
  }
  return out + text.slice(from);
}

/** What the README says the project is: its first plain paragraph, and the pictures and site it shows. */
function readmeOf(files: ReadonlyArray<string>, dir: string) {
  const name = files.find((file) => /^readme(\.md|\.markdown|\.txt)?$/i.test(file));
  if (name === undefined) return { links: [] };
  let text: string;
  try {
    text = readFileSync(join(dir, name), "utf8").slice(0, 40_000);
  } catch {
    return { links: [] };
  }
  const about = withoutTags(text)
    .replaceAll(/```[\s\S]*?```/g, "")
    .split(/\n\s*\n/)
    .map((paragraph) =>
      paragraph
        .replaceAll(/!\[[^\]]*\]\([^)]*\)/g, "")
        .replaceAll(/\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replaceAll(/[*_`]/g, "")
        .replaceAll(/\s+/g, " ")
        .trim(),
    )
    .find((paragraph) => /^[^#>|\-[\d]/.test(paragraph) && paragraph.split(" ").length >= 4);
  const pictures = [...text.matchAll(/(?:!\[[^\]]*\]\(|<img[^>]+src=["'])(https:\/\/[^\s)"']+)/g)]
    .map(([, url = ""]) => url)
    .filter((url) => !/shields\.io|badge|\.svg(\?|$)/i.test(url));
  return { ...(about && { about: about.slice(0, 400) }), links: pictures.slice(0, 5) };
}

const DULL =
  /^(merge\b|revert "|wip\b|fixup!|squash!|bump\b|release\b|v?\d+\.\d+|initial commit$|update (readme|deps|dependencies|lockfile)|typo|format|lint|(chore|ci|style|build|test|docs)(\([^)]*\))?!?:)/i;
const GENERATED =
  /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock)$|\.(snap|min\.js|map|svg|csv|json)$/;
const SHOWN = 12;

/** What a line of a commit is worth beside a feature's: a move or a cleanup touches most and says least. */
const worth = (subject: string) =>
  /^feat\b/i.test(subject)
    ? 3
    : /^(fix|perf)\b/i.test(subject)
      ? 1.5
      : /^refactor\b/i.test(subject)
        ? 0.2
        : 1;

interface Commit {
  readonly at: string;
  readonly subject: string;
  readonly lines: number;
}

function commitsIn(log: string): Array<Commit> {
  return log
    .split("\u001E")
    .filter((entry) => entry.trim() !== "")
    .map((entry) => {
      const [head = "", ...stats] = entry.split("\n");
      const [at = "", subject = ""] = head.split("\u001F");
      const lines = stats.reduce((sum, line) => {
        const [added = "", removed = "", file = ""] = line.split("\t");
        return GENERATED.test(file) ? sum : sum + (Number(added) || 0) + (Number(removed) || 0);
      }, 0);
      return { at, subject: subject.trim(), lines };
    });
}

/** Months from commits: a rebased or cherry-picked commit counts once, and the largest real work comes first. */
export function monthsOf(commits: ReadonlyArray<Commit>): Array<WorkMonth> {
  const once = [
    ...new Map(commits.map((commit) => [`${commit.at.slice(0, 7)} ${commit.subject}`, commit])).values(),
  ];
  return [...Map.groupBy(once, ({ at }) => at.slice(0, 7))]
    .map(([month, own]) => {
      const real = own.filter(({ subject }) => !DULL.test(subject));
      return {
        month,
        commits: own.length,
        days: new Set(own.map(({ at }) => at.slice(0, 10))).size,
        did: (real.length > 0 ? real : own)
          .toSorted((a, b) => b.lines * worth(b.subject) - a.lines * worth(a.subject))
          .slice(0, SHOWN)
          .map(({ subject }) => subject.replace(/\s*\(#\d+\)$/, "")),
      };
    })
    .toSorted((a, b) => (a.month < b.month ? -1 : 1));
}

/**
 * One repo's work by this person, or undefined when none of its commits are theirs. Only commits under the email git
 * uses here count: a team's repo is mostly other people's work, and a CV must not claim it.
 */
export async function workIn(dir: string, since?: string): Promise<DiaryWork | undefined> {
  const root = await tried(dir, "rev-parse", "--show-toplevel");
  if (root === "") return undefined;
  // A worktree is named for its task; the repo is where they all keep their objects.
  const common = await tried(root, "rev-parse", "--path-format=absolute", "--git-common-dir");
  const [remote, own, shared] = await Promise.all([
    tried(root, "remote", "get-url", "origin"),
    tried(root, "config", "user.email"),
    tried(root, "config", "--global", "user.email"),
  ]);
  const emails = [...new Set([own, shared])].filter((email) => email !== "");
  if (emails.length === 0) return undefined;
  const log = await git(
    root,
    "log",
    "HEAD",
    "--branches",
    "--no-merges",
    "--fixed-strings",
    "--no-ext-diff",
    "--no-textconv",
    "--no-show-signature",
    ...emails.map((email) => `--author=<${email}>`),
    ...(since === undefined ? [] : [`--since=${since}`]),
    "--numstat",
    "--format=%x1e%aI%x1f%s",
  ).catch(() => "");
  const months = monthsOf(commitsIn(log));
  if (months.length === 0) return undefined;
  const files = (await tried(root, "ls-files")).split("\n");
  const { about, links } = readmeOf(files, root);
  const key = remote === "" ? undefined : repoKey(remote);
  // Here and not only in the record: a key someone committed in a message must never leave the laptop.
  const clean = months.map((month) => ({ ...month, did: month.did.map(redact) }));
  const stack = stackOf(files, root);
  return {
    project: key?.split("/").at(-1) ?? basename(basename(common) === ".git" ? dirname(common) : root),
    // A remote on this machine's disk names a folder, not a place anyone else can look.
    ...(key !== undefined && /^[^/]+\.[^/]+\//.test(key) && { repo: key }),
    ...(about !== undefined && { about: redact(about) }),
    ...(stack.length > 0 && { stack }),
    ...(links.length > 0 && { links }),
    months: clean,
  };
}

/** The first day of last month: a month still open, and the end of the one before it. */
export function lately(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 10);
}

/** What would be sent, for the person to read first. */
export function shown(work: DiaryWork): Array<string> {
  return [
    `${work.project}${work.repo ? ` (${work.repo})` : ""}`,
    ...(work.about ? [`  ${work.about}`] : []),
    ...(work.stack ? [`  ${work.stack.join(", ")}`] : []),
    ...(work.months ?? [])
      .toReversed()
      .flatMap(({ month, commits, days, did }) => [
        `  ${month}: ${commits} ${commits === 1 ? "commit" : "commits"} on ${days} ${days === 1 ? "day" : "days"}`,
        ...did.map((line) => `    - ${line}`),
      ]),
  ];
}

type Call = (name: string, args: unknown) => Promise<Fields>;

const setting = async (call: Call) => {
  const rows = (
    await call("query", { type: "Settings", where: { kind: { eq: "diary" } }, fields: ["status", "skip"] })
  )["rows"];
  const [row] = isYamlList(rows) ? rows : [];
  if (!isFields(row)) return undefined;
  const { id, rev, fields } = row;
  return { id, rev, fields: isFields(fields) ? fields : {} };
};

/** Turns the diary on or off in the record, or adds a repo to leave out. Says what is left for the person to do. */
export async function setDiary(call: Call, change: { readonly on: boolean } | { readonly skip: string }) {
  const found = await setting(call);
  const skip = isYamlList(found?.fields["skip"]) ? found.fields["skip"] : [];
  const set = "on" in change ? { status: change.on ? "on" : "off" } : { skip: [...skip, change.skip] };
  if ("on" in change && found?.fields["status"] === set.status) return "applied";
  const answer = found
    ? await call("update", { id: found.id, rev: found.rev, set })
    : await call("create", {
        type: "Settings",
        path: "settings/diary.md",
        fields: { title: "Work diary", kind: "diary", status: "off", ...set },
      });
  return str(answer["status"]) ?? "refused";
}

/** Sends each repo's work, one call a repo. A repo that can't be read or sent doesn't stop the others. */
export async function sendWork(
  repos: ReadonlyArray<string>,
  call: Call,
  {
    since,
    skip = () => [],
    stopped = () => false,
  }: {
    readonly since?: string;
    /** Asked before each repo, so leaving one out or turning the diary off holds for a run already going. */
    readonly skip?: () => ReadonlyArray<string>;
    readonly stopped?: () => boolean;
  } = {},
) {
  const lines: Array<string> = [];
  let logged = 0;
  let asked = 0;
  for (const repo of repos) {
    try {
      const work = await workIn(repo, since);
      if (!work) continue;
      if (stopped()) break;
      if (skip().includes(work.repo ?? work.project)) {
        lines.push(`${work.project}: left out`);
        continue;
      }
      const { project, repo: address, ...rest } = work;
      asked++;
      const answer = await call("log", { project, ...(address && { repo: address }), git: rest });
      if (answer["status"] === "off") return { logged, lines, asked, off: true };
      if (answer["status"] === "logged") {
        logged++;
        const months = work.months?.length ?? 0;
        lines.push(`${work.project}: ${months} ${months === 1 ? "month" : "months"}`);
      } else lines.push(`${work.project}: ${str(answer["message"]) ?? "not logged"}`);
    } catch (error) {
      lines.push(`${basename(repo)}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { logged, lines, asked, off: false };
}
