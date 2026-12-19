// The form's change -> raw -> put path, on the fixture student's notes: an edit sends the note with only its field's
// YAML node changed, byte for byte, and input the schema refuses sends nothing.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parseManifest, parseNote, requirementsOf } from "@brainiac/core";
import type { ClientMessage, Manifest, ReviewNote } from "@brainiac/core";
import { emptyState, SyncClient } from "@brainiac/sync";
import type { Store, Write } from "@brainiac/sync";
import { describe, expect, it } from "vite-plus/test";

import {
  bodyOf,
  commitEdit,
  commitField as commit,
  editField,
  fieldsOf,
  shownOf,
  tickRequirement,
  typeSpec,
  withBody,
} from "./fields.ts";
import type { Field, SaveOnline } from "./fields.ts";

const FIXTURES = join(import.meta.dirname, "../../../fixtures/nadia");
const fixture = (path: string) => readFileSync(join(FIXTURES, path), "utf8");
const manifest = parseManifest(fixture("okf-base.yaml"));
const IELTS = fixture("facts/tests/ielts-2026-11.md");
const ID = "01M6ADBH80DEGPEVAAVR2625V1";

/**
 * A tab's sync client holding `raw` as the record's version of the note, what it sends, what it writes to its
 * store (IndexedDB in a browser) after it started, and the online saves it makes.
 */
function tab(raw: string, cls: "normal" | "sensitive" = "normal") {
  const sent: Array<ClientMessage> = [];
  const writes: Array<Write> = [];
  const online: Array<{ noteId: string; raw: string }> = [];
  const store: Store = { load: async () => undefined, write: async (write) => void writes.push(write) };
  const state = emptyState("tab");
  state.remote.set(ID, { rev: 3, path: "facts/tests/ielts-2026-11.md", raw, class: cls });
  state.cursor = 10;
  const client = new SyncClient(state, {
    send: (message) => sent.push(message),
    newClientId: () => "tab-2",
    schemaVersion: 0,
    appVersion: "test",
    store,
  });
  client.receive({ type: "welcome", clientId: "tab", highWater: 0, ackedUpTo: 0 });
  writes.length = 0; // only what the edit itself writes
  const save: SaveOnline = async (noteId, edit) => void online.push({ noteId, raw: edit(raw) });
  const commitField = (noteId: string, schema: Manifest | null, f: Field, input: string | boolean) =>
    commit(client, noteId, schema, f, input, save);
  return { client, sent, writes, online, commitField, save };
}

const field = (raw: string, name: string, schema: Manifest | null = manifest) => {
  const found = fieldsOf(parseNote(raw).data, schema).find((f) => f.name === name);
  if (!found) throw new Error(`no field ${name}`);
  return found;
};

