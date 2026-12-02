import { describe, expect, it } from "vite-plus/test";

import { parseNote, splitNote } from "./note.ts";
import { patch } from "./patch.ts";

describe("parseNote", () => {
  it("reads front-matter as YAML 1.2 whatever its %YAML line says, as other readers show it", () => {
    // `--- # x` isn't the closing fence, so the directive sits inside the front-matter.
    const note = "---\n%YAML 1.1\n--- # x\nscore: 010\nok: yes\n---\nbody\n";
    expect(parseNote(note).data).toEqual({ score: 10, ok: "yes" });
  });

  it("reads a note a Windows editor saved with a byte-order mark, and keeps the mark when it changes one", () => {
    const raw = "\ufeff---\r\ntype: Role\r\norg: Northvale University\r\n---\r\nBody\r\n";
    expect(parseNote(raw)).toEqual({ data: { type: "Role", org: "Northvale University" }, body: "Body\r\n" });
    const parts = splitNote(raw);
    expect(raw.slice(parts.yamlStart, parts.yamlStart + parts.yaml.length)).toBe(parts.yaml);
    expect(raw.slice(parts.bodyStart)).toBe(parts.body);
    const changed = patch(raw, [{ op: "set", path: ["org"], value: "Acme Robotics" }]);
    expect(changed.startsWith("\ufeff---\r\n")).toBe(true);
    expect(parseNote(changed)).toEqual({ data: { type: "Role", org: "Acme Robotics" }, body: "Body\r\n" });
  });
});
