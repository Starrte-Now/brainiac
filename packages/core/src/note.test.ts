import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import { parseNote, splitNote, valueAt } from "./note.ts";
import { patch } from "./patch.ts";

describe("valueAt", () => {
  it("reads own properties of mappings and lists along a dotted path", () => {
    const data = { sources: [{ resource: "../documents/trf.md" }], scores: { overall: 7.5 } };
    expect(valueAt(data, "sources.0.resource")).toBe("../documents/trf.md");
    expect(valueAt(data, "sources.length")).toBe(1);
    expect(valueAt(data, "sources.1")).toBeUndefined();
    expect(valueAt(data, "sources.map")).toBeUndefined();
    expect(valueAt(data, "scores.overall")).toBe(7.5);
    expect(valueAt(data, "__proto__")).toBeUndefined();
  });
});

describe("parseNote", () => {
  it("reads front-matter as YAML 1.2 whatever its %YAML line says, as other readers show it", () => {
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

const piece = fc.constantFrom(
  "---",
  "---\n",
  "---\r\n",
  "--- \t\n",
  "\n",
  "\r\n",
  "\r",
  "\ufeff",
  "type: Role\n",
  "title: a: b\n",
  "  - x\n",
  "# Body\n",
  "-",
  " ",
  "\t",
);
const anyText = fc.oneof(
  fc.array(piece, { maxLength: 12 }).map((parts) => parts.join("")),
  fc.string(),
);

describe("splitNote (property)", () => {
  it("gives offsets that cut the raw text into exactly the parts it names, for any text", () => {
    fc.assert(
      fc.property(anyText, (raw) => {
        const parts = splitNote(raw);
        expect(raw.slice(parts.bodyStart)).toBe(parts.body);
        expect(raw.slice(parts.yamlStart, parts.yamlStart + parts.yaml.length)).toBe(parts.yaml);
        const bom = raw.startsWith("\ufeff") ? "\ufeff" : "";
        const checked = parts.hasFrontMatter
          ? {
              hasFrontMatter: true as const,
              ordered: parts.yamlStart + parts.yaml.length <= parts.bodyStart,
              open: /^---\r?\n$/.test(raw.slice(0, parts.yamlStart).replace("\ufeff", "")),
              close: /^---[ \t]*(\r?\n)?$/.test(
                raw.slice(parts.yamlStart + parts.yaml.length, parts.bodyStart),
              ),
            }
          : {
              hasFrontMatter: false as const,
              whole: `${bom}${parts.body}`,
            };
        expect(checked).toEqual(
          parts.hasFrontMatter
            ? { hasFrontMatter: true, ordered: true, open: true, close: true }
            : { hasFrontMatter: false, whole: raw },
        );
      }),
      { numRuns: 5000 },
    );
  });

  it("reads a note the same with a byte-order mark in front as without, one character along", () => {
    fc.assert(
      fc.property(anyText, (raw) => {
        fc.pre(!raw.startsWith("\ufeff"));
        const [plain, marked] = [splitNote(raw), splitNote(`\ufeff${raw}`)];
        expect(marked).toEqual({
          ...plain,
          yamlStart: plain.yamlStart + 1,
          bodyStart: plain.bodyStart + 1,
        });
      }),
      { numRuns: 5000 },
    );
  });
});
