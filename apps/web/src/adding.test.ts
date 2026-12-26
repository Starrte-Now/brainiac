import { describe, expect, it, vi } from "vite-plus/test";

import { adder, MAX_BYTES } from "./adding.ts";
import type { Sent } from "./adding.ts";

const file = (name: string, bytes = 3) => new File(["x".repeat(bytes)], name, { type: "application/pdf" });
const huge = (name: string) => Object.defineProperty(file(name), "size", { value: MAX_BYTES + 1 });

/** An adder whose sends wait until the test answers them. */
function held({
  has = () => false,
  online = () => true,
  who = () => "aisha",
}: { has?: (sha: string) => boolean; online?: () => boolean; who?: () => string | undefined } = {}) {
  const waiting = new Map<string, (sent: Sent) => void>();
  const laters: Array<() => void> = [];
  const it = adder({
    send: ({ name }) => new Promise((resolve) => void waiting.set(name, resolve)),
    has,
    online,
    who,
    later: (run) => laters.push(run),
  });
  const answer = async (name: string, sent: Sent = { kind: "added", sha256: name }) => {
    const reply = waiting.get(name);
    if (!reply) throw new Error(`${name} isn't being sent`);
    waiting.delete(name);
    reply(sent);
    await vi.waitFor(() => expect(waiting.has(name)).toBe(false));
    await Promise.resolve();
  };
  const states = () => Object.fromEntries(it.list().map(({ file: { name }, state }) => [name, state.kind]));
  return { it, answer, states, sending: () => [...waiting.keys()], laters };
}

describe("adding many files", () => {
  it("sends three at a time, each with its own end, and the next as soon as one is done", async () => {
    const { it: adding, answer, sending, states } = held();
    const done = adding.add(["a", "b", "c", "d"].map((name) => file(name)));
    expect(sending()).toEqual(["a", "b", "c"]);
    await answer("b", { kind: "refused", why: "No room." });
    expect(sending()).toEqual(["a", "c", "d"]);
    await answer("a");
    await answer("c");
    await answer("d");
    expect((await done).map(({ state }) => state.kind)).toEqual(["added", "failed", "added", "added"]);
    expect(states()).toEqual({ a: "added", b: "failed", c: "added", d: "added" });
  });

  it("holds what was added as the page opened until it's known whose record it is", async () => {
    const record: { owner?: string } = {};
    const { it: adding, answer, sending, states } = held({ who: () => record.owner });
    const done = adding.add([file("a"), file("b")]);
    expect(sending()).toEqual([]);
    expect(states()).toEqual({ a: "waiting", b: "waiting" });
    record.owner = "aisha";
    adding.opened();
    expect(sending()).toEqual(["a", "b"]);
    await answer("a");
    await answer("b");
    expect((await done).map(({ state, who }) => [state.kind, who])).toEqual([
      ["added", "aisha"],
      ["added", "aisha"],
    ]);
  });

  it("never sends an empty file or one that's too large, and says which it was", async () => {
    const { it: adding, sending } = held();
    const [empty, large] = await adding.add([file("empty", 0), huge("video.mov")]);
    expect(sending()).toEqual([]);
    expect(empty?.state).toEqual({ kind: "failed", why: "It's empty.", retry: false });
    expect(large?.state).toMatchObject({ kind: "failed", retry: false });
    adding.retry([large?.id ?? 0]);
    expect(sending()).toEqual([]);
  });

  it("tries one that failed again, and only that one", async () => {
    const { it: adding, answer, sending } = held();
    void adding.add([file("a"), file("b")]);
    await answer("a", { kind: "refused", why: "The upload failed." });
    await answer("b");
    adding.retry(adding.list().map(({ id }) => id));
    expect(sending()).toEqual(["a"]);
  });

  it("knows a file the record already had, and the same file picked twice", async () => {
    const { it: adding, answer } = held({ has: (sha) => sha === "old" });
    void adding.add([file("old"), file("new"), file("copy of new")]);
    await answer("old");
    await answer("new", { kind: "added", sha256: "same" });
    await answer("copy of new", { kind: "added", sha256: "same" });
    expect(adding.list().map(({ state }) => state.kind === "added" && state.again)).toEqual([
      true,
      false,
      true,
    ]);
  });

  it("waits while the connection is gone, then goes on by itself without losing a file", async () => {
    let online = false;
    const { it: adding, answer, sending, states } = held({ online: () => online });
    void adding.add(["a", "b", "c", "d"].map((name) => file(name)));
    for (const name of ["a", "b", "c"]) await answer(name, { kind: "unreachable" });
    expect(adding.paused()).toBe(true);
    expect(sending()).toEqual([]);
    expect(states()).toEqual({ a: "waiting", b: "waiting", c: "waiting", d: "waiting" });
    online = true;
    adding.resume();
    expect(sending()).toEqual(["a", "b", "c"]);
  });

  it("gives up on a file nothing answers for after three tries", async () => {
    const { it: adding, answer, laters, states } = held();
    void adding.add([file("a")]);
    for (let n = 0; n < 3; n++) {
      await answer("a", { kind: "unreachable" });
      laters.shift()?.();
    }
    expect(states()).toEqual({ a: "failed" });
  });

  it("puts away only what has ended", async () => {
    const { it: adding, answer } = held();
    void adding.add([file("a"), file("b")]);
    await answer("a");
    adding.dismiss(adding.list().map(({ id }) => id));
    expect(adding.list().map(({ file: { name } }) => name)).toEqual(["b"]);
  });

  it("sends nothing more once the person signs out, and forgets what was in line", async () => {
    const { it: adding, answer, sending } = held();
    void adding.add(["a", "b", "c", "d"].map((name) => file(name)));
    adding.stop();
    await answer("a");
    expect(sending()).toEqual(["b", "c"]);
    expect(adding.list()).toEqual([]);
    expect(await adding.add([file("e")])).toEqual([]);
  });

  it("never puts one person's file in the record of whoever signed in after them", async () => {
    let who = "aisha";
    const { it: adding, answer, sending } = held({ who: () => who });
    void adding.add(["a", "b", "c", "d"].map((name) => file(name)));
    who = "tomas";
    await answer("a");
    expect(sending()).not.toContain("d");
    expect(adding.list().find(({ file: { name } }) => name === "d")?.state).toMatchObject({
      kind: "failed",
      retry: false,
    });
  });
});
