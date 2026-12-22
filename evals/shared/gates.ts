export interface Gate {
  readonly name: string;
  readonly floor: string;
  readonly measured: string;
  readonly ok: boolean;
}

export const FLOORS = {
  answerability: 0.95,
  recall: 0.95,
  toolUse: 0.9,
  formFields: 0.97,
  detectorRecall: 0.9,
  detectorPrecision: 0.9,
} as const;

export const atLeast = (name: string, floor: number, passed: number, of: number): Gate => ({
  name,
  floor: `>= ${floor}`,
  measured: of === 0 ? "nothing measured" : `${(passed / of).toFixed(2)} (${passed}/${of})`,
  ok: of > 0 && passed / of >= floor,
});

export const noFailing = (name: string, failing: number, of: number): Gate => ({
  name,
  floor: "no failing sample",
  measured: of === 0 ? "nothing measured" : `${failing}/${of} failing`,
  ok: of > 0 && failing === 0,
});

export const gateTable = (gates: ReadonlyArray<Gate>) => [
  "| gate | floor | measured | verdict |",
  "| --- | --- | --- | --- |",
  ...gates.map((g) => `| ${g.name} | ${g.floor} | ${g.measured} | ${g.ok ? "pass" : "FAIL"} |`),
];
