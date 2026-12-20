import { describe, expect, it } from "vite-plus/test";

import { split } from "./comment-diff.ts";

describe("comment-diff split", () => {
  it("keeps what looks like a comment inside strings, templates and regexes as code", () => {
    const source = [
      `const url = "https://example.test/a"; // a comment`,
      "const t = `x ${'//'} y`;",
      String.raw`const r = /\/\/ not a comment/g;`,
      "/* block */ const n = a / b / c;",
    ].join("\n");
    const { code, comments } = split(source, "js");
    expect(comments).toEqual(["// a comment", "/* block */"]);
    expect(code).toContain(`"https://example.test/a"`);
    expect(code).toContain("'//'");
    expect(code).toContain(String.raw`/\/\/ not a comment/g`);
    // Division, not a regex: each operand and slash is its own token.
    expect(code).toContain(["a", "/", "b", "/", "c"].join("\u0001"));
  });

  it("reads the same code once comments are gone", () => {
    const before = "// why\nexport const a = 1; // trailing\n/**\n * doc\n */\nexport function f() {}\n";
    const after = "export const a = 1;\nexport function f() {}\n";
    expect(split(before, "js").code).toBe(split(after, "js").code);
    expect(split("const a = 1;", "js").code).not.toBe(split("const a = 2;", "js").code);
  });

  it("treats a comment inside a template's ${...} as a comment", () => {
    const before = "const q = `SELECT ${ // why\n x } FROM t`;";
    const after = "const q = `SELECT ${x} FROM t`;";
    expect(split(before, "js").comments).toEqual(["// why"]);
    expect(split(before, "js").code).toBe(split(after, "js").code);
    expect(split("const q = `a ${x}`;", "js").code).not.toBe(split("const q = `a  ${x}`;", "js").code);
  });

  it("reads a line re-joined by the formatter as the same code", () => {
    const before = "if (\n  !(\n    a && b // why\n  )\n) f();";
    const after = "if (!(\n  a && b\n)) f();";
    expect(split(before, "js").code).toBe(split(after, "js").code);
  });

  it("ignores a trailing comma the formatter drops", () => {
    expect(split("f(\n  a,\n  b, // why\n);", "js").code).toBe(split("f(a, b);", "js").code);
    expect(split("f(a, b);", "js").code).not.toBe(split("f(a);", "js").code);
  });

  it("reads an apostrophe in JSX text or a YAML value as text, not a string", () => {
    const jsx = "const a = <p>it's {x} {/* why */} you're</p>;";
    expect(split(jsx, "js").comments).toEqual(["/* why */"]);
    const yml = "name: the stage's url\n# they're here\nrun: echo 'x' # step";
    expect(split(yml, "hash").comments).toEqual(["# they're here", "# step"]);
    expect(split("import x from 'y';", "js").code).toContain("'y'");
  });

  it("ignores a union's leading bar the formatter drops", () => {
    expect(split("type T =\n  | A // why\n  | B;", "js").code).toBe(split("type T = A | B;", "js").code);
    expect(split("a || b", "js").code).not.toBe(split("a | b", "js").code);
  });

  it("knows CSS and hash comments", () => {
    expect(split('a { content: "/* no */"; } /* yes */', "css").comments).toEqual(["/* yes */"]);
    expect(split('run: echo "#1" # step\n# whole line', "hash").comments).toEqual(["# step", "# whole line"]);
  });
});