describe("field form", () => {
  it("shows the type's schema fields, then the note's other keys", () => {
    const names = fieldsOf(parseNote(IELTS).data, manifest).map((f) => f.name);
    expect(names.slice(0, 4)).toEqual(["title", "test", "overall", "sections"]);
    expect(fieldsOf(parseNote(IELTS).data, manifest).find((f) => f.name === "test")?.spec.values).toEqual([
      "ielts-academic",
      "toefl-ibt",
      "gre",
    ]);
    // A type the record has no schema for (a vault's own): the note's own keys, each with the kind its value has.
    const plain = fieldsOf(parseNote(IELTS.replace("type: TestScore", "type: Exam")).data, null);
    expect(plain.find((f) => f.name === "overall")?.spec).toEqual({ kind: "number" });
    expect(plain.find((f) => f.name === "date")?.spec).toEqual({ kind: "date" });
    expect(plain.find((f) => f.name === "sections")?.editable).toBe(false);
    // A record with no manifest of its own still has the built-in types' schemas, so the form says it has one.
    expect(typeSpec(null, "Application")?.fields).toHaveProperty("deadline");
    expect(typeSpec(null, "Exam")).toBeUndefined();
  });

  it("marks the values the person checked and reads structure as text, not JSON", () => {
    // The fixture's IELTS note has `verified` naming overall and sections.
    const fields = fieldsOf(parseNote(IELTS).data, manifest);
    expect(fields.map((f) => f.name)).not.toContain("verified");
    expect(fields.filter((f) => f.checked).map((f) => f.name)).toEqual(["overall", "sections"]);
    const unchecked = IELTS.replace(/^verified:.*\n/m, "");
    expect(fieldsOf(parseNote(unchecked).data, manifest).some((f) => f.checked)).toBe(false);
    expect(shownOf({ listening: 8.5, reading: 8 })).toBe("listening 8.5, reading 8");
    expect(shownOf(["robotics", "python"])).toBe("robotics, python");
    expect(
      shownOf([
        { id: "trf", resource: "../../documents/ielts-trf-2026.md", page: 1 },
        { resource: "a/b.pdf" },
      ]),
    ).toBe("ielts-trf-2026.md, page 1\nb.pdf");
  });

  it("sends a put that changes only the edited field's node, every other byte as it was", async () => {
    const cases = [
      // A plain scalar with a comment after the next key's value.
      ["expires", "2028-12-01", "expires: 2028-11-02", "expires: 2028-12-01"],
      // A changed scalar is rewritten in place, quoted as patch writes it; the comment and padding after it stay.
      ["trf_number", "26GB009999KARN001A", '"26GB001234KARN001A"', "26GB009999KARN001A"],
      ["title", "IELTS Academic, Nov 2026", '"IELTS Academic, November 2026"', '"IELTS Academic, Nov 2026"'],
    ] as const;
    for (const [name, input, before, after] of cases) {
      const { client, sent, commitField } = tab(IELTS);
      expect(await commitField(ID, manifest, field(IELTS, name), input)).toBeUndefined();
      const expected = IELTS.replace(before, after);
      expect(expected).not.toBe(IELTS);
      expect(sent).toEqual([
        expect.objectContaining({
          type: "mutate",
          noteId: ID,
          baseRev: 3,
          change: { kind: "put", raw: expected, base: IELTS },
        }),
      ]);
      expect(client.working(ID)).toBe(expected);
    }
  });

  it("checks input against the schema as typed, and sends nothing it refuses", async () => {
    const { sent, commitField } = tab(IELTS);
    expect(await commitField(ID, manifest, field(IELTS, "overall"), "eight")).toMatch(/number/);
    expect(await commitField(ID, manifest, field(IELTS, "date"), "2026-13-45")).toMatch(/date/);
    expect(await commitField(ID, manifest, field(IELTS, "date"), "")).toMatch(/required/);
    // Without a manifest, the value's own kind still holds.
    expect(editField(IELTS, null, field(IELTS, "expires", null), "next year")).toHaveProperty("issue");
    expect(sent).toEqual([]);
    // Typing the value it already has changes nothing, so nothing goes out either.
    expect(await commitField(ID, manifest, field(IELTS, "overall"), "8")).toBeUndefined();
    expect(sent).toEqual([]);
  });

  it("clears an optional field by removing only its line", async () => {
    const { sent, commitField } = tab(IELTS);
    expect(await commitField(ID, manifest, field(IELTS, "expires"), "")).toBeUndefined();
    expect(sent[0]).toMatchObject({ change: { raw: IELTS.replace("expires: 2028-11-02\n", "") } });
  });

  it("never queues or stores a sensitive note's edit on the device: it saves online", async () => {
    const { client, sent, writes, online, commitField } = tab(IELTS, "sensitive");
    expect(await commitField(ID, manifest, field(IELTS, "trf_number"), "26GB009999KARN001A")).toBeUndefined();
    expect(online).toEqual([
      { noteId: ID, raw: IELTS.replace('"26GB001234KARN001A"', "26GB009999KARN001A") },
    ]);
    expect(sent).toEqual([]);
    expect(client.state.pending).toEqual([]);
    expect(client.state.blocked.size).toBe(0);
    // Nothing about the note reached the store: not its id, not either version of its text.
    const stored = JSON.stringify(writes);
    for (const secret of [ID, "26GB001234KARN001A", "26GB009999KARN001A"])
      expect(stored).not.toContain(secret);
  });

  it("saves a sensitive field typed back to its old value while the change before it is still on its way", async () => {
    const { client } = tab(IELTS, "sensitive");
    // The record's side, in order: each edit applies to the latest text it accepted; the client still shows 8.
    let accepted = IELTS;
    const save: SaveOnline = async (_id, edit) => {
      const raw = edit(accepted);
      if (raw === accepted) return undefined;
      accepted = raw;
      return { rev: 0, raw };
    };
    const overall = field(IELTS, "overall");
    expect(await commit(client, ID, manifest, overall, "8.5", save)).toBeUndefined();
    expect(await commit(client, ID, manifest, overall, "8", save)).toBeUndefined();
    expect(parseNote(accepted).data["overall"]).toBe(8);
  });

  it("queues a normal note's edit in the client, as the store keeps it until the record answers", async () => {
    const { writes, online, commitField } = tab(IELTS, "normal");
    expect(await commitField(ID, manifest, field(IELTS, "trf_number"), "26GB009999KARN001A")).toBeUndefined();
    expect(online).toEqual([]);
    expect(writes.at(-1)?.saved.pending).toEqual([
      expect.objectContaining({ noteId: ID, change: expect.objectContaining({ kind: "put" }) }),
    ]);
  });

  it("edits the body without touching a byte of the front-matter", () => {
    const body = bodyOf(IELTS);
    const edited = withBody(IELTS, `${body}\nAlso took the speaking test online.\n`);
    expect(edited.startsWith(IELTS.slice(0, IELTS.length - body.length))).toBe(true);
    expect(bodyOf(edited)).toBe(`${body}\nAlso took the speaking test online.\n`);
  });
});

