import { describe, expect, it } from "vite-plus/test";

import { decodeRefusal, decodeServerMessage } from "./protocol.ts";
import type { PlanItem, ServerMessage } from "./protocol.ts";

const item: PlanItem = {
  noteId: "01JFIXTURE0000000000000001",
  baseRev: 2,
  path: "facts/education/bsc.md",
  class: "normal",
  patch: {
    fields: { cgpa: { before: 3.7, after: 3.74 }, tags: { after: ["final", { term: 8 }] } },
    live: { before: true, after: false },
  },
};

describe("server messages", () => {
  it("decode as the record sent them, plan items included", () => {
    const sent: ReadonlyArray<ServerMessage> = [
      {
        type: "welcome",
        clientId: "tab",
        highWater: 3,
        ackedUpTo: 1,
        connection: { level: "read", sensitive: false, holdDays: 0 },
        manifest: null,
      },
      {
        type: "snapshot",
        seq: 3,
        notes: [
          { noteId: "a", seq: 2, deleted: false, rev: 2, path: "a.md", raw: "---\n---\n", class: "normal" },
          { noteId: "b", seq: 3, deleted: true, withheld: true },
        ],
        attempt: null,
      },
      {
        type: "result",
        clientId: "tab",
        clientSeq: 1,
        changeId: "change",
        ok: false,
        needsApproval: { planHash: "hash", items: [item] },
      },
      { type: "result", clientId: "tab", clientSeq: 2, changeId: "refused", ok: false, error: "Denied" },
      { type: "files" },
    ];
    expect(sent.map((message) => decodeServerMessage(JSON.stringify(message)))).toEqual(sent);
  });

  it("refuse text that isn't one, or a plan whose patch isn't a diff", () => {
    const broken = { ...item, patch: { fields: { cgpa: "3.74" } } };
    const texts = [
      "{",
      JSON.stringify({ type: "welcome", clientId: "tab" }),
      JSON.stringify({
        type: "result",
        clientId: "tab",
        clientSeq: 1,
        changeId: "change",
        ok: false,
        needsApproval: { planHash: "hash", items: [broken] },
      }),
    ];
    expect(texts.map((text) => "invalid" in decodeServerMessage(text))).toEqual([true, true, true]);
  });
});

describe("refusals", () => {
  it("decode each envelope the Worker sends, and nothing else", () => {
    const sent = [
      { error: "Send the page's url." },
      { conflict: true, error: "The note changed." },
      { needsPasskey: true, error: "Confirm with your passkey to approve this." },
      { needsApproval: true, challenge: "challenge", host: "campus.tum.de" },
      { needsApproval: true, error: "Your review session doesn't cover this change." },
      { needsApproval: true, planHash: "hash", items: [item] },
    ];
    expect(sent.map(decodeRefusal)).toEqual(sent);
    expect(decodeRefusal({ ok: true })).toBeUndefined();
    expect(decodeRefusal({ needsApproval: true, planHash: "hash", items: [{}] })).toBeUndefined();
    expect(
      decodeRefusal({ needsApproval: true, error: "Denied", planHash: "hash", items: null }),
    ).toBeUndefined();
  });
});
