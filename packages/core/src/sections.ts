/** A body cut at its H2 headings: the text before the first, then each section. A heading in a code fence is text. */
export function sectionsOf(body: string): {
  readonly lead: string;
  readonly sections: ReadonlyArray<{ readonly heading: string; readonly text: string }>;
} {
  const lead: Array<string> = [];
  const sections: Array<{ heading: string; lines: Array<string> }> = [];
  let fenced = false;
  for (const line of body.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const heading = fenced ? undefined : h2(line);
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
  if (!line.startsWith("## ")) return undefined;
  let text = line.slice(3).trim();
  // A closing run of `#` goes only after a space, as in CommonMark: `## C#` stays `C#`.
  let end = text.length;
  while (end > 0 && text[end - 1] === "#") end--;
  if (end === 0 || /\s/.test(text[end - 1] ?? "")) text = text.slice(0, end).trim();
  return text || undefined;
}
