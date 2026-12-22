import { isMap, isNode, isScalar, isSeq, stringify } from "yaml";
import type { Document, Node, Pair, YAMLMap, YAMLSeq } from "yaml";

import { assertJson, isFields, isYamlList, parseFrontMatter, splitNote } from "./note.ts";
import type { Fields } from "./note.ts";
import { nextFence, parseHeading } from "./sections.ts";

export type YamlValue = string | number | boolean | null | YamlList | YamlMap;
interface YamlList extends ReadonlyArray<YamlValue> {
  readonly [index: number]: YamlValue;
}
interface YamlMap {
  readonly [key: string]: YamlValue;
}

export function isYamlValue(value: unknown): value is YamlValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isYamlValue);
  return typeof value === "object" && Object.values(value).every(isYamlValue);
}

export type Path = ReadonlyArray<string | number>;

export type PatchOp =
  | { readonly op: "set"; readonly path: Path; readonly value: YamlValue }
  | { readonly op: "unset"; readonly path: Path }
  | { readonly op: "append"; readonly path: Path; readonly value: YamlValue }
  | { readonly op: "section"; readonly heading: string; readonly content: string; readonly level?: number }
  /** The whole text under the front-matter. */
  | { readonly op: "body"; readonly content: string };

export class PatchError extends Error {
  override readonly name = "PatchError";
}

export function patch(raw: string, ops: ReadonlyArray<PatchOp>): string {
  return ops.reduce(applyOp, raw);
}

function applyOp(raw: string, op: PatchOp): string {
  const parts = splitNote(raw);
  if (op.op === "section") {
    return raw.slice(0, parts.bodyStart) + setSection(parts.body, op.heading, op.content, op.level ?? 2);
  }
  if (op.op === "body") {
    const lead = /^\s*\n/.exec(parts.body)?.[0] ?? "";
    const text = op.content.trim() === "" ? "" : `${lead}${op.content.replace(/^\s*\n/, "").trimEnd()}\n`;
    return raw.slice(0, parts.bodyStart) + text;
  }
  if (op.path.length === 0) throw new PatchError("A front-matter path needs at least one key.");
  const doc = parseFrontMatter(parts.yaml);
  const edit = new Editor(doc, parts.yaml);
  const yaml =
    op.op === "set"
      ? edit.set(op.path, op.value)
      : op.op === "unset"
        ? edit.unset(op.path)
        : edit.append(op.path, op.value);
  if (yaml === parts.yaml) return raw;
  const closed = yaml === "" || yaml.endsWith("\n") ? yaml : `${yaml}\n`;
  if (!parts.hasFrontMatter) return `${raw.slice(0, parts.bodyStart)}---\n${closed}---\n${parts.body}`;
  return raw.slice(0, parts.yamlStart) + closed + raw.slice(parts.yamlStart + parts.yaml.length);
}

type Slot =
  | { readonly kind: "root" }
  | { readonly kind: "pair"; readonly pair: Pair; readonly parent: YAMLMap }
  | { readonly kind: "item"; readonly index: number; readonly parent: YAMLSeq };

class Editor {
  private readonly doc: Document.Parsed;
  private readonly src: string;

  constructor(doc: Document.Parsed, src: string) {
    this.doc = doc;
    this.src = src;
  }

  set(path: Path, value: YamlValue): string {
    const { slots, rest } = this.walk(path);
    const slot = slots.at(-1) ?? ROOT;
    const node = this.nodeAt(slot);
    if (rest.length === 0) {
      const current: unknown = isNode(node) ? node.toJS(this.doc) : node;
      return deepEqual(current, value) ? this.src : this.replace(slot, value);
    }
    const [key, ...deeper] = rest;
    if (typeof key !== "string" || deeper.some((segment) => typeof segment !== "string")) {
      throw new PatchError(`${format(path)}: list items can only be added with append.`);
    }
    const nested = deeper.reduceRight<YamlValue>((inner, segment) => ({ [segment]: inner }), value);
    if (node === null || (isScalar(node) && node.value === null)) {
      if (slot.kind === "root") {
        if (isNode(node) && node.range)
          return this.splice(node.range[0], node.range[1], `${render(key)}: ${render(nested)}`);
        return this.appendRootLine(key, nested);
      }
      return this.replace(slot, { [key]: nested });
    }
    if (!isMap(node)) throw new PatchError(`${format(path.slice(0, slots.length))} is not a mapping.`);
    return node.flow
      ? this.replace(slot, { ...this.mapJS(node), [key]: nested })
      : this.insertPair(node, key, nested);
  }

