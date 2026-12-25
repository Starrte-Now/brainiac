/** What a page prints means only itself: a star or an underscore in it isn't markdown. */
const literal = (text: string) => text.replaceAll(/[\\`*_[\]<>|~$#]/g, String.raw`\$&`);

const cellsOf = (line: string) => line.trim().split(/\s{2,}/);

const row = (cells: ReadonlyArray<string>) => `| ${cells.map(literal).join(" | ")} |`;

/**
 * A page's text, laid out as it's printed, as markdown: lines in a row whose words stand in the same number of columns
 * are a table. Every word stays, and in its order.
 */
export function asMarkdown(page: string): string {
  const blocks: Array<string> = [];
  let table: Array<ReadonlyArray<string>> = [];
  const close = () => {
    const [first] = table;
    if (first && table.length > 1)
      blocks.push(
        [row(first.map(() => "")), `|${" --- |".repeat(first.length)}`, ...table.map(row)].join("\n"),
      );
    else if (first) blocks.push(first.map(literal).join("  "));
    table = [];
  };
  for (const line of page.split("\n")) {
    if (line.trim() === "") continue;
    const cells = cellsOf(line);
    if (table[0] && table[0].length !== cells.length) close();
    if (cells.length > 1) table.push(cells);
    else blocks.push(literal(line.trim()));
  }
  close();
  return blocks.join("\n\n");
}
