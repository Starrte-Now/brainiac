export interface Row {
  readonly record: string;
  readonly path: string;
  readonly mode: "warm" | "cold";
  readonly p50: number;
  readonly p95: number;
  readonly target: number;
}

export interface BaselineRow {
  readonly name: string;
  readonly mode: "warm" | "cold";
  readonly p50: number;
  readonly p95: number;
}

export const SLOWER = { p50: 1.2, p95: 1.5 } as const;

const nameOf = (row: Row) => `${row.record} ${row.path}`;

export const baselineOf = (row: Row, baseline: ReadonlyArray<BaselineRow> | undefined) =>
  baseline?.find((was) => was.name === nameOf(row) && was.mode === row.mode);

export function overBudget(row: Row, baseline: ReadonlyArray<BaselineRow> | undefined): boolean {
  if (row.p95 < row.target) return false;
  const was = baselineOf(row, baseline);
  return !was || row.p50 > was.p50 * SLOWER.p50 || row.p95 > was.p95 * SLOWER.p95;
}

export function parseTable(text: string): Array<BaselineRow> {
  return text.split("\n").flatMap((line): Array<BaselineRow> => {
    const found = /^(\S.*?)\s+(warm|cold)\s+([\d.]+) ms\s+([\d.]+) ms\s+[\d.]+ ms/.exec(line);
    if (!found) return [];
    const [, name, mode, p50, p95] = found;
    if (!name || (mode !== "warm" && mode !== "cold")) return [];
    if (![p50, p95].every((n) => Number.isFinite(Number(n)))) return [];
    return [{ name: name.replaceAll(/\s+/g, " "), mode, p50: Number(p50), p95: Number(p95) }];
  });
}