const TUM_PATH = "applications/tum-msc-informatics-2027/application.md";
const TUM = fixture(TUM_PATH);
const MOTIVATION = "Motivation for the specialization (portal question 4)";
/** Every fixture note as the site's copy parses it, with the application's text as `tum`. */
const notesWith = (tum: string): Array<ReviewNote> =>
  readdirSync(FIXTURES, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".md"))
    .map((path) => {
      const { data } = parseNote(path === TUM_PATH ? tum : fixture(path));
      return { id: String(data["id"]), path, data };
    });
const judged = (tum: string) => {
  const notes = notesWith(tum);
  const application = notes.find((n) => n.path === TUM_PATH);
  if (!application) throw new Error(TUM_PATH);
  return requirementsOf(application, notes, Date.UTC(2026, 10, 16)).map((r) => [r.need, r.status]);
};

const tick = (raw: string) => tickRequirement(raw, 3, MOTIVATION, true);

describe("requirements on the site", () => {
  it("judges the fixture TUM application as the record's query does", () => {
    expect(judged(TUM)).toEqual([
      ["Bachelor transcript", "met"],
      ["IELTS 6.5 or higher, valid on the deadline", "met"],
      ["Two recommendation letters", "missing"],
      [MOTIVATION, "missing"],
    ]);
  });

  it("ticks a manual requirement by adding only its done line, and unticking takes it away", () => {
    const ticked = tickRequirement(TUM, 3, MOTIVATION, true);
    if (!("raw" in ticked)) throw new Error(ticked.issue);
    const added = ticked.raw.split("\n").filter((line) => !TUM.split("\n").includes(line));
    expect(added).toEqual(["    done: true"]);
    expect(judged(ticked.raw).at(-1)).toEqual([MOTIVATION, "met"]);
    expect(tickRequirement(ticked.raw, 3, MOTIVATION, false)).toEqual({ raw: TUM });
  });

  it("refuses to tick a typed check, or an item the list moved away from", () => {
    expect(tickRequirement(TUM, 0, "Bachelor transcript", true)).toHaveProperty("issue");
    expect(tickRequirement(TUM, 2, MOTIVATION, true)).toHaveProperty("issue");
    expect(tickRequirement(TUM, 9, MOTIVATION, true)).toHaveProperty("issue");
  });

  it("sends a tick through the client as the person's edit, and an online save for a sensitive application", async () => {
    const normal = tab(TUM, "normal");
    expect(await commitEdit(normal.client, ID, tick, normal.save)).toBeUndefined();
    expect(normal.writes.at(-1)?.saved.pending).toEqual([
      expect.objectContaining({ noteId: ID, change: expect.objectContaining({ kind: "put" }) }),
    ]);
    const sensitive = tab(TUM, "sensitive");
    expect(await commitEdit(sensitive.client, ID, tick, sensitive.save)).toBeUndefined();
    expect(sensitive.sent).toEqual([]);
    expect(sensitive.online).toEqual([{ noteId: ID, raw: expect.stringContaining("done: true") }]);
  });
});
