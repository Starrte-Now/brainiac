import { DAY_MS, mutate } from "@kipi/base";
import { parseNote, patch } from "@kipi/core";
import { describe, expect, it } from "vite-plus/test";

import { addLine, setField, World } from "./sim.ts";
import type { Device } from "./sim.ts";

const A = "01M6AAAAAAAAAAAAAAAAAAAAA1";

function start() {
  const world = new World();
  world.seed(A, "notes/a.md");
  const laptop = world.device("laptop");
  const phone = world.device("phone");
  world.settle();
  return { world, laptop, phone };
}

const field = (world: World, key: string) => parseNote(world.note(A)?.raw ?? "").data[key];
const revisions = (world: World) =>
  world.sql.all<{ raw: string }>("SELECT raw FROM revisions WHERE noteId = ?", A);

function expectConverged(world: World, ...devices: Array<Device>) {
  const live = world.live();
  for (const d of devices) {
    expect(d.client.state.pending, d.name).toEqual([]);
    expect(
      new Map([...d.client.state.remote].map(([id, n]) => [id, { rev: n.rev, raw: n.raw }])),
      d.name,
    ).toEqual(live);
  }
}

function reset(laptop: Device) {
  const [first] = laptop.client.state.pending;
  laptop.client.receive({
    type: "reset",
    clientId: laptop.client.state.clientId,
    clientSeq: first?.clientSeq ?? 0,
    reason: "test",
  });
}

const copy = (device: Device) => structuredClone(device.client.state);

