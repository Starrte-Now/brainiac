export interface Line {
  readonly text: string;
  readonly top: number;
  readonly bottom: number;
}

// A TD3 line is 44 characters, though the English pass may read a few more; two side by side, read across as one
// line, are about 88.
const ONE_MRZ = 66;
const LONG = 28;

const compact = (line: Line) => {
  const text = line.text.replaceAll(/\s/g, "");
  return /[\u00bb\u203a]/.test(text) ? text : text.replaceAll("\u2039", "<").replaceAll("\u00ab", "<<");
};

export function printedZone(page: ReadonlyArray<Line>, mrz: ReadonlyArray<Line>): string {
  const start = Math.min(
    ...[...page, ...mrz].filter((line) => compact(line).includes("<<")).map((line) => line.top),
  );
  if (!Number.isFinite(start)) return "";
  const lines = (pass: ReadonlyArray<Line>) =>
    pass.filter(
      (line) => line.bottom > start && compact(line).length >= LONG && /<|[A-Z0-9ce]{20}/.test(compact(line)),
    );
  for (const pass of [page, mrz]) {
    const found = lines(pass);
    if (found.length > 2 || found.some((line) => compact(line).length > ONE_MRZ)) return "";
  }
  return page
    .filter((line) => line.bottom <= start && !/[<\u00ab\u2039]/.test(line.text))
    .map((line) => line.text)
    .join("\n");
}
