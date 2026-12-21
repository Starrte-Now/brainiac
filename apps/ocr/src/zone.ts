export interface Line {
  readonly text: string;
  readonly top: number;
  readonly bottom: number;
}

// A TD3 line is 44 characters, though the English pass may read a few more; two side by side, read across as one
// line, are about 88.
const MAX_SINGLE_MRZ_CHARS = 66;
const MIN_MRZ_LINE_CHARS = 28;
const MAX_TD3_MRZ_LINES = 2;

const compact = (line: Line) => {
  const text = line.text.replaceAll(/\s/g, "");
  return /[\u00bb\u203a]/.test(text) ? text : text.replaceAll("\u2039", "<").replaceAll("\u00ab", "<<");
};

const isMrzLine = (line: Line, mrzTop: number) => {
  const text = compact(line);
  return line.bottom > mrzTop && text.length >= MIN_MRZ_LINE_CHARS && /<|[A-Z0-9ce]{20}/.test(text);
};

const hasMultiplePassports = (pass: ReadonlyArray<Line>, mrzTop: number) => {
  const mrzLines = pass.filter((line) => isMrzLine(line, mrzTop));
  const hasMoreThanOneMrz = mrzLines.length > MAX_TD3_MRZ_LINES;
  const hasSideBySideMrz = mrzLines.some((line) => compact(line).length > MAX_SINGLE_MRZ_CHARS);
  return hasMoreThanOneMrz || hasSideBySideMrz;
};

export function printedZone(page: ReadonlyArray<Line>, mrz: ReadonlyArray<Line>): string {
  const mrzTop = Math.min(
    ...[...page, ...mrz].filter((line) => compact(line).includes("<<")).map((line) => line.top),
  );
  const hasNoMrz = !Number.isFinite(mrzTop);
  if (hasNoMrz) return "";
  if (hasMultiplePassports(page, mrzTop) || hasMultiplePassports(mrz, mrzTop)) return "";
  return page
    .filter((line) => line.bottom <= mrzTop && !/[<\u00ab\u2039]/.test(line.text))
    .map((line) => line.text)
    .join("\n");
}
