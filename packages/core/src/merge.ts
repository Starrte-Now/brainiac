import { must } from "./must.ts";
import { parseNote, splitNote } from "./note.ts";
import type { Note } from "./note.ts";
import { deepEqual, patch } from "./patch.ts";
import type { PatchOp, YamlValue } from "./patch.ts";

export interface Merged {
  readonly raw: string;
  readonly fields: ReadonlyArray<string>;
  readonly body: boolean;
}

export function merge(base: string, mine: string, theirs: string): Merged {
  if (theirs === base || mine === theirs) return { raw: mine, fields: [], body: false };
  if (mine === base) return { raw: theirs, fields: [], body: false };
  const b = parseNote(base);
  const m = parseNote(mine);
  const t = parseNote(theirs);
  const ops: Array<PatchOp> = [];
  const fields: Array<string> = [];
  for (const key of new Set([...Object.keys(b.data), ...Object.keys(m.data), ...Object.keys(t.data)])) {
    const [vb, vm, vt] = [fieldAt(b, key), fieldAt(m, key), fieldAt(t, key)];
    if (same(vm, vt) || same(vm, vb)) continue;
    if (!same(vt, vb)) {
      fields.push(key);
      continue;
    }
    ops.push(vm.set ? { op: "set", path: [key], value: vm.value } : { op: "unset", path: [key] });
  }
  let raw = patch(theirs, ops);
  const body = merge3(b.body, m.body, t.body);
  if (body !== undefined && body !== t.body) raw = raw.slice(0, splitNote(raw).bodyStart) + body;
  return { raw, fields, body: body === undefined };
}

type FieldState = { readonly set: true; readonly value: YamlValue } | { readonly set: false };

const fieldAt = (side: Note, key: string): FieldState => {
  if (!Object.hasOwn(side.data, key)) return { set: false };
  const value = side.data[key];
  return value === undefined ? { set: false } : { set: true, value };
};

const same = (x: FieldState, y: FieldState) =>
  x.set === y.set && (!x.set || !y.set || deepEqual(x.value, y.value));

const splitLines = (text: string) => (text === "" ? [] : text.split("\n"));

const MAX_EDITS = 2_000;

/** Whether step `d` reaches diagonal `k` by inserting a line of `b`, not by deleting one of `a`. */
const inserts = (d: number, k: number, at: (k: number) => number) =>
  k === -d || (k !== d && at(k - 1) < at(k + 1));

/** The lines two texts share, in order, by Myers' diff: its memory grows with the square of the edits between them, not
 * with their length. Past `MAX_EDITS` (16 MB) it gives up and pairs nothing, so the merge treats the middle as one
 * change: a conflict if both sides changed it. */
function middlePairs(a: ReadonlyArray<string>, b: ReadonlyArray<string>): Array<readonly [number, number]> {
  if (a.length === 0 || b.length === 0) return [];
  const max = Math.min(a.length + b.length, MAX_EDITS);
  const ends = new Int32Array(2 * max + 3);
  const at = (k: number) => ends[k + max + 1] ?? 0;
  // Before step d, the furthest line of `a` reached on each diagonal from -d to d.
  const trail: Array<Int32Array> = [];
  for (let d = 0; d <= max; d++) {
    trail.push(ends.slice(max + 1 - d, max + 2 + d));
    for (let k = -d; k <= d; k += 2) {
      let x = inserts(d, k, at) ? at(k + 1) : at(k - 1) + 1;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x++;
      ends[k + max + 1] = x;
      if (x >= a.length && x - k >= b.length) return walkBack(trail, a.length, b.length);
    }
  }
  return [];
}

/** The pairs on the path that ended at (`x`, `y`), read back through each step's row. */
function walkBack(trail: ReadonlyArray<Int32Array>, x: number, y: number): Array<readonly [number, number]> {
  const pairs: Array<readonly [number, number]> = [];
  for (let d = trail.length - 1; d >= 0; d--) {
    const row = must(trail[d], "diff step");
    const at = (k: number) => row[k + d] ?? -1;
    const k = x - y;
    const from = inserts(d, k, at) ? k + 1 : k - 1;
    const px = d === 0 ? 0 : at(from);
    const py = d === 0 ? 0 : px - from;
    while (x > px && y > py) pairs.push([--x, --y]);
    [x, y] = [px, py];
  }
  return pairs;
}

function matches(a: ReadonlyArray<string>, b: ReadonlyArray<string>): Map<number, number> {
  const pairs = new Map<number, number>();
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    pairs.set(prefix, prefix);
    prefix++;
  }
  let aEnd = a.length;
  let bEnd = b.length;
  while (aEnd > prefix && bEnd > prefix && a[aEnd - 1] === b[bEnd - 1]) {
    aEnd--;
    bEnd--;
  }
  for (const [i, j] of middlePairs(a.slice(prefix, aEnd), b.slice(prefix, bEnd)))
    pairs.set(prefix + i, prefix + j);
  for (let i = aEnd, j = bEnd; i < a.length; i++, j++) pairs.set(i, j);
  return pairs;
}

const trimTrailingNewline = (s: string, nl: boolean) => (nl ? s.slice(0, -1) : s);

const linesEqual = (x: ReadonlyArray<string>, y: ReadonlyArray<string>) =>
  x.length === y.length && x.every((line, idx) => line === y[idx]);

export function merge3(base: string, mine: string, theirs: string): string | undefined {
  if (mine === theirs || theirs === base) return mine;
  if (mine === base) return theirs;
  const [bNl, mNl, tNl] = [base.endsWith("\n"), mine.endsWith("\n"), theirs.endsWith("\n")];
  const [o, a, b] = [
    splitLines(trimTrailingNewline(base, bNl)),
    splitLines(trimTrailingNewline(mine, mNl)),
    splitLines(trimTrailingNewline(theirs, tNl)),
  ];
  const toA = matches(o, a);
  const toB = matches(o, b);
  const out: Array<string> = [];
  let [i, j, k] = [0, 0, 0];
  const settle = (iEnd: number, jEnd: number, kEnd: number): boolean => {
    const [oc, ac, bc] = [o.slice(i, iEnd), a.slice(j, jEnd), b.slice(k, kEnd)];
    const kept = linesEqual(ac, oc) || linesEqual(ac, bc) ? bc : linesEqual(bc, oc) ? ac : undefined;
    for (const line of kept ?? []) out.push(line);
    return kept !== undefined;
  };
  for (const [next, line] of o.entries()) {
    const ja = toA.get(next);
    const kb = toB.get(next);
    if (ja === undefined || kb === undefined || ja < j || kb < k) continue;
    if (!settle(next, ja, kb)) return undefined;
    out.push(line);
    [i, j, k] = [next + 1, ja + 1, kb + 1];
  }
  if (!settle(o.length, a.length, b.length)) return undefined;
  const nl = mNl === bNl ? tNl : tNl === bNl ? mNl : mNl && tNl;
  const joined = out.join("\n");
  return joined === "" && !nl ? "" : nl ? `${joined}\n` : joined;
}
