import fc from "fast-check";
import { isMap, isNode, isPair, isScalar, isSeq, parseDocument } from "yaml";
import { describe, expect, it } from "vite-plus/test";

import { isFields, isYamlList, parseNote, splitNote } from "./note.ts";
import type { Fields } from "./note.ts";
import { patch } from "./patch.ts";
import type { Path, PatchOp, YamlValue } from "./patch.ts";

const word = fc.stringMatching(/^[a-z][a-z0-9]{0,6}$/).filter((w) => !["true", "false", "null"].includes(w));
const scalarSource = fc.oneof(
  fc.integer({ min: -999, max: 9999 }).map(String),
  fc.constantFrom("8.0", "1.5", "true", "false", "2026-11-02", "~"),
  word,
  fc.string({ maxLength: 10 }).map((s) => JSON.stringify(s)),
  fc.stringMatching(/^[a-z ]{0,8}$/).map((s) => `'${s}'`),
);
const comment = fc.option(fc.constantFrom("  # checked", " # from the TRF", "   #x"), { nil: "" });

const entrySource = (key: string) =>
  fc.oneof(
    fc.tuple(scalarSource, comment).map(([value, note]) => `${key}: ${value}${note}\n`),
    fc.constant(`${key}:\n`),
    fc
      .uniqueArray(word, { minLength: 1, maxLength: 3 })
      .chain((keys) =>
        fc.tuple(
          fc.constant(keys),
          fc.array(scalarSource, { minLength: keys.length, maxLength: keys.length }),
        ),
      )
      .map(([keys, values]) => `${key}: {${keys.map((k, i) => `${k}: ${values[i]}`).join(", ")}}\n`),
    fc.array(scalarSource, { maxLength: 3 }).map((values) => `${key}: [${values.join(", ")}]\n`),
    fc
      .uniqueArray(word, { minLength: 1, maxLength: 3 })
      .chain((keys) =>
        fc.tuple(
          fc.constant(keys),
          fc.array(scalarSource, { minLength: keys.length, maxLength: keys.length }),
          comment,
        ),
      )
      .map(
        ([keys, values, note]) => `${key}:\n${keys.map((k, i) => `  ${k}: ${values[i]}${note}\n`).join("")}`,
      ),
    fc
      .tuple(fc.array(scalarSource, { minLength: 1, maxLength: 3 }), fc.constantFrom("", "  "))
      .map(([values, indent]) => `${key}:\n${values.map((v) => `${indent}- ${v}\n`).join("")}`),
    fc
      .array(fc.tuple(scalarSource, scalarSource), { minLength: 1, maxLength: 3 })
      .map((items) => `${key}:\n${items.map(([a, b]) => `  - need: ${a}\n    check: ${b}\n`).join("")}`),
  );

const decoration = fc.constantFrom("", "", "# a comment line\n", "\n");

interface Entry {
  readonly key: string;
  readonly decoration: string;
  readonly text: string;
}

const frontMatter = fc
  .uniqueArray(word, { minLength: 1, maxLength: 5 })
  .chain((keys) =>
    fc.tuple(
      ...keys.map((key) =>
        fc.tuple(decoration, entrySource(key)).map(([d, text]): Entry => ({ key, decoration: d, text })),
      ),
    ),
  );

const value: fc.Arbitrary<YamlValue> = fc.letrec<{ value: YamlValue }>((tie) => ({
  value: fc.oneof(
    { depthSize: "small" },
    fc.integer(),
    fc
      .double({ noNaN: true, noDefaultInfinity: true })
      .filter((n) => !Object.is(n, -0) && (!Number.isInteger(n) || Number.isSafeInteger(n))),
    fc.string({ maxLength: 12 }),
    fc.boolean(),
    fc.constant(null),
    fc.array(tie("value"), { maxLength: 3 }),
    fc.dictionary(word, tie("value"), { maxKeys: 3 }),
  ),
})).value;

interface Leaf {
  readonly path: Path;
  readonly source: string;
}

