import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const NADIA = "nadia.karim@example.edu";
const RUMANA = "rumana@example.com";

interface Repo {
  readonly name: string;
  readonly remote?: string;
  readonly readme: string;
  readonly files: Readonly<Record<string, string>>;
  /** Day, subject, lines of code, and whose commit it is when it isn't the person's. */
  readonly commits: ReadonlyArray<readonly [day: string, subject: string, lines: number, by?: string]>;
}

/** Five projects over a year and a half, as git holds them. The person never wrote any of it down. */
const REPOS: ReadonlyArray<Repo> = [
  {
    name: "buskoi",
    remote: "git@github.com:nadiakarim/buskoi.git",
    readme:
      "# BusKoi\n\nLive bus arrival times for Dhaka, from the operators' GPS feeds.\n\n![The map](https://buskoi.example/shots/map.png)\n",
    files: {
      "package.json":
        '{\n  "dependencies": {\n    "react-native": "0.90.0",\n    "convex": "2.0.0"\n  }\n}\n',
    },
    commits: [
      ["2025-08-04", "feat: show every bus on a map", 420],
      ["2025-08-19", "feat: arrival times from the operator's GPS feed", 610],
      ["2025-09-02", "fix: a bus that stops reporting leaves the map", 90],
      ["2025-10-11", "perf: the first map loads in 2 s, down from 9 s", 160],
      ["2025-10-12", "chore: bump deps", 4000],
    ],
  },
  {
    name: "labelkit",
    remote: "https://github.com/nadiakarim/labelkit",
    readme:
      "# labelkit\n\nA command-line tool that labels sentences and measures how far annotators agree.\n",
    files: { "requirements.txt": "spacy>=4\npandas\n" },
    commits: [
      ["2026-01-14", "feat: label sentences from the terminal", 300],
      ["2026-02-03", "feat: Cohen's kappa for any number of annotators", 260],
      ["2026-02-05", "refactor: move every file", 5000],
    ],
  },
  {
    name: "shop-floor",
    remote: "git@github.com:northwind/shop-floor.git",
    readme: "# Shop floor\n\nStock and orders for a chain of small shops, built by a team of four.\n",
    files: {},
    commits: [
      ["2026-04-02", "feat: card payments with refunds", 900, RUMANA],
      ["2026-04-06", "feat: stock counts sync while a shop is offline", 480],
      ["2026-05-17", "feat: scan a barcode to add stock", 210],
      ["2026-05-18", "feat: payroll export", 700, RUMANA],
    ],
  },
  {
    name: "rxtag",
    readme: "# rxtag\n\nFinds drug names and doses in Bangla discharge notes.\n",
    files: { "requirements.txt": "torch\nfastapi\n" },
    commits: [
      ["2026-09-08", "feat: tag drug names with a PyTorch model", 700],
      ["2026-10-20", "feat: an API that tags a note in 80 ms", 350],
      ["2026-11-30", "feat: doses in Bangla numerals", 240],
      ["2026-12-02", "fix: rotate the key, api key: sk_live_9aF3kQ2mZx81LpWqT7", 12],
    ],
  },
  {
    name: "atlas-bank-core",
    remote: "git@git.atlasbank.example:core/ledger.git",
    readme: "# Atlas Bank ledger\n\nConfidential.\n",
    files: {},
    commits: [["2026-06-10", "feat: Atlas Bank interest engine", 800]],
  },
];

/** The repo the person leaves out: a client's, under an agreement not to talk about it. */
export const LEFT_OUT = "git.atlasbank.example/core/ledger";

/** Makes the repos in `root`, each commit on its own day by whoever made it. */
export function makeRepos(root: string): void {
  for (const { name, remote, readme, files, commits } of REPOS) {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    const git = (args: ReadonlyArray<string>, env: Record<string, string> = {}) =>
      void execFileSync("git", ["-C", dir, ...args], { env: { ...process.env, ...env }, stdio: "pipe" });
    git(["init", "-q", "-b", "main"]);
    git(["config", "user.email", NADIA]);
    git(["config", "user.name", "Nadia Karim"]);
    git(["config", "commit.gpgsign", "false"]);
    if (remote) git(["remote", "add", "origin", remote]);
    for (const [path, text] of Object.entries({ "README.md": readme, ...files }))
      writeFileSync(join(dir, path), text);
    commits.forEach(([day, subject, lines, by = NADIA], n) => {
      const path = join(
        dir,
        "src",
        `part${n}.${/requirements/.test(Object.keys(files).join()) ? "py" : "ts"}`,
      );
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, Array.from({ length: lines }, (_, i) => `x${n}_${i} = ${i}`).join("\n"));
      git(["add", "-A"]);
      const at = `${day}T11:00:00+06:00`;
      git(["commit", "-q", "-m", subject], {
        GIT_AUTHOR_DATE: at,
        GIT_COMMITTER_DATE: at,
        GIT_AUTHOR_EMAIL: by,
      });
    });
  }
}