describe("sync chaos", () => {
  it("a tab deletes while the laptop is offline, and the same tombstone restores to every device", () => {
    const { world, laptop, phone } = start();
    const tab = world.device("tab");
    world.settle();
    const before = tab.client.working(A);
    world.disconnect(laptop);
    tab.client.delete(A, tab.client.state.remote.get(A)!.rev);
    world.up(tab);
    world.down(phone);
    expect(phone.client.working(A)).toBeUndefined();
    expect(laptop.client.working(A)).toBe(before);
    world.settle();
    expectConverged(world, tab, phone, laptop);
    expect(laptop.client.working(A)).toBeUndefined();

    tab.client.restore(A, world.note(A)!.rev);
    world.settle();
    expectConverged(world, tab, phone, laptop);
    expect(laptop.client.state.remote.get(A)).toMatchObject({ raw: before, path: "notes/a.md" });
  });

  it("a tab's offline delete turns into a proposal if another tab edits the note first", () => {
    const { world, laptop: tab, phone } = start();
    world.disconnect(tab);
    tab.client.delete(A, tab.client.state.remote.get(A)!.rev);
    setField(phone, A, "title", "Changed while the tab was offline");
    world.up(phone);
    world.settle();
    expectConverged(world, tab, phone);
    expect(field(world, "title")).toBe("Changed while the tab was offline");
    const proposalId = tab.client.state.blocked.get(A)?.[0]?.proposalId;
    expect(world.sql.all("SELECT kind, status FROM proposals WHERE id = ?", proposalId ?? "")).toEqual([
      { kind: "conflict", status: "open" },
    ]);
  });

  it("a tab's revision-based delete cannot remove a note moved with unchanged text", () => {
    const { world, laptop: tab, phone } = start();
    const seen = tab.client.state.remote.get(A)!;
    world.disconnect(tab);
    tab.client.delete(A, seen.rev);
    phone.client.move(A, "filed/a.md");
    world.up(phone);
    world.settle();
    expectConverged(world, tab, phone);
    expect(world.note(A)).toMatchObject({ path: "filed/a.md", raw: seen.raw, deletedAt: null });
    expect(tab.client.state.blocked.get(A)?.[0]?.proposalId).toBeDefined();
  });

  it("restores beside the new occupant of a taken path, and removes an expired restore option", () => {
    const { world, laptop: tab, phone } = start();
    tab.client.delete(A);
    world.settle();
    const deleted = world.note(A)!;
    const other = "01M6AAAAAAAAAAAAAAAAAAAAA2";
    world.seed(other, deleted.path);
    world.settle();

    tab.client.restore(A, deleted.rev);
    world.settle();
    expect(tab.client.state.blocked.get(A)?.[0]?.restoreFailure).toEqual({
      path: "notes/a-restored-1.md",
      rename: 1,
    });
    expect(world.note(A)?.deletedAt).not.toBeNull();
    tab.client.restore(A, deleted.rev, 1);
    world.settle();
    expectConverged(world, tab, phone);
    expect(world.note(other)?.path).toBe(deleted.path);
    expect(world.note(A)).toMatchObject({ deletedAt: null, path: "notes/a-restored-1.md" });

    tab.client.delete(A);
    world.settle();
    const expired = world.note(A)!;
    world.later(30 * DAY_MS);
    tab.client.restore(A, expired.rev);
    world.settle();
    expect(world.note(A)).toBeUndefined();
    expect(tab.client.state.blocked.get(A)?.[0]?.restoreFailure).toEqual({ gone: true });
  });

  it("applies reordered and repeated mutations once, in order", () => {
    const { world, laptop } = start();
    setField(laptop, A, "status", "one");
    setField(laptop, A, "title", "two");
    const first = structuredClone(laptop.link.up[0]!);
    world.up(laptop, 1);
    world.up(laptop, 0);
    world.settle();
    laptop.link.up.push(first);
    world.settle();
    expect([field(world, "status"), field(world, "title")]).toEqual(["one", "two"]);
    expect(revisions(world)).toHaveLength(3);
    expectConverged(world, laptop);
  });

  it("repairs a week-old backup without applying anything twice or reverting newer edits", () => {
    const { world, laptop, phone } = start();
    world.disconnect(laptop);
    setField(laptop, A, "status", "draft");
    const backup = copy(laptop);
    const oldId = backup.clientId;
    world.settle();
    setField(phone, A, "status", "final");
    setField(laptop, A, "title", "renamed");
    world.settle();

    world.retire(laptop);
    const restored = world.device("laptop", backup);
    world.settle();
    expect(restored.client.state.clientId).not.toBe(oldId);
    expect([field(world, "status"), field(world, "title")]).toEqual(["final", "renamed"]);
    const setsDraft = world.sql
      .all<{ patch: string }>("SELECT patch FROM revisions WHERE noteId = ?", A)
      .filter((r) => JSON.parse(r.patch).fields.status?.after === "draft");
    expect(setsDraft).toHaveLength(1);
    expect(restored.client.state.blocked.size).toBe(0);
    expect(world.sql.all("SELECT * FROM proposals")).toEqual([]);
    expectConverged(world, restored, phone);
  });

  it("splits a cloned vault into two identities and keeps both copies' edits", () => {
    const { world, laptop } = start();
    world.disconnect(laptop);
    const clone = world.device("clone", copy(laptop));
    setField(laptop, A, "title", "from the laptop");
    setField(clone, A, "status", "from the clone");
    world.settle();
    expect(laptop.client.state.clientId).not.toBe(clone.client.state.clientId);
    expect([field(world, "title"), field(world, "status")]).toEqual(["from the laptop", "from the clone"]);
    expectConverged(world, laptop, clone);
  });

  it("resets the second of two machines sharing an id while both are online", () => {
    const { world, laptop } = start();
    const other = world.device("other", copy(laptop));
    world.settle();
    setField(laptop, A, "title", "first");
    world.settle();
    setField(other, A, "status", "second");
    world.settle();
    setField(laptop, A, "kind", "third");
    world.settle();
    expect([field(world, "title"), field(world, "status"), field(world, "kind")]).toEqual([
      "first",
      "second",
      "third",
    ]);
    expect(laptop.client.state.clientId).not.toBe(other.client.state.clientId);
    expectConverged(world, laptop, other);
  });

  it("repairs under a new id when its connection is re-issued, edits made offline included", () => {
    const { world, laptop } = start();
    setField(laptop, A, "title", "before");
    world.settle();
    const oldId = laptop.client.state.clientId;
    world.disconnect(laptop);
    setField(laptop, A, "status", "offline");
    laptop.actor = "connection:reissued";
    world.settle();
    expect(laptop.client.state.clientId).not.toBe(oldId);
    expect([field(world, "title"), field(world, "status")]).toEqual(["before", "offline"]);
    expect(laptop.client.state.blocked.size).toBe(0);
    expect(world.sql.all("SELECT actor FROM clients WHERE clientId = ?", oldId)).toEqual([
      { actor: "human" },
    ]);
  });

  it("blocks a refused edit, uses up its number, and keeps going", () => {
    const { world, laptop } = start();
    const good = world.note(A)?.raw ?? "";
    laptop.client.edit(A, "---\nid: [\n---\n");
    laptop.client.edit(A, good.replace("type: Note", "type: Note\nstatus: after"));
    world.settle();
    expect(laptop.client.state.blocked.has(A)).toBe(false);
    expect(field(world, "status")).toBe("after");
    const [client] = world.sql.all<{ highWater: number }>(
      "SELECT highWater FROM clients WHERE clientId = ?",
      laptop.client.state.clientId,
    );
    expect(client?.highWater).toBe(2);
  });

  it("a refused edit stays blocked until an edit made on its text lands, through a chain of them", () => {
    const { world, laptop } = start();
    const broken = "---\nid: [\n---\nhalf\n";
    const worse = `${broken}more\n`;
    laptop.client.edit(A, broken);
    laptop.client.edit(A, worse, broken);
    world.settle();
    expect(laptop.client.state.blocked.get(A)?.length).toBe(2);
    setField(laptop, A, "title", "elsewhere");
    world.settle();
    expect(laptop.client.state.blocked.get(A)?.length).toBe(2);
    const now = world.note(A)?.raw ?? "";
    laptop.client.edit(A, now.replace("type: Note", "type: Note\nstatus: fixed"), worse);
    world.settle();
    expect(laptop.client.state.blocked.has(A)).toBe(false);
  });

  it("a change the record accepted stays in view until its push arrives", () => {
    const { world, laptop } = start();
    setField(laptop, A, "status", "landed");
    const C = "01M6AAAAAAAAAAAAAAAAAAAAA9";
    laptop.client.create(C, "notes/c.md", `---\nid: ${C}\ntype: Note\ntitle: c\n---\n`, "normal");
    while (world.up(laptop));
    for (let step = 0; laptop.link.down.length > 0; step++) {
      world.down(laptop);
      expect(laptop.client.working(A), `after message ${step}`).toContain("status: landed");
      if (laptop.client.state.pending.every((p) => p.noteId !== C))
        expect(laptop.client.working(C)).toBeDefined();
    }
  });

  it("a change the record didn't apply stops showing at the next push", () => {
    const { world, laptop, phone } = start();
    const old = laptop.client.working(A)!;
    laptop.client.delete(A);
    world.settle();
    laptop.client.edit(A, old, old);
    while (world.up(laptop) || world.down(laptop));
    const later = "01M6AAAAAAAAAAAAAAAAAAAAA8";
    phone.client.create(
      later,
      "notes/later.md",
      `---\nid: ${later}\ntype: Note\ntitle: later\n---\n`,
      "normal",
    );
    const heard: Array<string> = [];
    laptop.client.subscribe((ids) => heard.push(...ids));
    world.settle();
    expect(laptop.client.working(A)).toBeUndefined();
    expect(heard).toContain(A);
  });

  it("a conflict stays blocked until the record moves past it", () => {
    const { world, laptop, phone } = start();
    world.disconnect(laptop);
    setField(laptop, A, "status", "laptop");
    setField(phone, A, "status", "phone");
    world.settle();
    expect(laptop.client.state.blocked.get(A)?.at(-1)?.reason).toBe("conflict");
    setField(phone, A, "title", "picked");
    world.settle();
    expect(laptop.client.state.blocked.has(A)).toBe(false);
  });

  it("a clone that connects later never takes the original's result as its own", () => {
    const { world, laptop } = start();
    const before = copy(laptop);
    setField(laptop, A, "title", "from the laptop");
    world.up(laptop);
    world.disconnect(laptop);
    const clone = world.device("clone", before);
    setField(clone, A, "status", "from the clone");
    world.settle();
    expect([field(world, "title"), field(world, "status")]).toEqual(["from the laptop", "from the clone"]);
    expect(clone.client.state.clientId).not.toBe(laptop.client.state.clientId);
    expectConverged(world, laptop, clone);
  });

  it("refuses a create that isn't valid YAML without holding up what comes after it", () => {
    const { world, laptop } = start();
    const B = "01M6BBBBBBBBBBBBBBBBBBBBB1";
    laptop.client.create(B, "notes/b.md", "---\nid: [\n---\n", "normal");
    setField(laptop, A, "status", "after");
    world.settle();
    expect(field(world, "status")).toBe("after");
    expect(laptop.client.state.blocked.get(B)?.at(-1)?.reason).toMatch(/YAML/);
    expectConverged(world, laptop);
  });

  it("keeps an offline edit to a note deleted since whose path another note took", () => {
    const { world, laptop, phone } = start();
    world.disconnect(laptop);
    setField(laptop, A, "title", "offline edit");
    phone.client.delete(A);
    while (world.up(phone) || world.down(phone));
    const B = "01M6BBBBBBBBBBBBBBBBBBBBB1";
    phone.client.create(B, "notes/a.md", `---\nid: ${B}\ntype: Note\n---\n`, "normal");
    while (world.up(phone) || world.down(phone));
    world.settle();
    expect(world.note(A)?.deletedAt).not.toBeNull();
    const kept = laptop.client.state.blocked.get(A)?.at(-1);
    expect(kept?.reason).toMatch(/taken/);
    expect(kept && "raw" in kept.change && kept.change.raw).toContain("offline edit");
    expectConverged(world, laptop, phone);
  });

  it("repair resends a create that already landed as a create, never over edits made since", () => {
    const { world, laptop, phone } = start();
    const C = "01M6CCCCCCCCCCCCCCCCCCCCC1";
    laptop.client.create(C, "notes/c.md", `---\nid: ${C}\ntype: Note\ntitle: orig\n---\n`, "normal");
    world.up(laptop);
    laptop.link.down = laptop.link.down.filter((m) => m.type !== "result");
    while (world.down(laptop) || world.down(phone));
    setField(phone, C, "title", "newer");
    world.up(phone);
    while (world.down(laptop) || world.down(phone));
    laptop.client.receive({
      type: "reset",
      clientId: laptop.client.state.clientId,
      clientSeq: 1,
      reason: "test",
    });
    world.settle();
    expect(parseNote(world.note(C)?.raw ?? "").data["title"]).toBe("newer");
    expect(world.reverts()).toEqual([]);
    expectConverged(world, laptop, phone);
  });

  it("ignores a snapshot overtaken by a newer one", () => {
    const world = new World();
    world.seed(A, "notes/a.md");
    const phone = world.device("phone");
    world.settle();
    const tab = world.device("tab");
    world.connect(tab);
    world.up(tab);
    phone.client.create(
      "01M6BBBBBBBBBBBBBBBBBBBBB1",
      "notes/b.md",
      "---\nid: 01M6BBBBBBBBBBBBBBBBBBBBB1\n---\n",
      "normal",
    );
    world.up(phone);
    tab.client.connect();
    world.up(tab);
    world.down(tab, 4);
    world.down(tab, 2);
    while (world.down(tab));
    world.settle();
    expectConverged(world, tab, phone);
  });

  describe("repair after results were lost", () => {
    const C = "01M6CCCCCCCCCCCCCCCCCCCCC1";
    function landedUnanswered() {
      const { world, laptop, phone } = start();
      laptop.client.create(C, "notes/c.md", `---\nid: ${C}\ntype: Note\ntitle: orig\n---\n`, "normal");
      world.up(laptop);
      laptop.link.down = laptop.link.down.filter((m) => m.type !== "result");
      while (world.down(laptop) || world.down(phone));
      return { world, laptop, phone };
    }
    const title = (world: World) => parseNote(world.note(C)?.raw ?? "").data["title"];

    it("a local delete made before another device's edit still waits for the person", () => {
      const { world, laptop, phone } = landedUnanswered();
      setField(phone, C, "title", "newer");
      world.up(phone);
      while (world.down(laptop) || world.down(phone));
      laptop.client.delete(C);
      reset(laptop);
      world.settle();
      expect([world.note(C)?.deletedAt, title(world)]).toEqual([null, "newer"]);
      expect(laptop.client.state.blocked.get(C)?.at(-1)?.reason).toBe("conflict");
      expectConverged(world, laptop, phone);
    });

    it("an edit and a local undo of it both replay, in order", () => {
      const { world, laptop, phone } = start();
      setField(laptop, A, "title", "temporary");
      world.up(laptop);
      world.disconnect(laptop);
      setField(laptop, A, "title", "notes/a.md");
      reset(laptop);
      world.settle();
      expect(field(world, "title")).toBe("notes/a.md");
      expectConverged(world, laptop, phone);
    });

    it("a create that landed stays deleted when another device deleted it since", () => {
      const { world, laptop, phone } = landedUnanswered();
      phone.client.delete(C);
      world.up(phone);
      while (world.down(laptop) || world.down(phone));
      reset(laptop);
      world.settle();
      expect(world.note(C)?.deletedAt).not.toBeNull();
      expect(world.sql.all("SELECT * FROM proposals")).toEqual([]);
      expectConverged(world, laptop, phone);
    });
  });

  it("ignores an overtaken snapshot even after the record was restored", () => {
    const world = new World();
    world.seed(A, "notes/a.md");
    const phone = world.device("phone");
    world.settle();
    const tab = world.device("tab");
    tab.client.state.cursor = 99;
    world.connect(tab);
    world.up(tab);
    phone.client.create(
      "01M6BBBBBBBBBBBBBBBBBBBBB1",
      "notes/b.md",
      "---\nid: 01M6BBBBBBBBBBBBBBBBBBBBB1\n---\n",
      "normal",
    );
    world.up(phone);
    tab.client.connect();
    world.up(tab);
    world.down(tab, 4);
    world.down(tab, 2);
    while (world.down(tab));
    world.settle();
    expectConverged(world, tab, phone);
  });

  it("refuses YAML that expands past the alias limit, and keeps going", () => {
    const { world, laptop } = start();
    const B = "01M6BBBBBBBBBBBBBBBBBBBBB1";
    const bomb = `---\nid: ${B}\na: &a [x, x, x, x, x, x, x, x, x, x]\n${Array.from(
      { length: 12 },
      (_, i) =>
        `l${i}: &l${i} [${Array(10)
          .fill(i === 0 ? "*a" : `*l${i - 1}`)
          .join(", ")}]`,
    ).join("\n")}\n---\n`;
    laptop.client.create(B, "notes/b.md", bomb, "normal");
    setField(laptop, A, "status", "after");
    world.settle();
    expect(field(world, "status")).toBe("after");
    expect(laptop.client.state.blocked.get(B)?.at(-1)?.reason).toMatch(/can't be read|alias/i);
  });

  it("a restored backup never replays changes that already landed", () => {
    const { world, laptop, phone } = start();
    const C = "01M6CCCCCCCCCCCCCCCCCCCCC1";
    world.disconnect(laptop);
    laptop.client.create(C, "notes/c.md", `---\nid: ${C}\ntype: Note\ntitle: orig\n---\n`, "normal");
    setField(laptop, C, "title", "later");
    setField(laptop, A, "status", "B");
    const backup = copy(laptop);
    world.settle();
    world.disconnect(laptop);
    world.settle();
    phone.client.delete(C);
    setField(phone, A, "status", "A-again");
    world.settle();

    world.retire(laptop);
    const restored = world.device("laptop", backup);
    world.settle();
    expect(world.note(C)?.deletedAt).not.toBeNull();
    expect(field(world, "status")).toBe("A-again");
    expect(world.sql.all("SELECT * FROM proposals")).toEqual([]);
    expectConverged(world, restored, phone);
  });

  it("refuses front-matter that refers to itself, and keeps going", () => {
    const { world, laptop } = start();
    const B = "01M6BBBBBBBBBBBBBBBBBBBBB1";
    laptop.client.create(B, "notes/b.md", `---\nid: ${B}\na: &a [*a]\n---\n`, "normal");
    setField(laptop, A, "status", "after");
    world.settle();
    expect(field(world, "status")).toBe("after");
    expect(laptop.client.state.blocked.get(B)?.at(-1)?.reason).toMatch(/can't be read/);
  });

  it("a restored backup never replays changes the record answered without writing", () => {
    const { world, laptop, phone } = start();
    const C = "01M6CCCCCCCCCCCCCCCCCCCCC1";
    phone.client.create(C, "notes/c.md", `---\nid: ${C}\ntype: Note\n---\n`, "normal");
    world.settle();
    world.disconnect(laptop);
    setField(laptop, A, "status", "B");
    laptop.client.delete(C);
    const backup = copy(laptop);
    setField(phone, A, "status", "B");
    phone.client.delete(C);
    while (world.up(phone) || world.down(phone));
    world.settle();
    world.disconnect(laptop);
    world.settle();
    phone.client.edit(A, patch(phone.client.working(A) ?? "", [{ op: "unset", path: ["status"] }]));
    world.settle();
    const tomb = world.note(C);
    if (!tomb || tomb.deletedAt === null) throw new Error("C should be in the trash");
    mutate(
      world.sql,
      { op: "put", noteId: C, baseRev: tomb.rev, raw: tomb.raw },
      { actor: "site", now: tomb.deletedAt + 1 },
    );
    world.disconnect(phone);
    world.retire(laptop);
    const restored = world.device("laptop", backup);
    world.settle();
    expect(field(world, "status")).toBeUndefined();
    expect(world.note(C)?.deletedAt).toBeNull();
    expectConverged(world, restored, phone);
  });

  it("a laptop offline for 100 days catches up from a snapshot and lands its edits without reverting newer ones", () => {
    const D = "01M6DDDDDDDDDDDDDDDDDDDDD1";
    const world = new World();
    world.seed(A, "notes/a.md");
    world.seed(D, "notes/d.md");
    const laptop = world.device("laptop");
    const phone = world.device("phone");
    world.settle();
    world.disconnect(laptop);
    setField(laptop, A, "title", "offline title");
    addLine(laptop, A, "offline line");
    setField(laptop, D, "status", "offline edit");
    setField(phone, A, "status", "final");
    phone.client.delete(D);
    while (world.up(phone) || world.down(phone));
    world.later(100 * DAY_MS);
    expect(world.sql.all("SELECT * FROM changes")).toEqual([]);
    expect(world.note(D)).toBeUndefined();

    const snapshots: Array<number> = [];
    const receive = laptop.client.receive.bind(laptop.client);
    laptop.client.receive = (message) => {
      if (message.type === "snapshot") snapshots.push(message.seq);
      receive(message);
    };
    world.settle();
    expect(snapshots.length).toBeGreaterThan(0);
    expect([field(world, "title"), field(world, "status")]).toEqual(["offline title", "final"]);
    expect(world.note(A)?.raw).toContain("offline line");
    const kept = laptop.client.state.blocked.get(D)?.at(-1);
    expect(kept && "raw" in kept.change && kept.change.raw).toContain("offline edit");
    expect(world.reverts()).toEqual([]);
    expectConverged(world, laptop, phone);
  });

  it("an unacknowledged edit whose note was deleted before reconnect never resurrects on hello replay", () => {
    const world = new World();
    world.seed(A, "notes/a.md");
    const laptop = world.device("laptop");
    const phone = world.device("phone");
    world.settle();

    // Laptop sends an edit, record applies it (rev 2), but laptop disconnects before receiving the result.
    setField(laptop, A, "status", "rev2");
    world.up(laptop);
    world.disconnect(laptop);
    // Phone catches up to rev 2 and deletes A (rev 3).
    world.settle();
    phone.client.delete(A);
    world.settle();
    expect(world.note(A)?.deletedAt).not.toBeNull();

    // Laptop reconnects: hello delivers changesSince (deleted) followed by the stored result (ok: true, rev: 2).
    world.connect(laptop);
    world.settle();
    expect(laptop.client.working(A)).toBeUndefined();
    expectConverged(world, laptop, phone);
  });
});