function leaves(yaml: string): Array<Leaf> {
  const out: Array<Leaf> = [];
  const walk = (node: unknown, path: Path) => {
    if (isMap(node)) {
      for (const pair of node.items) {
        if (isPair(pair) && isScalar(pair.key)) walk(pair.value, [...path, String(pair.key.value)]);
      }
    } else if (isSeq(node)) {
      node.items.forEach((item, index) => walk(item, [...path, index]));
    } else if (isNode(node) && node.range) {
      out.push({ path, source: yaml.slice(node.range[0], node.range[1]) });
    }
  };
  walk(parseDocument(yaml).contents, []);
  return out;
}

const startsWith = (path: Path, prefix: Path) => prefix.every((segment, i) => path[i] === segment);

function editedPath(yaml: string, op: Exclude<PatchOp, { op: "section" }>): Path {
  const doc = parseDocument(yaml);
  for (let i = 1; i <= op.path.length; i++) {
    const node = doc.getIn(op.path.slice(0, i), true);
    if ((isMap(node) || isSeq(node)) && node.flow) return op.path.slice(0, i);
  }
  const parent = op.path.length > 1 ? doc.getIn(op.path.slice(0, -1), true) : undefined;
  if (op.op === "unset" && typeof op.path.at(-1) === "number") return op.path.slice(0, -1);
  if (op.op === "unset" && (isMap(parent) || isSeq(parent)) && parent.items.length === 1)
    return op.path.slice(0, -1);
  return op.path;
}

const read = (data: Fields, path: Path): YamlValue | undefined =>
  path.reduce<YamlValue | undefined>((node, segment) => {
    if (typeof node !== "object" || node === null) return undefined;
    if (isFields(node)) return node[String(segment)];
    return typeof segment === "number" ? node[segment] : undefined;
  }, data);

const noteFrom = (entries: ReadonlyArray<Entry>) =>
  `---\n${entries.map((e) => e.decoration + e.text).join("")}---\n# Body\n`;

const attempt = (raw: string, op: PatchOp) => {
  try {
    return { out: patch(raw, [op]) };
  } catch (error) {
    return { refused: error instanceof Error ? error.name : String(error) };
  }
};

const bodyLine = fc.oneof(
  fc.constantFrom(
    "# Notes\n",
    "## Notes\n",
    "## Plan\n",
    "### Plan\n",
    "## C#\n",
    "## Closed ##\n",
    "```\n",
    "~~~~\n",
    "## in a fence\n",
    "\n",
    "Ask Dr Okafor in January.\n",
    "- a list item\n",
  ),
  fc
    .tuple(fc.constantFrom("#", " ", "\t", "# ", " #"), fc.integer({ min: 1, max: 4000 }))
    .map(([unit, n]) => `${unit.repeat(n)}\n`),
);
const sectionOf = (heading: string, content: string): PatchOp => ({ op: "section", heading, content });

