/** CommonMark fenced code block state transition for one line (matches `patch.ts`). */
export function nextFence(
  line: string,
  fence: { readonly char: string; readonly length: number } | undefined,
): { readonly char: string; readonly length: number } | undefined {
  const match = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return fence;
  const mark = match[1]!;
  const rest = match[2] ?? "";
  if (fence) {
    return mark[0] === fence.char && mark.length >= fence.length && rest.trim() === "" ? undefined : fence;
  }
  // A backtick fence's info string cannot contain backticks (otherwise it's inline code like ```foo```).
  if (mark[0] === "`" && rest.includes("`")) return undefined;
  return { char: mark[0]!, length: mark.length };
}

/** A body cut at its H2 headings: the text before the first, then each section. A heading in a code fence is text. */
export function sectionsOf(body: string): {
  readonly lead: string;
  readonly sections: ReadonlyArray<{ readonly heading: string; readonly text: string }>;
} {
  const lead: Array<string> = [];
  const sections: Array<{ heading: string; lines: Array<string> }> = [];
  let fence: { readonly char: string; readonly length: number } | undefined;
  for (const line of body.split("\n")) {
    fence = nextFence(line, fence);
    const heading = fence ? undefined : h2(line);
    if (heading) sections.push({ heading, lines: [] });
    else (sections.at(-1)?.lines ?? lead).push(line);
  }
  return {
    lead: lead.join("\n").trim(),
    sections: sections.map((s) => ({ heading: s.heading, text: s.lines.join("\n").trim() })),
  };
}

/**
 * An H2 heading's text (`## Plan ##` is `Plan`), or `undefined` for any other line. Plain string steps, not a
 * regex, so a long line of spaces or `#` costs linear time.
 */
function h2(line: string): string | undefined {
  if (!line.startsWith("## ") && !line.startsWith("##\t")) return undefined;
  let text = line.slice(3).trim();
  // A closing run of `#` goes only after a space, as in CommonMark: `## C#` stays `C#`.
  let end = text.length;
  while (end > 0 && text[end - 1] === "#") end--;
  if (end === 0 || /\s/.test(text[end - 1] ?? "")) text = text.slice(0, end).trim();
  return text || undefined;
}
