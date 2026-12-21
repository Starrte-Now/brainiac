export const passes = (strict: boolean, failing: number, samples: number) =>
  strict ? failing === 0 : failing * 2 < samples;

export const another = (
  sample: number,
  samples: number,
  cases: ReadonlyArray<{ readonly id: string; readonly strict: boolean }>,
  rows: ReadonlyArray<{ readonly case: string; readonly ok: boolean }>,
) =>
  sample <= samples ||
  (sample === samples + 1 &&
    cases.some((c) => !c.strict && new Set(rows.filter((r) => r.case === c.id).map((r) => r.ok)).size > 1));

export async function sampled<R extends { readonly ok: boolean }>(
  samples: number,
  strict: boolean,
  one: (sample: number) => Promise<R>,
): Promise<Array<R>> {
  const results: Array<R> = [];
  for (let sample = 1; sample <= samples; sample++) results.push(await one(sample));
  if (!strict && results.some((r) => r.ok !== results[0]?.ok)) results.push(await one(samples + 1));
  return results;
}
