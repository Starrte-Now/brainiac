// @vitest-environment happy-dom
import type { Manifest } from "@kipi/core";
import type { FileItem } from "./record.ts";
import { emptyState, SyncClient } from "@kipi/sync";
import type { Store } from "@kipi/sync";
import { createElement, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const slots: Array<{ name: string; released: boolean }> = [];
let releasedOnce: () => void = () => {};
vi.mock("@kipi/sync/browser", () => ({
  openTabStore: async (name: string) => {
    const slot = { name, released: false };
    slots.push(slot);
    const store: Store = { load: async () => undefined, write: async () => {} };
    return {
      store,
      release: async () => {
        slot.released = true;
        releasedOnce();
      },
    };
  },
}));

const sockets: Array<string> = [];
class FakeSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  readyState = 0;
  constructor(url: string) {
    super();
    sockets.push(url);
  }
  send(_data: string) {}
  close() {}
}

afterEach(() => vi.unstubAllGlobals());

describe("record", () => {
  it("opens and connects nothing for a session that answers after sign-out", async () => {
    localStorage.setItem("kipi:user", "ada");
    const session = Promise.withResolvers<Response>();
    const asked = Promise.withResolvers<void>();
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubGlobal("fetch", async (path: string) => {
      if (path !== "/api/session") return Response.json({});
      asked.resolve();
      return session.promise;
    });
    const { start } = await import("./record.ts");

    const starting = start();
    await asked.promise;
    expect(slots).toEqual([{ name: "kipi:ada", released: false }]);
    const released = new Promise<void>((resolve) => void (releasedOnce = resolve));
    // oxlint-disable-next-line unicorn/require-post-message-target-origin
    new BroadcastChannel("kipi:session").postMessage("signed-out");
    await released;

    session.resolve(Response.json({ user: "someone-else" }));
    await starting;
    expect(slots).toEqual([{ name: "kipi:ada", released: true }]);
    expect(sockets).toEqual([]);
  });
});

describe("review saves", () => {
  it("are live only once the record answered, and go on the revision shown, not one that arrived since", async () => {
    vi.resetModules();
    localStorage.setItem("kipi:user", "ada");
    const ID = "01M6AGSCW0VCVQ4638KZVD05RK";
    const opened: Array<EventTarget & { sent: Array<string>; readyState: number }> = [];
    class Socket extends FakeSocket {
      sent: Array<string> = [];
      constructor(url: string) {
        super(url);
        opened.push(this);
      }
      override send(data: string) {
        this.sent.push(data);
      }
    }
    const posted: Array<unknown> = [];
    vi.stubGlobal("WebSocket", Socket);
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (path === "/api/session") return Response.json({ user: "ada" });
      if (path === "/api/schema") return Response.json({ manifest: null });
      if (path === "/api/files") return Response.json({ files: [] });
      if (path === "/api/proposals") return Response.json({ proposals: [] });
      if (typeof init?.body !== "string") throw new Error("Expected JSON");
      posted.push(JSON.parse(init.body));
      return Response.json({ rev: 4 });
    });
    const record = await import("./record.ts");
    await record.start();
    const [socket] = opened;
    if (!socket) throw new Error("no socket");
    socket.readyState = 1;
    socket.dispatchEvent(new Event("open"));
    const early = { rev: 1, raw: "" };
    expect(await record.saveReviewed(ID, (raw) => `${raw}x`, "nonce", early)).toHaveProperty("error");
    const hello = JSON.parse(socket.sent.at(-1) ?? "{}");
    const push = (data: unknown) =>
      socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) }));
    const state = (rev: number, raw: string) => ({
      noteId: ID,
      seq: rev,
      deleted: false,
      rev,
      path: "facts/roles/a.md",
      raw,
      class: "normal",
    });
    push({ type: "snapshot", seq: 1, notes: [], attempt: hello.attempt - 1 });
    expect(await record.saveReviewed(ID, (raw) => `${raw}x`, "nonce", early)).toHaveProperty("error");
    push({ type: "snapshot", seq: 2, notes: [state(2, "---\ntitle: A\n---\n")], attempt: hello.attempt });

    const shown = record.reviewBase(ID);
    expect(shown).toMatchObject({ rev: 2, raw: "---\ntitle: A\n---\n" });
    push({ type: "changes", from: 2, to: 3, items: [state(3, "---\ntitle: B\n---\n")] });
    if (!shown) return;
    expect(await record.saveReviewed(ID, (raw) => raw.replace("A", "A!"), "nonce", shown)).toEqual({
      rev: 4,
      raw: "---\ntitle: A!\n---\n",
    });
    expect(posted).toEqual([{ raw: "---\ntitle: A!\n---\n", baseRev: 2, review: "nonce" }]);

    vi.stubGlobal("fetch", async () => new Response("<html>Sign in</html>"));
    const unconfirmed = await record.saveReviewed(ID, (raw) => `${raw}more`, "nonce", shown);
    expect(unconfirmed).toHaveProperty("error");
    expect(record.reviewBase(ID)?.rev).toBe(4);
  });
});

