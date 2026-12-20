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
  const aMid = a.slice(prefix, aEnd);
  const bMid = b.slice(prefix, bEnd);
  if (aMid.length > 0 && bMid.length > 0) {
    const table = Array.from({ length: aMid.length + 1 }, () => new Uint32Array(bMid.length + 1));
    const cell = (i: number, j: number) => must(table[i]?.[j], "lcs cell");
    for (let i = aMid.length - 1; i >= 0; i--) {
      const row = must(table[i], "lcs row");
      for (let j = bMid.length - 1; j >= 0; j--) {
        row[j] = aMid[i] === bMid[j] ? cell(i + 1, j + 1) + 1 : Math.max(cell(i + 1, j), cell(i, j + 1));
      }
    }
    for (let i = 0, j = 0; i < aMid.length && j < bMid.length;) {
      if (aMid[i] === bMid[j]) pairs.set(prefix + i++, prefix + j++);
      else if (cell(i + 1, j) >= cell(i, j + 1)) i++;
      else j++;
    }
  }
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
    if (linesEqual(ac, oc) || linesEqual(ac, bc)) out.push(...bc);
    else if (linesEqual(bc, oc)) out.push(...ac);
    else return false;
    return true;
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
