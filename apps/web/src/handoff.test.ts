// The "Your Claude" checklist for every state of a file the record reports, for a connection that reaches the file
// and one that doesn't: what it asks of the person, and when the prompt is offered.
import { describe, expect, it } from "vite-plus/test";

import { ready, showsConnections, stepsFor, type Access, type Reach } from "./handoff.ts";

const connection = (sees: boolean): Access => ({
  id: "c1",
  name: "claude.ai",
  connectedAt: 0,
  lastUsed: null,
  sensitive: sees,
  sees,
});
const text = (over: Partial<Extract<Reach, { via: "text" }>> = {}): Reach => ({
  via: "text",
  confirmed: true,
  reading: "done",
  pages: 2,
  whole: true,
  ...over,
});
const photo = (over: Partial<Extract<Reach, { via: "photo" }>> = {}): Reach => ({
  via: "photo",
  scan: false,
  shared: false,
  ...over,
});
/** Each step as [done, title, action], and whether the prompt is offered. */
const shown = (reach: Reach, sees: boolean) => {
  const steps = stepsFor(reach, connection(sees));
  return {
    steps: steps.map((s) => [s.done, s.title, s.action ?? null]),
    prompt: ready(steps, "a prompt"),
  };
};

describe("the Your Claude checklist", () => {
  it("asks a connection that can't reach the file for the grant first, and offers no prompt until all is done", () => {
    expect(shown(text({ confirmed: false, reading: "pending", pages: 0 }), false)).toEqual({
      steps: [
        [false, "Can't see sensitive notes", "grant"],
        [false, "Confirm what this file is", null],
        [false, "Reading its text", null],
      ],
      prompt: false,
    });
    expect(shown(text(), false).prompt).toBe(false);
    expect(shown(text(), true)).toEqual({
      steps: [
        [true, "Can reach this file", null],
        [true, "Text read", null],
      ],
      prompt: true,
    });
  });

  it("offers reading again after a failure, and says a searched-only file is found by search", () => {
    expect(shown(text({ reading: "failed", pages: 0 }), true).steps).toEqual([
      [true, "Can reach this file", null],
      [false, "Couldn't read it", "retry"],
    ]);
    expect(shown(text({ whole: false }), true)).toEqual({
      steps: [
        [true, "Can reach this file", null],
        [true, "Text in search", null],
      ],
      prompt: true,
    });
    // Read and empty: nothing to hand over, so no grant is asked for either.
    expect(shown(text({ pages: 0 }), false)).toEqual({
      steps: [[false, "No text in it", null]],
      prompt: false,
    });
  });

  it("asks for the share before a photo is ready, and never a grant for one no model takes", () => {
    expect(shown(photo(), true)).toEqual({
      steps: [
        [true, "Can reach this file", null],
        [false, "Let your Claude see this photo", null],
      ],
      prompt: false,
    });
    expect(shown(photo({ shared: true, scan: true }), true).prompt).toBe(true);
    // Scan steps carry no caveat once PDFs without page images are reported unreadable instead.
    expect(stepsFor(photo({ shared: false, scan: true }), connection(true))[1]?.detail).toBe(
      `Turn on "Let your Claude see it" above.`,
    );
    expect(stepsFor(photo({ shared: true, scan: true }), connection(true))[1]?.detail).toBe(
      "Background filing runs don't get it.",
    );
    for (const [unreadable, title] of [
      ["type", "Models don't read this kind of picture"],
      ["size", "Too large for a model"],
      ["pages", "No page images Brainiac can hand over"],
    ] as const) {
      expect(shown(photo({ scan: unreadable === "pages", unreadable }), false)).toEqual({
        steps: [[false, title, null]],
        prompt: false,
      });
    }
    expect(stepsFor(photo({ scan: true, unreadable: "pages" }), connection(false))[0]?.detail).toBe(
      "Tell your Claude what it shows, or upload its pages as JPEGs or PNGs.",
    );
    expect(
      showsConnections({
        reach: photo({ scan: true, unreadable: "pages" }),
        connections: [connection(false)],
      }),
    ).toBe(false);
    expect(
      showsConnections({
        reach: photo({ scan: true, unreadable: "pages" }),
        connections: [connection(true)],
      }),
    ).toBe(true);
    // A vaulted PDF awaiting its first read shows pending/failed reading with retry rather than asking to share.
    expect(shown(photo({ scan: true, reading: "pending" }), true)).toEqual({
      steps: [
        [true, "Can reach this file", null],
        [false, "Checking its pages", null],
      ],
      prompt: false,
    });
    expect(shown(photo({ scan: true, reading: "failed" }), true)).toEqual({
      steps: [
        [true, "Can reach this file", null],
        [false, "Couldn't read it", "retry"],
      ],
      prompt: false,
    });
  });

  it("with no connection picked, shows only what the file needs", () => {
    expect(
      stepsFor(text({ confirmed: false, reading: "pending", pages: 0 }), undefined).map((s) => s.title),
    ).toEqual(["Confirm what this file is", "Reading its text"]);
  });

  it("lists connections for a file no agent can get only while one sees sensitive notes, to stop it there", () => {
    const vault: Reach = { via: "none", why: "secret" };
    const view = (sensitive: readonly boolean[]) => ({
      reach: vault,
      connections: sensitive.map((s, i) => ({ ...connection(s), id: `c${i}` })),
    });
    expect(showsConnections(view([]))).toBe(false);
    expect(showsConnections(view([false, false]))).toBe(false);
    expect(showsConnections(view([false, true]))).toBe(true);
    expect(showsConnections({ reach: text(), connections: [] })).toBe(true);
  });

  it("never asks for a grant for a vault document or a type nobody reads", () => {
    expect(shown({ via: "none", why: "secret" }, false).steps).toEqual([
      [false, "Its text never reaches agents", null],
    ]);
    expect(shown({ via: "none", why: "unsupported" }, false).steps).toEqual([
      [false, "Brainiac can't read this kind of file", null],
    ]);
  });
});