describe("patch (property)", () => {
  it("sets a section so that setting it again changes nothing, and the last text set is the one that stays", () => {
    fc.assert(
      fc.property(
        fc.array(bodyLine, { maxLength: 14 }),
        fc.constantFrom("Notes", "Plan", "C#", "Closed", "New one", "in a fence"),
        fc.array(fc.constantFrom("First line.", "", "#not a heading", "- item", "#".repeat(300)), {
          maxLength: 4,
        }),
        fc.string({ maxLength: 30 }).filter((text) => !text.includes("\n") && !text.includes("#")),
        (lines, heading, said, other) => {
          const raw = `---\ntype: Fact\n---\n${lines.join("")}`;
          const content = said.join("\n");
          const once = patch(raw, [sectionOf(heading, content)]);
          expect(once.startsWith("---\ntype: Fact\n---\n")).toBe(true);
          expect(patch(once, [sectionOf(heading, content)])).toBe(once);
          expect(patch(patch(once, [sectionOf(heading, other)]), [sectionOf(heading, content)])).toBe(once);
        },
      ),
      { numRuns: 1000 },
    );
  });

  it("edits a note saved with a byte-order mark exactly as it edits the note without one, keeping the mark", () => {
    const cases = frontMatter.chain((entries) => {
      const topKeys = Object.keys(parseNote(noteFrom(entries)).data);
      const target = fc.oneof(fc.constantFrom(...topKeys), word).map((key): Path => [key]);
      const op: fc.Arbitrary<PatchOp> = fc.oneof(
        fc.tuple(target, value).map(([path, v]) => ({ op: "set" as const, path, value: v })),
        target.map((path) => ({ op: "unset" as const, path })),
        fc
          .string({ maxLength: 20 })
          .map((content) => ({ op: "section" as const, heading: "Notes", content })),
      );
      return fc.tuple(fc.constantFrom(noteFrom(entries), "# Just a page\n", ""), op);
    });
    fc.assert(
      fc.property(cases, ([raw, op]) => {
        const plain = attempt(raw, op);
        const marked = attempt(`\ufeff${raw}`, op);
        expect(marked).toEqual("out" in plain ? { out: `\ufeff${plain.out}` } : plain);
        expect(parseNote(`\ufeff${raw}`)).toEqual(parseNote(raw));
      }),
      { numRuns: 1000 },
    );
  });

  const targets = frontMatter.chain((entries) => {
    const raw = noteFrom(entries);
    const paths = leaves(splitNote(raw).yaml).map((leaf) => leaf.path);
    const topKeys = Object.keys(parseNote(raw).data);
    const target = fc.oneof(
      fc.constantFrom(...(paths.length > 0 ? paths : [[topKeys[0] ?? "a"]])),
      fc.constantFrom(...topKeys).map((key): Path => [key]),
      word.map((key): Path => [key]),
    );
    return fc.tuple(fc.constant(entries), target);
  });

  it("sets the chosen value without changing unrelated bytes", () => {
    fc.assert(
      fc.property(targets, value, ([entries, path], next) => {
        const { after } = edit(entries, { op: "set", path, value: next });
        expect(read(after, path)).toEqual(next);
      }),
      { numRuns: 700 },
    );
  });

  it("removes the chosen field or list item without changing unrelated bytes", () => {
    fc.assert(
      fc.property(targets, ([entries, path]) => {
        const { before, after } = edit(entries, { op: "unset", path });
        const index = path.at(-1);
        const target = typeof index === "number" ? path.slice(0, -1) : path;
        const previous = read(before, target);
        const expected =
          typeof index === "number" && isYamlList(previous)
            ? previous.filter((_, i) => i !== index)
            : undefined;
        expect(read(after, target)).toEqual(expected);
      }),
      { numRuns: 700 },
    );
  });

  it("appends to a list without changing unrelated bytes", () => {
    const lists = frontMatter.chain((entries) => {
      const data = parseNote(noteFrom(entries)).data;
      const keys = Object.keys(data).filter((key) => data[key] === null || isYamlList(data[key]));
      return fc.tuple(fc.constant(entries), fc.constantFrom(...keys, "new_list"));
    });
    fc.assert(
      fc.property(lists, value, ([entries, key], next) => {
        const { before, after } = edit(entries, { op: "append", path: [key], value: next });
        const previous = before[key];
        expect(after[key]).toEqual([...(isYamlList(previous) ? previous : []), next]);
      }),
      { numRuns: 700 },
    );
  });
});

function edit(entries: ReadonlyArray<Entry>, op: Exclude<PatchOp, { op: "section" }>) {
  const raw = noteFrom(entries);
  const out = patch(raw, [op]);
  const before = parseNote(raw).data;
  const after = parseNote(out).data;
  const edited = editedPath(splitNote(raw).yaml, op);
  let from = 0;
  for (const entry of entries) {
    const kept = entry.key === String(edited[0]) ? entry.decoration : entry.decoration + entry.text;
    const at = out.indexOf(kept, from);
    expect(at, `kept: ${JSON.stringify(kept)}`).toBeGreaterThanOrEqual(from);
    from = at + kept.length;
  }

  const kept = new Map(leaves(splitNote(out).yaml).map((leaf) => [JSON.stringify(leaf.path), leaf.source]));
  for (const leaf of leaves(splitNote(raw).yaml)) {
    if (startsWith(leaf.path, edited) || startsWith(edited, leaf.path)) continue;
    expect(kept.get(JSON.stringify(leaf.path)), `leaf ${JSON.stringify(leaf.path)}`).toBe(leaf.source);
  }
  for (const key of Object.keys(before).filter((field) => field !== String(edited[0]))) {
    expect(after[key]).toEqual(before[key]);
  }
  return { before, after };
}
