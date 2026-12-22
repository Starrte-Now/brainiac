const DAY = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
const MINUTE = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

interface Connected {
  readonly id: string;
  readonly name: string;
  readonly connectedAt: number;
}

const day = (c: Connected) => `${c.name}, connected ${DAY.format(c.connectedAt)}`;

/** Each connection by its name and day, or its minute when two of one app connected the same day. The account page has
 * its own copy as an inline script (`LABELS` in apps/worker/src/auth/pages.ts); a Worker test compares the two. */
export function labelsOf(connections: ReadonlyArray<Connected>): ReadonlyMap<string, string> {
  const counts = new Map<string, number>();
  for (const c of connections) counts.set(day(c), (counts.get(day(c)) ?? 0) + 1);
  return new Map(
    connections.map((c) => [
      c.id,
      (counts.get(day(c)) ?? 0) > 1 ? `${c.name}, connected ${MINUTE.format(c.connectedAt)}` : day(c),
    ]),
  );
}
