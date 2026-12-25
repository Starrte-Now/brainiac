import { describe, expect, it } from "vite-plus/test";

import { markdownHtml } from "./words.ts";

const PAGES: Readonly<Record<string, string>> = { "../facts/profile.md": "/n/PROFILE" };
const html = (text: string, images = true) =>
  markdownHtml(text, { id: "n", images, pageOf: (link) => PAGES[link] });

const link = (text: string) => /<a[^>]*>/.exec(html(text))?.[0];

describe("markdown", () => {
  it("never lets a note body run a script, a handler, a javascript: link or a frame", () => {
    const out = html(
      [
        "# Notes",
        "",
        "<script>document.title='pwned'</script>",
        "",
        '<img src="x" onerror="alert(1)">',
        "",
        '<p onclick="alert(2)">click</p>',
        "",
        '<iframe src="https://evil.example"></iframe>',
        "",
        "[a link](javascript:alert(3)) and [another](JaVaScRiPt:alert(4))",
        "",
        "![pic](javascript:alert(5))",
        "",
        '<a href="javascript:alert(6)">raw link</a>',
        "",
        "<svg onload=\"alert(7)\"><circle r='1'/></svg>",
        "",
        "[coded](java&#115;cript:alert(8)) [split](<java\tscript:alert(9)>) [data](data:text/html,alert(10))",
        "",
        "> [!NOTE]",
        '> <img src="x" onerror="alert(11)"> [quoted](javascript:alert(12))',
        "",
        '```"><script>alert(13)</script>',
        "```",
        "",
        String.raw`[title](https://example.org "\"><script>alert(14)</script>")`,
      ].join("\n"),
    );
    const page = out.replaceAll(/"[^"]*"/g, '""');
    expect(out).toContain(">Notes</h1>");
    for (const banned of ["<script", "onerror", "onclick", "onload", "<iframe", "<svg"])
      expect(page.toLowerCase()).not.toContain(banned);
    expect(out).not.toMatch(/(?:href|src)="(?!https:\/\/example\.org")/);
  });

  it("renders tables, task lists and math", () => {
    const out = html("| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] done\n\nCGPA $3.82$, from $5 to $10");
    expect(out).toContain("<table");
    expect(out).toContain('type="checkbox"');
    expect(out).toContain('aria-label="3.82"');
    expect(out).toContain("from $5 to $10");
  });

  it("marks an alert by its kind and leaves its marker out", () => {
    const out = html(
      "> [!NOTE]\n> Read me.\n>\n> > [!warning]\n> >\n> > And me.\n\n> Said [!TIP] in passing.",
    );
    expect(out.match(/data-alert="\w+"/g)).toEqual(['data-alert="note"', 'data-alert="warning"']);
    expect(out).not.toMatch(/\[!(?:NOTE|warning)\]/);
    expect(out).toContain("Read me.");
    expect(out).toContain("And me.");
    expect(out).toContain("Said [!TIP] in passing.");
    expect(out.match(/class="alert-name">\w+/g)).toEqual([
      'class="alert-name">Note',
      'class="alert-name">Warning',
    ]);
  });

  it.each([
    ["on its own", "![A <chart>](https://example.org/a.png)"],
    ["by reference", "![A <chart>][b]\n\n[b]: https://example.org/b.png"],
    ["in a link", "[![A <chart>](https://example.org/a.png)](../facts/profile.md)"],
    ["in a heading", "# ![A <chart>](https://example.org/a.png 'title')"],
    ["in a table", "| a |\n|---|\n| ![A <chart>](https://example.org/a.png) |"],
    ["in a list in a quote", "> - ![A <chart>](https://example.org/a.png)"],
    ["in a footnote", "Said[^1]\n\n[^1]: ![A <chart>](https://example.org/a.png)"],
  ])("shows what a picture %s is of, and loads nothing, when pictures are off", (_, text) => {
    const out = html(text, false);
    expect(out).not.toMatch(/<img|src=|example\.org/);
    expect(out).toContain("A &lt;chart&gt;");
  });

  it("shows pictures when they are on", () =>
    expect(html("![A chart](https://example.org/a.png)")).toContain('src="https://example.org/a.png"'));

  it("opens a site in a new tab, a note in this one, and links nothing where no note is", () => {
    expect(link("[site](https://example.org)")).toContain(
      'target="_blank" rel="noopener noreferrer nofollow"',
    );
    expect(link("[Profile](../facts/profile.md)")).toContain('href="/n/PROFILE"');
    expect(link("[Profile](../facts/profile.md)")).not.toContain("target");
    expect(link("[Gone](../facts/gone.md)")).not.toContain("href");
    expect(link("Said[^1]\n\n[^1]: Here.")).toContain('href="#n-fn-1"');
    expect(link("Said[^1]\n\n[^1]: Here.")).not.toContain("target");
  });
});
