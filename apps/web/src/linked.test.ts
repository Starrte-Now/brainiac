import { describe, expect, it } from "vite-plus/test";

import { addressIn, addressesIn, alsoIn, siteName } from "./linked.ts";

describe("siteName", () => {
  it.each([
    ["https://github.com/nadiakarim/buskoi", "nadiakarim/buskoi", "Code on GitHub"],
    ["https://github.com/nadiakarim/buskoi/", "nadiakarim/buskoi", "Code on GitHub"],
    ["https://github.com/nadiakarim/buskoi/pull/42", "nadiakarim/buskoi #42", "Pull request on GitHub"],
    ["https://github.com/nadiakarim/buskoi/issues/7", "nadiakarim/buskoi #7", "Issue on GitHub"],
    ["https://github.com/nadiakarim", "nadiakarim", "GitHub profile"],
    ["https://doi.org/10.5555/12345678", "10.5555/12345678", "Paper"],
    ["https://arxiv.org/abs/2101.00001", "2101.00001", "Paper on arXiv"],
    ["https://orcid.org/0000-0002-1825-0097", "0000-0002-1825-0097", "ORCID profile"],
    ["https://www.linkedin.com/in/nadia-karim/", "nadia-karim", "LinkedIn profile"],
    ["https://x.com/nadia", "@nadia", "X profile"],
    ["https://x.com/nadia/status/1", "@nadia", "Post on X"],
    [
      "https://scholar.google.com/citations?user=abc",
      "scholar.google.com/citations",
      "Google Scholar profile",
    ],
    ["https://www.daad.de/en/scholarships/?q=1#top", "daad.de/en/scholarships", "Web page"],
    ["https://buskoi.example.org", "buskoi.example.org", "Web page"],
    ["mailto:okafor@northvale.example.edu", "okafor@northvale.example.edu", "Email"],
  ])("%s", (href, name, what) => {
    expect(siteName(href)).toEqual({ name, what });
  });
});

describe("addresses in a field", () => {
  it("are whole values, never a sentence with one in it or a page of the app", () => {
    expect(addressIn(" https://example.org ")).toBe("https://example.org");
    expect(addressIn("nadia@example.org")).toBe("mailto:nadia@example.org");
    expect(addressIn("See https://example.org")).toBeUndefined();
    expect(addressIn("javascript:alert(1)")).toBeUndefined();
    expect(addressIn("facts/bsc.md")).toBeUndefined();
    expect(addressIn(3)).toBeUndefined();
  });

  it("are listed when a list or a mapping holds nothing else", () => {
    expect(addressesIn(["https://a.example", "https://b.example"])).toEqual([
      { href: "https://a.example" },
      { href: "https://b.example" },
    ]);
    expect(addressesIn({ live: "https://a.example", github: "https://github.com/n/b" })).toEqual([
      { as: "live", href: "https://a.example" },
      { as: "github", href: "https://github.com/n/b" },
    ]);
    expect(addressesIn(["https://a.example", "b"])).toEqual([]);
    expect(addressesIn([])).toEqual([]);
  });
});

const kept = (path: string, title: string, text: string) => ({
  path,
  raw: `---\ntitle: ${title}\n---\n${text}\n`,
});

it("names the other notes that hold an address, and not one that only begins the same", () => {
  const notes = [
    kept("a.md", "This one", "https://github.com/n/bus"),
    kept("b.md", "Slash", "At <https://github.com/n/bus/>."),
    kept("c.md", "Sentence", "See https://github.com/n/bus."),
    kept("d.md", "Longer", "https://github.com/n/business and https://github.com/n/bus/pull/1"),
  ];
  const record = { manifest: null, files: [], note: () => undefined, notes: () => notes };
  expect(alsoIn(record, "https://github.com/n/bus/", "a.md")).toEqual(["Slash", "Sentence"]);
});
