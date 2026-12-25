// What a kill leaves, at every step of every kind of write. The folder is copied at that instant, which is exactly
// what a killed process leaves, and a new daemon starts on the copy.
import { Database } from "bun:sqlite";

import { deepStrictEqual as same, equal, ok } from "node:assert/strict";
import { cpSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { bunSql } from "@kipi/base/bun";
import { parseNote } from "@kipi/core";
import type { ServerMessage } from "@kipi/core";

import { Daemon } from "../src/daemon.ts";
import type { DaemonOptions } from "../src/daemon.ts";
import { walkVault } from "../src/disk.ts";
import type { Disk } from "../src/disk.ts";
import { TestRecord } from "./record.ts";

const A = "01M6AAAAAAAAAAAAAAAAAAAAA1";
const B = "01M6AAAAAAAAAAAAAAAAAAAAA2";
const C = "01M6AAAAAAAAAAAAAAAAAAAAA3";
const NEW = "---\ntype: Note\ntitle: New\n---\njust saved\n";

interface Room {
  readonly record: TestRecord;
  readonly root: string;
}
const at = (root: string, path: string) => join(root, path);
const read = (root: string, path: string) =>
  existsSync(at(root, path)) ? readFileSync(at(root, path), "utf8") : undefined;
const line = (text: string, more: string) => `${text}${more}\n`;

interface Scenario {
  /** Makes the daemon write. */
  readonly begin: (room: Room) => void;
  /** Runs once, as the daemon is about to put its file in place: a save that lands at the worst moment. */
  readonly during?: (room: Room) => void;
  /** The file the person then saves again or deletes. */
  readonly file: string;
  /** What must be in the record in the end, if they do nothing more, and what was saved `during`. */
  readonly keeps: ReadonlyArray<string>;
  readonly notes: number;
  /** Written at `file` before the next start when nothing is there, in place of saving it again. */
  readonly makes?: string;
  /** What they may do that disagrees with the site, which Kipi asks about rather than settles. */
  readonly disagrees?: ReadonlyArray<After>;
  /** Whether deleting the file they see deletes its note, rather than a write nobody has seen yet. */
  readonly deletes?: boolean;
}

export const AFTER = ["nothing", "saves again", "deletes it"] as const;
export type After = (typeof AFTER)[number];

export const SCENARIOS: Readonly<Record<string, Scenario>> = {
  "a new file": {
    begin: ({ root }) => writeFileSync(at(root, "notes/new.md"), NEW),
    file: "notes/new.md",
    keeps: ["just saved"],
    notes: 4,
    deletes: true,
  },
  "a new file saved again meanwhile": {
    begin: ({ root }) => writeFileSync(at(root, "notes/new.md"), NEW),
    during: ({ root }) => writeFileSync(at(root, "notes/new.md"), line(NEW, "saved meanwhile")),
    file: "notes/new.md",
    keeps: ["saved meanwhile"],
    notes: 4,
    deletes: true,
  },
  "a copy of a note": {
    begin: ({ root }) =>
      writeFileSync(at(root, "notes/copy.md"), line(read(root, "notes/a.md")!, "in the copy")),
    file: "notes/copy.md",
    keeps: ["in the copy"],
    notes: 4,
    deletes: true,
  },
  "an edit from the site": {
    begin: ({ record }) =>
      record.site({
        op: "patch",
        noteId: A,
        baseRev: 1,
        ops: [{ op: "set", path: ["status"], value: "from the site" }],
      }),
    file: "notes/a.md",
    keeps: ["from the site"],
    notes: 3,
    disagrees: ["deletes it"],
  },
  "an edit from the site, saved here meanwhile": {
    begin: ({ record }) =>
      record.site({
        op: "patch",
        noteId: A,
        baseRev: 1,
        ops: [{ op: "set", path: ["status"], value: "from the site" }],
      }),
    during: ({ root }) =>
      writeFileSync(at(root, "notes/a.md"), line(read(root, "notes/a.md")!, "saved meanwhile")),
    file: "notes/a.md",
    keeps: ["from the site", "saved meanwhile"],
    notes: 3,
    disagrees: ["deletes it"],
  },
  "a save here": {
    begin: ({ root }) => writeFileSync(at(root, "notes/a.md"), line(read(root, "notes/a.md")!, "saved here")),
    file: "notes/a.md",
    keeps: ["saved here"],
    notes: 3,
    deletes: true,
  },
  "a delete from the site": {
    begin: ({ record }) => record.site({ op: "delete", noteId: B, baseRev: 1 }),
    file: "notes/b.md",
    keeps: [],
    notes: 2,
    disagrees: ["saves again"],
  },
  "a move from the site": {
    begin: ({ record }) => record.site({ op: "move", noteId: A, baseRev: 1, path: "notes/moved.md" }),
    file: "notes/moved.md",
    keeps: ["start"],
    notes: 3,
  },
  "a move from the site to where the person makes a file meanwhile": {
    begin: ({ record }) => record.site({ op: "move", noteId: A, baseRev: 1, path: "notes/moved.md" }),
    file: "notes/moved.md",
    keeps: ["start"],
    notes: 3,
    makes: "---\ntype: Note\ntitle: Other\n---\nanother file\n",
    disagrees: ["saves again"],
  },
  "a rename that changes only the case": {
    begin: ({ record }) => record.site({ op: "move", noteId: A, baseRev: 1, path: "notes/A.md" }),
    file: "notes/A.md",
    keeps: ["start"],
    notes: 3,
  },
  "a new note from the site": {
    begin: ({ record }) =>
      record.site({
        op: "create",
        path: "notes/site.md",
        raw: `---\nid: 01M6AAAAAAAAAAAAAAAAAAAAA9\ntype: Note\ntitle: Site\n---\nfrom the site\n`,
        class: "normal",
      }),
    file: "notes/site.md",
    keeps: ["from the site"],
    notes: 4,
  },
};

/** Windows' swap: the old file goes to its spare name, and only then the new one takes its place. */
const inTwo =
  (step: () => void): NonNullable<Disk["exchange"]> =>
  (from, to, spare) => {
    if (!existsSync(to)) return "missing";
    renameSync(to, spare);
    step();
    renameSync(from, to);
    step();
    renameSync(spare, from);
    return "done";
  };

const start = (room: Room, options: Partial<DaemonOptions> = {}) =>
  Daemon.start({
    root: room.root,
    deviceId: "laptop",
    connect: room.record.connect,
    debounceMs: 1,
    sweepMs: 40,
    ...options,
  });

/** The longest any wait for the two sides took, in ms. Windows in CI takes over seven seconds on a good run. */
export let slowest = 0;
async function until(done: () => boolean, ms = 30_000): Promise<boolean> {
  const began = Date.now();
  while (!done() && Date.now() < began + ms) await Bun.sleep(2);
  slowest = Math.max(slowest, Date.now() - began);
  return done();
}

const live = (record: TestRecord) =>
  record.sql.all<{ id: string; path: string; raw: string }>(
    "SELECT id, path, raw FROM notes WHERE deletedAt IS NULL",
  );
/** What `kipi search` finds offline: its own database, which a kill can leave ahead of the rest. */
const indexed = (root: string) => {
  const db = new Database(at(root, ".kipi/index.db"));
  try {
    return bunSql(db).all<{ id: string; path: string }>("SELECT id, path FROM notes ORDER BY id");
  } finally {
    db.close();
  }
};
const inFolder = (root: string) =>
  walkVault(root).filter((path) => !/^(?:AGENTS|CLAUDE|INDEX)\.md$|(?:^|\/)CONTEXT\.md$/.test(path));

/** The two sides hold the same notes under the same names. */
const agree = ({ record, root }: Room) => {
  const notes = live(record);
  return (
    inFolder(root).toSorted().join() ===
      notes
        .map((note) => note.path)
        .toSorted()
        .join() && notes.every((note) => read(root, note.path) === note.raw)
  );
};

/** Kills a daemon at its nth step there and starts another. Answers whether there was an nth step. */
export async function kill(
  scenario: Scenario,
  n: number,
  after: After,
  twoSteps: boolean,
  folder: () => string,
): Promise<boolean> {
  const record = new TestRecord();
  for (const [id, path] of [
    [A, "notes/a.md"],
    [B, "notes/b.md"],
    [C, "notes/c.md"],
  ] as const)
    record.seed(id, path, "start\n");
  const room = { record, root: folder() };
  const left = { record, root: folder() };
  let [armed, dead, steps, interrupted] = [false, false, 0, false];
  const passed: Array<string> = [];
  const step = (name?: string) => {
    if (!armed || dead) return;
    if (name === "temp" && scenario.during && !interrupted) {
      interrupted = true;
      scenario.during(room);
    }
    passed.push(name ?? "halfway");
    if (++steps !== n) return;
    dead = true;
    cpSync(room.root, left.root, { recursive: true, filter: (path) => !path.endsWith("-shm") });
  };
  const daemon = await start(room, {
    disk: { step: (name) => step(name), ...(twoSteps && { exchange: inTwo(step) }) },
    // From then on this daemon is dead: nothing it sends arrives, and it hears nothing.
    connect: (events) => {
      const link = record.connect({
        ...events,
        message: (message: ServerMessage) => {
          if (!dead) events.message(message);
        },
      });
      return {
        send: (message) => {
          if (!dead) link.send(message);
        },
        close: () => link.close(),
      };
    },
  });
  ok(await until(() => agree(room)), "the first sync");
  armed = true;
  scenario.begin(room);
  await until(() => dead || (agree(room) && daemon.client.state.pending.length === 0 && steps > 0), 1_500);
  await Bun.sleep(dead ? 0 : 15);
  armed = false;
  daemon.stop();
  if (!dead) return false;

  const seen = read(left.root, scenario.file);
  if (after === "saves again") {
    const base = seen ?? scenario.makes ?? (scenario.file === "notes/new.md" ? NEW : undefined);
    if (base === undefined) return true;
    writeFileSync(at(left.root, scenario.file), line(base, "saved again"));
  }
  if (after === "deletes it") {
    if (seen === undefined) return true;
    rmSync(at(left.root, scenario.file));
  }
  for (const time of ["first", "second"]) {
    const again = await start(left);
    const settled = () => agree(left) && again.client.state.pending.length === 0;
    const asks = scenario.disagrees?.includes(after) ?? false;
    const did = await until(() => settled() || (asks && again.client.state.blocked.size > 0));
    if (did) await Bun.sleep(8);
    const where = `on the ${time} start after ${passed.slice(-8).join()}: ${JSON.stringify({ folder: Object.fromEntries(inFolder(left.root).map((path) => [path, read(left.root, path)])), record: live(record), pending: again.client.state.pending.length, blocked: [...again.client.state.blocked.values()].flat().map((b) => b.reason) })}`;
    try {
      if (!asks) {
        ok(did && settled(), `the two sides agree ${where}`);
        same([...again.client.state.blocked.values()].flat(), [], `nothing is refused ${where}`);
      }
      same(
        readdirSync(at(left.root, "notes")).filter((name) => name.startsWith(".")),
        [],
        `nothing is left behind ${where}`,
      );
      if (!asks)
        same(
          indexed(left.root),
          live(record)
            .map(({ id, path }) => ({ id, path }))
            .toSorted((a, b) => (a.id < b.id ? -1 : 1)),
          `offline search holds the same notes ${where}`,
        );
      const text = live(record)
        .map((note) => note.raw)
        .join("\n");
      const ids = live(record).map((note) => parseNote(note.raw).data["id"]);
      equal(new Set(ids).size, ids.length, `each note has its own id ${where}`);
      if (after === "deletes it" && scenario.deletes)
        equal(live(record).length, scenario.notes - 1, `the delete stands ${where}`);
      if (after === "nothing") {
        for (const kept of scenario.keeps.filter((said) => interrupted || said !== "saved meanwhile"))
          ok(text.includes(kept), `"${kept}" is kept ${where}`);
        equal(live(record).length, scenario.notes, `as many notes as there should be ${where}`);
      }
      ok(
        [A, C].every((id) => live(record).some((note) => note.id === id)) || after === "deletes it",
        `no note is deleted ${where}`,
      );
      if (after === "saves again") {
        const here = asks ? (read(left.root, scenario.file) ?? "") : "";
        ok((text + here).includes("saved again"), `the last save is kept ${where}`);
      }
    } finally {
      again.stop();
    }
  }
  return true;
}