  unset(path: Path): string {
    const { slots, rest } = this.walk(path);
    const slot = slots.at(-1);
    if (rest.length > 0 || slot === undefined || slot.kind === "root") return this.src;
    const parentSlot = slots.at(-2) ?? ROOT;
    const { parent } = slot;
    if (parent.flow) {
      const next = isMap(parent)
        ? Object.fromEntries(Object.entries(this.mapJS(parent)).filter(([key]) => key !== path.at(-1)))
        : this.listJS(parent).filter((_, index) => slot.kind !== "item" || index !== slot.index);
      return this.replace(parentSlot, next);
    }
    if (parent.items.length === 1 && parentSlot.kind !== "root") {
      return this.replace(parentSlot, isMap(parent) ? {} : []);
    }
    const node = slot.kind === "pair" ? slot.pair.value : parent.items[slot.index];
    const first = slot.kind === "pair" ? slot.pair.key : node;
    if (!isNode(first) || !first.range)
      throw new PatchError(`${format(path)} has no position in the source.`);
    const start = this.lineStartIfOnlyPrefix(
      slot.kind === "item" ? this.dashBefore(first.range[0]) : first.range[0],
    );
    // The value's own end, not its outer range, which can swallow comment lines that follow it.
    const last = isNode(node) && node.range ? node.range[1] : first.range[1];
    const end = this.lineEnd(last);
    if (
      slot.kind === "pair" &&
      start === first.range[0] &&
      this.src.slice(this.lineStart(start), start).trim()
    ) {
      const dashEnd = this.src.slice(0, start).trimEnd().length;
      const lineBreak = /\r?\n$/.exec(this.src.slice(dashEnd, end))?.[0].length ?? 0;
      return this.splice(dashEnd, end - lineBreak, "");
    }
    return this.splice(start, end, "");
  }

  append(path: Path, value: YamlValue): string {
    const { slots, rest } = this.walk(path);
    if (rest.length > 0) return this.set(path, [value]);
    const slot = slots.at(-1) ?? ROOT;
    const node = this.nodeAt(slot);
    if (node === null || (isScalar(node) && node.value === null)) return this.replace(slot, [value]);
    if (!isSeq(node)) throw new PatchError(`${format(path)} is not a list.`);
    if (node.flow || node.items.length === 0) return this.replace(slot, [...this.listJS(node), value]);
    const first = node.items[0];
    if (!isNode(first) || !first.range || !node.range)
      throw new PatchError(`${format(path)} has no position.`);
    const dash = this.dashBefore(first.range[0]);
    const indent = " ".repeat(dash - this.lineStart(dash));
    return this.insertLine(node.range[1], `${indent}- ${render(value)}`);
  }

  private walk(path: Path): { slots: Array<Slot>; rest: Path } {
    const slots: Array<Slot> = [];
    let node: unknown = this.doc.contents;
    for (const [index, segment] of path.entries()) {
      const slot = childSlot(node, segment);
      if (!slot) return { slots, rest: path.slice(index) };
      slots.push(slot);
      node = this.nodeAt(slot);
    }
    return { slots, rest: [] };
  }

  private nodeAt(slot: Slot): Node | null | undefined {
    const raw =
      slot.kind === "root"
        ? this.doc.contents
        : slot.kind === "pair"
          ? slot.pair.value
          : slot.parent.items[slot.index];
    return isNode(raw) ? raw : raw === null ? null : undefined;
  }

  private toJS(node: YAMLMap | YAMLSeq): YamlValue {
    const value: unknown = node.toJS(this.doc);
    try {
      assertJson(value, "front-matter");
    } catch (error) {
      throw new PatchError(error instanceof Error ? error.message : String(error));
    }
    return value;
  }

  private listJS(seq: YAMLSeq): ReadonlyArray<YamlValue> {
    const js = this.toJS(seq);
    if (!isYamlList(js)) throw new PatchError("Expected a list.");
    return js;
  }

  private mapJS(map: YAMLMap): Fields {
    const js = this.toJS(map);
    if (!isFields(js)) throw new PatchError("Expected a mapping.");
    return js;
  }

  private replace(slot: Slot, value: YamlValue): string {
    const node = this.nodeAt(slot);
    const text = render(value);
    if (slot.kind === "root") {
      if (!isNode(node) || !node.range) throw new PatchError("Front-matter must be a mapping of fields.");
      return this.splice(node.range[0], node.range[1], text);
    }
    if (isNode(node) && node.range && !isBlockCollection(node)) {
      const [start, end] = node.range;
      return this.splice(start, end, this.spaced(start, text) + this.closing(end));
    }
    if (slot.kind === "item") {
      if (!isNode(node) || !node.range) throw new PatchError("List item has no position in the source.");
      const [start, end] = node.range;
      return this.splice(start, end, text + this.closing(end));
    }
    const colon = this.colonAfter(slot.pair);
    const end = isNode(node) && node.range ? node.range[1] : colon;
    return this.splice(colon, end, ` ${text}${this.closing(end)}`);
  }

  /**
   * What must follow a value that replaced the span ending at `end`: the line break a block value ended
   * with, or a space when a comment comes straight after (`a: # note`), since `3# note` is one string.
   */
  private closing(end: number): string {
    if (end > 0 && this.src[end - 1] === "\n") return "\n";
    return this.src[end] === "#" ? " " : "";
  }

  private insertPair(map: YAMLMap, key: string, value: YamlValue): string {
    const first = map.items[0]?.key;
    if (!isNode(first) || !first.range || !map.range) return this.appendRootLine(key, value);
    const indent = " ".repeat(first.range[0] - this.lineStart(first.range[0]));
    return this.insertLine(map.range[1], `${indent}${render(key)}: ${render(value)}`);
  }

