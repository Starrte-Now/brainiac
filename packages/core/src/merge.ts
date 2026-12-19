import { parseNote, splitNote } from "./note.ts";
import type { Note } from "./note.ts";
import { deepEqual, patch } from "./patch.ts";
import type { PatchOp, YamlValue } from "./patch.ts";

export interface Merged {
  /** The merged text: `theirs` with the fields and body text only `mine` changed. */
  readonly raw: string;
  /** Top-level fields both sides changed to different values; `raw` keeps theirs. */
  readonly fields: ReadonlyArray<string>;
  /** Both sides changed the body in the same place; `raw` keeps their body. */
  readonly body: boolean;
}

/**
 * Three-way merge of a note (the sync engine's merge rules). `base` is the text both sides started from,
 * `mine` the incoming edit, `theirs` the current text. A field or body region only one side changed takes
 * that side; both sides changing it the same way is merged; differently is a conflict, kept as theirs and
 * reported. Only `mine`'s changes are written into `theirs`, so its formatting survives.
 * Throws `NoteParseError` if any side's front-matter is not valid YAML.
 */
export function merge(base: string, mine: string, theirs: string): Merged {
  // Nothing happened on one side: the other side's text, byte for byte.
  if (theirs === base || mine === theirs) return { raw: mine, fields: [], body: false };
  if (mine === base) return { raw: theirs, fields: [], body: false };
  const b = parseNote(base);
  const m = parseNote(mine);
  const t = parseNote(theirs);
  const ops: Array<PatchOp> = [];
  const fields: Array<string> = [];
  for (const key of new Set([...Object.keys(b.data), ...Object.keys(m.data), ...Object.keys(t.data)])) {
    const at = (side: Note) => [Object.hasOwn(side.data, key), side.data[key]] as const;
    const [vb, vm, vt] = [at(b), at(m), at(t)];
    if (same(vm, vt) || same(vm, vb)) continue;
    if (!same(vt, vb)) {
      fields.push(key);
      continue;
    }
    ops.push(vm[0] ? { op: "set", path: [key], value: vm[1] as YamlValue } : { op: "unset", path: [key] });
  }
  let raw = patch(theirs, ops);
  const body = merge3(b.body, m.body, t.body);
  if (body !== undefined && body !== t.body) raw = raw.slice(0, splitNote(raw).bodyStart) + body;
  return { raw, fields, body: body === undefined };
}

/** Two sides' value for one field, each as [present, value]. */
const same = (x: readonly [boolean, unknown], y: readonly [boolean, unknown]) =>
  x[0] === y[0] && deepEqual(x[1], y[1]);

/** Splits text into lines without losing whether it ended with a trailing newline. */
const splitLines = (text: string) => (text === "" ? [] : text.split("\n"));

/** Pairs of indexes of a longest common subsequence of lines, trimming matching prefix/suffix first to avoid O(n·m) blowup. */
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
    for (let i = aMid.length - 1; i >= 0; i--) {
      for (let j = bMid.length - 1; j >= 0; j--) {
        table[i]![j] =
          aMid[i] === bMid[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
      }
    }
    for (let i = 0, j = 0; i < aMid.length && j < bMid.length;) {
      if (aMid[i] === bMid[j]) pairs.set(prefix + i++, prefix + j++);
      else if (table[i + 1]![j]! >= table[i]![j + 1]!) i++;
      else j++;
    }
  }
  for (let i = aEnd, j = bEnd; i < a.length; i++, j++) pairs.set(i, j);
  return pairs;
}

const trimTrailingNewline = (s: string, nl: boolean) => (nl ? s.slice(0, -1) : s);

const linesEqual = (x: ReadonlyArray<string>, y: ReadonlyArray<string>) =>
  x.length === y.length && x.every((line, idx) => line === y[idx]);

/**
 * Line-based three-way merge (diff3): `undefined` when both sides changed the same region differently,
 * including edits that touch with no unchanged line between them. Handles trailing-newline additions cleanly.
 */
export function merge3(base: string, mine: string, theirs: string): string | undefined {
  if (mine === theirs || theirs === base) return mine;
  if (mine === base) return theirs;
  // Compare lines without trailing `\n` attached so appending a line after a non-newline-terminated base keeps its anchor.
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
  for (let next = 0; next < o.length; next++) {
    const ja = toA.get(next);
    const kb = toB.get(next);
    // A base line both sides kept, past where each side has got to, ends the region before it.
    if (ja === undefined || kb === undefined || ja < j || kb < k) continue;
    if (!settle(next, ja, kb)) return undefined;
    out.push(o[next]!);
    [i, j, k] = [next + 1, ja + 1, kb + 1];
  }
  if (!settle(o.length, a.length, b.length)) return undefined;
  const nl = mNl === bNl ? tNl : tNl === bNl ? mNl : mNl && tNl;
  const joined = out.join("\n");
  return joined === "" && !nl ? "" : nl ? `${joined}\n` : joined;
}
