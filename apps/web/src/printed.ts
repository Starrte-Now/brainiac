const MONTHS = Array.from({ length: 12 }, (_, month) => {
  const at = new Date(Date.UTC(2026, month, 1));
  const said = (style: "long" | "short") => at.toLocaleDateString("en-US", { month: style, timeZone: "UTC" });
  return [said("long"), said("short")] as const;
});

const ordinal = (day: number) => {
  const last = day % 10;
  const teen = Math.floor(day / 10) === 1;
  return `${day}${teen || last > 3 || last === 0 ? "th" : ["st", "nd", "rd"][last - 1]}`;
};

function dates(year: string, month: string, day: string | undefined): Array<string> {
  const names = MONTHS[Number(month) - 1] ?? [];
  if (day === undefined) return [...names.map((name) => `${name} ${year}`), `${month}/${year}`];
  const d = Number(day);
  return [
    `${year}-${month}-${day}`,
    ...names.flatMap((name) => [
      `${d} ${name} ${year}`,
      `${day} ${name} ${year}`,
      `${name} ${d}, ${year}`,
      `${ordinal(d)} ${name} ${year}`,
      `${name} ${ordinal(d)}, ${year}`,
      `${day}-${name}-${year}`,
    ]),
    // A day that could be a month is left out: 03/04 is April to some and March to others.
    ...["/", ".", "-"].flatMap((dot) => [
      ...(d > 12 || day === month ? [`${month}${dot}${day}${dot}${year}`] : []),
      `${day}${dot}${month}${dot}${year}`,
    ]),
  ];
}

/** Every way a page could print a stored value, the likeliest first: 3.9 can be 3.90, and a date is written many ways. */
export function printedAs(value: string): ReadonlyArray<string> {
  const said = value.trim();
  if (said === "") return [];
  const [, year, month, day] = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(said) ?? [];
  if (year && month) return dates(year, month, day);
  if (!/^\d+(?:\.\d+)?$/.test(said)) return [said];
  const decimals = said.split(".")[1]?.length ?? 0;
  const numbers = [said, ...[1, 2].filter((digits) => digits > decimals).map((n) => Number(said).toFixed(n))];
  const grouped = Number(said) >= 1000 ? [Number(said).toLocaleString("en-US")] : [];
  return [...numbers, ...grouped, ...numbers.filter((n) => n.includes(".")).map((n) => n.replace(".", ","))];
}