describe("the manifest and the file list", () => {
  it("are read again when the record says they changed, when the tab comes back online, and once live after a failed read", async () => {
    vi.resetModules();
    localStorage.setItem("kipi:user", "ada");
    const opened: Array<FakeSocket & { sent: Array<string> }> = [];
    class Socket extends FakeSocket {
      sent: Array<string> = [];
      constructor(url: string) {
        super(url);
        opened.push(this);
      }
      override send(data: string) {
        this.sent.push(data);
      }
    }
    let types: Manifest["types"] = { Fact: { version: 1, fields: {} } };
    let schemaReads = 0;
    let listed: Array<FileItem> = [];
    vi.stubGlobal("WebSocket", Socket);
    vi.stubGlobal("fetch", async (path: string) => {
      if (path === "/api/session") return Response.json({ user: "ada" });
      if (path === "/api/schema") {
        if (++schemaReads === 1) throw new TypeError("Failed to fetch");
        return Response.json({ manifest: { schema_version: 1, types } });
      }
      return Response.json({ files: listed, proposals: [] });
    });
    const record = await import("./record.ts");
    const waits: Array<[string, () => void]> = [];
    const shows = (type: string) => new Promise<void>((resolve) => void waits.push([type, resolve]));
    function Probe() {
      const { manifest, files } = record.useRecord();
      const has = manifest?.types ?? {};
      // oxlint-disable-next-line @nkzw/require-use-effect-arguments -- the probe checks after every render.
      useEffect(() => {
        for (const [type, resolve] of waits)
          if (type in has || files.some((file) => file.name === type)) resolve();
      });
      return null;
    }
    createRoot(document.createElement("div")).render(createElement(Probe));
    await record.start();
    const live = async () => {
      const socket = opened.at(-1);
      if (!socket) throw new Error("no socket");
      socket.readyState = 1;
      socket.dispatchEvent(new Event("open"));
      const hello = JSON.parse(socket.sent.at(-1) ?? "{}");
      socket.dispatchEvent(
        new MessageEvent("message", {
          data: JSON.stringify({ type: "snapshot", seq: 0, notes: [], attempt: hello.attempt }),
        }),
      );
      return socket;
    };
    const fact = shows("Fact");
    const socket = await live();
    await fact;
    expect(schemaReads).toBe(2);

    types = { Trip: { version: 2, folder: "history/travel", fields: {} } };
    const trip = shows("Trip");
    socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ type: "manifest" }) }));
    await trip;
    expect(schemaReads).toBe(3);

    listed = [
      {
        sha256: "ab".repeat(32),
        name: "nadia-karim-cv.pdf",
        class: "unclassified",
        text: "waiting",
        mime: "application/pdf",
        bytes: 1024,
        checks: "clean",
        findings: [],
        confirmed: false,
        kind: null,
        path: null,
        shared: false,
      },
    ];
    const cv = shows("nadia-karim-cv.pdf");
    socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ type: "files" }) }));
    await cv;

    socket.dispatchEvent(new Event("close"));
    types = { ...types, Visa: { version: 1, folder: "identity/visas", fields: {} } };
    const visa = shows("Visa");
    window.dispatchEvent(new Event("online"));
    await live();
    await visa;
    expect(schemaReads).toBe(5);
  });
});

const makeClient = (
  notes: ReadonlyArray<{
    readonly id: string;
    readonly path: string;
    readonly raw: string;
    readonly class?: "normal" | "sensitive";
  }>,
) => {
  const state = emptyState("tab");
  for (const note of notes)
    state.remote.set(note.id, { rev: 1, path: note.path, raw: note.raw, class: note.class ?? "normal" });
  return new SyncClient(state, {
    send: () => {},
    newClientId: () => "tab-2",
    schemaVersion: 0,
    appVersion: "test",
  });
};

describe("notesOf", () => {
  it("hides Question notes by type in every status and folder while keeping ordinary notes visible", async () => {
    const { notesOf } = await import("./record.ts");
    const client = makeClient([
      {
        id: "01QOPEN0000000000000000001",
        path: "questions/01qopen.md",
        raw: "---\nid: 01QOPEN0000000000000000001\ntype: Question\ntitle: Which semester?\nstatus: open\n---\n",
      },
      {
        id: "01QANS00000000000000000002",
        path: "questions/01qans.md",
        raw: '---\nid: 01QANS00000000000000000002\ntype: "Question"\ntitle: Confirm GPA scale\nstatus: answered\nanswer: 4.0\n---\n',
        class: "sensitive",
      },
      {
        id: "01QNA000000000000000000003",
        path: "questions/01qna.md",
        raw: "---\nid: 01QNA000000000000000000003\ntype: Question\ntitle: Optional funding?\nstatus: not-applicable\n---\n",
      },
      {
        id: "01QMOVED000000000000000004",
        path: "facts/roles/moved-question.md",
        raw: "---\nid: 01QMOVED000000000000000004\ntype: Question\ntitle: Moved question\nstatus: answered\n---\n",
      },
      {
        id: "01FACTINQ00000000000000005",
        path: "questions/interview-prep.md",
        raw: "---\nid: 01FACTINQ00000000000000005\ntype: Fact\ntitle: Interview prep\n---\nMentions type: Question in body.\n",
      },
      {
        id: "01ROLE00000000000000000006",
        path: "facts/roles/acme-intern-2025.md",
        raw: "---\nid: 01ROLE00000000000000000006\ntype: Role\ntitle: Acme Intern\n---\n",
      },
      {
        id: "01BROKEN000000000000000007",
        path: "notes/broken-yaml.md",
        raw: "---\n: [unclosed\n---\nBody\n",
      },
    ]);

    expect(notesOf(client).map((note) => note.path)).toEqual([
      "facts/roles/acme-intern-2025.md",
      "notes/broken-yaml.md",
      "questions/interview-prep.md",
    ]);

    const raw = client.working("01FACTINQ00000000000000005")!;
    client.edit("01FACTINQ00000000000000005", raw.replace("type: Fact", "type: Question"), raw);
    expect(notesOf(client).map((note) => note.path)).toEqual([
      "facts/roles/acme-intern-2025.md",
      "notes/broken-yaml.md",
    ]);
  });
});