  private appendRootLine(key: string, value: YamlValue): string {
    return this.insertLine(this.src.length, `${render(key)}: ${render(value)}`);
  }

  private insertLine(at: number, line: string): string {
    const lead = at === 0 || this.src[at - 1] === "\n" ? "" : "\n";
    return this.splice(at, at, `${lead}${line}\n`);
  }

  private splice(start: number, end: number, text: string): string {
    return this.src.slice(0, start) + text + this.src.slice(end);
  }

  /** `key:5` is a different key, so a value written right after a colon or dash gets a space. */
  private spaced(at: number, text: string): string {
    const before = this.src[at - 1];
    return before === ":" || before === "-" ? ` ${text}` : text;
  }

  private colonAfter(pair: Pair): number {
    const key = pair.key;
    const from = isNode(key) && key.range ? key.range[1] : 0;
    const colon = this.src.indexOf(":", from);
    if (colon === -1) throw new PatchError("Mapping pair has no colon.");
    return colon + 1;
  }

  private dashBefore(at: number): number {
    let pos = at;
    while (pos > 0) {
      const start = this.lineStart(pos);
      const segment = this.src.slice(start, pos);
      const hash = segment.indexOf("#");
      const code = hash === -1 ? segment : segment.slice(0, hash);
      const dash = code.lastIndexOf("-");
      if (dash !== -1) return start + dash;
      pos = start - 1;
    }
    return at;
  }

  private lineStart(at: number): number {
    return this.src.lastIndexOf("\n", at - 1) + 1;
  }

  private lineStartIfOnlyPrefix(at: number): number {
    const start = this.lineStart(at);
    return this.src.slice(start, at).trim() === "" ? start : at;
  }

  private lineEnd(at: number): number {
    if (at > 0 && this.src[at - 1] === "\n") return at;
    const newline = this.src.indexOf("\n", at);
    return newline === -1 ? this.src.length : newline + 1;
  }
}

const ROOT: Slot = { kind: "root" };

function childSlot(node: unknown, segment: string | number): Slot | undefined {
  if (isMap(node) && typeof segment === "string") {
    const pair = node.items.find((item) => isScalar(item.key) && String(item.key.value) === segment);
    return pair ? { kind: "pair", pair, parent: node } : undefined;
  }
  if (isSeq(node) && typeof segment === "number" && segment >= 0 && segment < node.items.length) {
    return { kind: "item", index: segment, parent: node };
  }
  return undefined;
}

function isBlockCollection(node: Node): boolean {
  return (isMap(node) || isSeq(node)) && !node.flow;
}

function render(value: unknown): string {
  const yaml = stringify(value, {
    collectionStyle: "flow",
    flowCollectionPadding: false,
    lineWidth: 0,
  }).trimEnd();
  return yaml.includes("\n") ? JSON.stringify(value) : yaml;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const aEntries = Object.entries(a);
  const bEntries = new Map(Object.entries(b));
  return (
    aEntries.length === bEntries.size &&
    aEntries.every(([key, value]) => bEntries.has(key) && deepEqual(value, bEntries.get(key)))
  );
}

const format = (path: Path) => path.map(String).join(".") || "front-matter";

function setSection(body: string, heading: string, content: string, level: number): string {
  const lines = [...body.matchAll(/[^\n]*(?:\n|$)/g)].filter((m) => m[0] !== "");
  let fence: { readonly char: string; readonly length: number } | undefined;
  let found: { end: number; level: number } | undefined;
  for (const { 0: line, index } of lines) {
    const next = nextFence(line.replace(/\r?\n$/, ""), fence);
    if (next !== fence) {
      fence = next;
      continue;
    }
    if (fence !== undefined) continue;
    const parsed = parseHeading(line);
    if (!parsed) continue;
    if (found) {
      if (parsed.level <= found.level) return replaceSection(body, found.end, index, content, true);
    } else if (parsed.text === heading.trim()) {
      found = { end: index + line.length, level: parsed.level };
    }
  }
  if (found) return replaceSection(body, found.end, body.length, content, false);
  const open =
    fence === undefined
      ? body
      : `${body}${body.endsWith("\n") ? "" : "\n"}${fence.char.repeat(fence.length)}\n`;
  const gap = open === "" ? "" : open.endsWith("\n\n") ? "" : open.endsWith("\n") ? "\n" : "\n\n";
  return `${open}${gap}${"#".repeat(level)} ${heading.trim()}\n\n${trimLineBreaks(content)}\n`;
}

function trimLineBreaks(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && (text[start] === "\n" || text[start] === "\r")) start++;
  while (end > start && (text[end - 1] === "\n" || text[end - 1] === "\r")) end--;
  return text.slice(start, end);
}

function replaceSection(body: string, start: number, end: number, content: string, beforeHeading: boolean) {
  const lead = start > 0 && body[start - 1] !== "\n" ? "\n" : "";
  const text = `${lead}\n${trimLineBreaks(content)}\n${beforeHeading ? "\n" : ""}`;
  return body.slice(0, start) + text + body.slice(end);
}
