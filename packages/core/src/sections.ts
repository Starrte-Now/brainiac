export function nextFence(
  line: string,
  fence: { readonly char: string; readonly length: number } | undefined,
): { readonly char: string; readonly length: number } | undefined {
  const match = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return fence;
  const [, mark, rest = ""] = match;
  const char = mark?.[0];
  if (!mark || !char) return fence;
  if (fence) {
    return char === fence.char && mark.length >= fence.length && rest.trim() === "" ? undefined : fence;
  }
  // A backtick fence's info string cannot contain backticks (otherwise it's inline code like ```foo```).
  if (char === "`" && rest.includes("`")) return undefined;
  return { char, length: mark.length };
}

export function parseHeading(line: string): { readonly level: number; readonly text: string } | undefined {
  let level = 0;
  while (line[level] === "#") level++;
  if (level < 1 || level > 6 || (line[level] !== " " && line[level] !== "\t")) return undefined;
  const text = line.slice(level).trim();
  // A closing run of `#` goes only after a space, as in CommonMark: `## C#` stays `C#`.
  let end = text.length;
  while (end > 0 && text[end - 1] === "#") end--;
  if (end === 0) return { level, text: "" };
  const closed = end < text.length && (text[end - 1] === " " || text[end - 1] === "\t");
  return { level, text: closed ? text.slice(0, end).trimEnd() : text };
}

export function sectionsOf(body: string): {
  readonly lead: string;
  readonly sections: ReadonlyArray<{ readonly heading: string; readonly text: string }>;
} {
  const lead: Array<string> = [];
  const sections: Array<{ heading: string; lines: Array<string> }> = [];
  let fence: { readonly char: string; readonly length: number } | undefined;
  for (const line of body.split("\n")) {
    fence = nextFence(line, fence);
    const parsed = fence ? undefined : parseHeading(line);
    const heading = parsed?.level === 2 && parsed.text !== "" ? parsed.text : undefined;
    if (heading) sections.push({ heading, lines: [] });
    else (sections.at(-1)?.lines ?? lead).push(line);
  }
  return {
    lead: lead.join("\n").trim(),
    sections: sections.map((s) => ({ heading: s.heading, text: s.lines.join("\n").trim() })),
  };
}
