import type { Row } from "../shared/cli.ts";

type Version = readonly [name: string, rows: ReadonlyArray<Row>];

const mean = (rows: ReadonlyArray<Row>, of: (row: Row) => number) =>
  rows.length === 0 ? 0 : rows.reduce((sum, row) => sum + of(row), 0) / rows.length;
const right = (rows: ReadonlyArray<Row>) => `${rows.filter((row) => row.ok).length}/${rows.length}`;
const share = (rows: ReadonlyArray<Row>) => rows.filter((row) => row.ok).length / rows.length;
const read = ({ usage }: Row) => usage.input + usage.cacheRead + usage.cacheWrite;

const spread = (rows: ReadonlyArray<Row>, of: (row: Row) => number) => {
  const middle = mean(rows, of);
  return mean(rows, (row) => (of(row) - middle) ** 2);
};
const callsOf = (row: Row) => row.calls ?? 0;

/** The same for two means: a task takes a different number of calls each time a model tries it. */
const callMargin = (a: ReadonlyArray<Row>, b: ReadonlyArray<Row>) =>
  1.96 * Math.sqrt(spread(a, callsOf) / a.length + spread(b, callsOf) / b.length);

/** How far apart two shares of right answers must be before the samples behind them could tell them apart. */
function margin(a: ReadonlyArray<Row>, b: ReadonlyArray<Row>): number {
  const pooled = (share(a) * a.length + share(b) * b.length) / (a.length + b.length);
  return 1.96 * Math.sqrt(pooled * (1 - pooled) * (1 / a.length + 1 / b.length));
}

/** One eval's answers under two versions: right answers first, then what they cost, then each case that moved. */
export function table(evalName: string, versions: ReadonlyArray<Version>): string {
  // The answers eval counts no calls; a column of zeros would read as a measurement.
  const counted = versions.some(([, rows]) => rows.some((row) => row.calls !== undefined));
  const head = [
    "version",
    "right",
    ...(counted ? ["calls", "reply characters"] : []),
    "tokens read",
    "billed",
  ];
  const lines = [
    `## ${evalName}`,
    "",
    `| ${head.join(" | ")} |`,
    `|${" --- |".repeat(head.length)}`,
    ...versions.map(([name, rows]) => {
      const cost = rows.some((row) => row.costUsd === undefined)
        ? "not reported"
        : `$${rows.reduce((sum, row) => sum + (row.costUsd ?? 0), 0).toFixed(2)}`;
      const cells = [
        name,
        right(rows),
        ...(counted
          ? [
              mean(rows, (row) => row.calls ?? 0).toFixed(2),
              String(Math.round(mean(rows, (row) => row.bytes ?? 0))),
            ]
          : []),
        String(Math.round(mean(rows, read))),
        cost,
      ];
      return `| ${cells.join(" | ")} |`;
    }),
  ];
  const [before, after] = versions;
  if (!before || !after || before[1].length === 0 || after[1].length === 0) return `${lines.join("\n")}\n`;
  const apart = Math.abs(share(after[1]) - share(before[1]));
  const least = margin(before[1], after[1]);
  if (apart > 0)
    lines.push(
      "",
      apart > least
        ? `Right answers differ by ${Math.round(apart * 100)} points, more than chance explains.`
        : `Right answers differ by ${Math.round(apart * 100)} points, which this many samples can't tell from chance (it takes ${Math.ceil(least * 100)}). Run the cases below with more --samples.`,
    );
  const fewer = mean(before[1], callsOf) - mean(after[1], callsOf);
  if (counted && fewer !== 0) {
    const takes = callMargin(before[1], after[1]);
    const change = `Calls went ${fewer > 0 ? "down" : "up"} by ${Math.abs(fewer).toFixed(2)} a task`;
    lines.push(
      "",
      Math.abs(fewer) > takes
        ? `${change}, more than chance explains.`
        : `${change}, which this many samples can't tell from chance (it takes ${takes.toFixed(2)}).`,
    );
  }
  lines.push(
    "",
    "Billed is what each run cost, and a warm prompt cache halves it by luck: compare tokens instead.",
  );
  const moved = [...new Set([...before[1], ...after[1]].map((row) => row.case))].flatMap((id) => {
    const [was, is] = [before[1], after[1]].map((rows) => rows.filter((row) => row.case === id));
    if (!was?.length || !is?.length || share(was) === share(is)) return [];
    const why = [...was, ...is].find((row) => !row.ok)?.why?.slice(0, 160);
    return [`- ${id}: ${right(was)} to ${right(is)}${why ? `. ${why}` : ""}`];
  });
  if (moved.length > 0) lines.push("", "Cases that moved:", "", ...moved);
  return `${lines.join("\n")}\n`;
}