const upload = (path: string): FileItem => ({
  sha256: path,
  path,
  name: null,
  mime: "application/pdf",
  bytes: 1,
  kind: null,
  class: "sensitive",
  confirmed: true,
  shared: false,
  text: "waiting",
  checks: "clean",
  findings: [],
});

describe("what a tab works out of its notes once", () => {
  const PROOF = "01M6AFACT0PIAN0GRADE7NNNNN";
  const CLAIM = "01M6AFACT0PIAN0GRADE8NNNNN";
  const files = [upload("documents/files/a.pdf"), upload("documents/files/b.pdf")];
  const doc = (file: string) =>
    `---\nid: ${PROOF}\ntype: Document\ntitle: Certificate\nfile: files/${file}\n---\n`;

  function tab() {
    const state = emptyState("tab");
    state.remote.set(PROOF, { rev: 1, path: "documents/proof.md", raw: doc("a.pdf"), class: "normal" });
    state.remote.set(CLAIM, {
      rev: 1,
      path: "facts/claim.md",
      raw: "---\ntype: Fact\n---\n",
      class: "normal",
    });
    state.cursor = 1;
    const client = new SyncClient(state, {
      send: () => {},
      newClientId: () => "tab-2",
      schemaVersion: 0,
      appVersion: "test",
    });
    client.receive({ type: "welcome", clientId: "tab", highWater: 0, ackedUpTo: 0 });
    let seq = 1;
    const push = (note: { path: string; raw: string } | undefined) => {
      const from = seq++;
      client.receive({
        type: "changes",
        from,
        to: seq,
        items: [
          note
            ? { noteId: PROOF, seq, deleted: false, rev: seq, class: "normal", ...note }
            : { noteId: PROOF, seq, deleted: true },
        ],
      });
    };
    return { client, push };
  }

  it("follows a note that names another file, moves, can't be read, or goes", async () => {
    const { fileOfNote, notesOf, resolveNote, sidecarsOf } = await import("./record.ts");
    const { client, push } = tab();
    const seen = () => ({
      file: fileOfNote(client, files, PROOF)?.path,
      cited: resolveNote(client, CLAIM, "../documents/proof.md"),
      moved: resolveNote(client, CLAIM, "../documents/moved.md"),
      beside: sidecarsOf(client, "documents/files/b.pdf").map(({ id }) => id),
      listed: notesOf(client, "Document").map(({ id }) => id),
    });
    const first = {
      file: "documents/files/a.pdf",
      cited: PROOF,
      moved: undefined,
      beside: [],
      listed: [PROOF],
    };
    expect(seen()).toEqual(first);
    expect(seen()).toEqual(first);
    push({ path: "documents/proof.md", raw: doc("b.pdf") });
    expect(seen()).toEqual({ ...first, file: "documents/files/b.pdf", beside: [PROOF] });
    push({ path: "documents/moved.md", raw: doc("b.pdf") });
    expect(seen()).toMatchObject({ cited: undefined, moved: PROOF, beside: [PROOF] });
    push({ path: "documents/moved.md", raw: "---\nfile: [\n---\n" });
    expect(seen()).toEqual({ file: undefined, cited: undefined, moved: PROOF, beside: [], listed: [] });
    push(undefined);
    expect(seen()).toEqual({ file: undefined, cited: undefined, moved: undefined, beside: [], listed: [] });
  });

  it("reads an edit still waiting to go, not only what the record has", async () => {
    const { notesOf } = await import("./record.ts");
    const { client } = tab();
    expect(notesOf(client).find(({ id }) => id === PROOF)?.data?.["title"]).toBe("Certificate");
    client.edit(PROOF, doc("a.pdf").replace("Certificate", "Diploma"));
    expect(notesOf(client).find(({ id }) => id === PROOF)?.data?.["title"]).toBe("Diploma");
  });
});
