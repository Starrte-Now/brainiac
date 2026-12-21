import { isAlias, isMap, isScalar, isSeq, parseDocument, visit } from "yaml";
import type { Document } from "yaml";

import type { YamlValue } from "./patch.ts";

export interface NoteParts {
  readonly yaml: string;
  readonly yamlStart: number;
  readonly body: string;
  readonly bodyStart: number;
  readonly hasFrontMatter: boolean;
}

const FRONT_MATTER = /^---\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m;

export function splitNote(raw: string): NoteParts {
  // Windows editors save a byte-order mark as a file's first character. It stays in the raw text and is part of
  // neither the front-matter nor the body: the offsets step over it, so every edit leaves it first.
  const bom = raw.charCodeAt(0) === 0xfeff ? 1 : 0;
  const text = bom ? raw.slice(bom) : raw;
  const match = text.startsWith("---") ? FRONT_MATTER.exec(text) : null;
  if (!match || match.index !== 0) {
    return { yaml: "", yamlStart: bom, body: text, bodyStart: bom, hasFrontMatter: false };
  }
  const yaml = match[1] ?? "";
  const yamlStart = bom + text.indexOf("\n") + 1;
  return {
    yaml,
    yamlStart,
    body: text.slice(match[0].length),
    bodyStart: bom + match[0].length,
    hasFrontMatter: true,
  };
}

export class NoteParseError extends Error {
  override readonly name = "NoteParseError";
}

export function parseFrontMatter(yaml: string): Document.Parsed {
  const doc = parseDocument(yaml, {
    keepSourceTokens: true,
    version: "1.2",
    schema: "core",
    resolveKnownTags: false,
    uniqueKeys: (a, b) => a === b || (isScalar(a) && isScalar(b) && String(a.value) === String(b.value)),
  });
  const [error] = [...doc.errors, ...doc.warnings.filter((warning) => warning.code === "TAG_RESOLVE_FAILED")];
  if (error) throw new NoteParseError(`Front-matter is not valid YAML: ${error.message}`);
  visit(doc, {
    Pair: (_, pair) => {
      const key: unknown = isScalar(pair.key) ? pair.key.value : undefined;
      const plain =
        typeof key === "string" ||
        typeof key === "boolean" ||
        (typeof key === "number" &&
          Number.isFinite(key) &&
          (!Number.isInteger(key) || Number.isSafeInteger(key)));
      if (!plain) throw new NoteParseError("Front-matter keys must be plain names.");
    },
  });
  return doc;
}

export function assertJson(
  value: unknown,
  key: string,
  path: ReadonlyArray<unknown> = [],
): asserts value is YamlValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`${key} must be a finite number.`);
    // JSON stores -0 as 0.
    if (Object.is(value, -0)) throw new Error(`${key} can't be -0.`);
    if (Number.isInteger(value) && !Number.isSafeInteger(value))
      throw new Error(`${key} is too long for a number: quote it.`);
    return;
  }
  if (typeof value !== "object") throw new Error(`${key} can't be stored.`);
  if (path.includes(value)) throw new Error(`${key} contains itself.`);
  const proto: unknown = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && proto !== Object.prototype && proto !== null)
    throw new Error(`${key} must be a plain mapping, list or value.`);
  for (const [k, v] of Object.entries(value)) {
    if (k === "__proto__") throw new Error("__proto__ can't be a field name.");
    assertJson(v, k, [...path, value]);
  }
}

export type Fields = Readonly<Record<string, YamlValue>>;

export interface Note {
  readonly data: Fields;
  readonly body: string;
}

export const isYamlList = (
  value: YamlValue | Partial<Fields> | undefined,
): value is ReadonlyArray<YamlValue> => Array.isArray(value);

export const isFields = (value: YamlValue | undefined): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const str = (value: unknown) => (typeof value === "string" ? value : undefined);

const childOf = (at: YamlValue | undefined, key: string): YamlValue | undefined => {
  if (typeof at !== "object" || at === null || !Object.hasOwn(at, key)) return undefined;
  if (isFields(at)) return at[key];
  return key === "length" ? at.length : at[Number(key)];
};

export const valueAt = (data: Fields, path: string): YamlValue | undefined =>
  path.split(".").reduce<YamlValue | undefined>(childOf, data);

const UNSEARCHED = new Set(["id", "type", "title", "sources", "verified"]);

export function fieldsText(yaml: string): string {
  const doc = parseFrontMatter(yaml);
  const render = (node: unknown, depth = 0): string => {
    if (isAlias(node)) return depth > 16 ? "" : render(node.resolve(doc), depth + 1);
    if (isScalar(node)) {
      if (node.value === null || node.value === undefined) return "";
      const text =
        typeof node.source === "string"
          ? node.source
          : typeof node.value === "string" ||
              typeof node.value === "number" ||
              typeof node.value === "boolean"
            ? String(node.value)
            : "";
      return text.startsWith("secret:") ? "" : text;
    }
    if (isSeq(node))
      return node.items
        .map((item) => render(item, depth))
        .filter(Boolean)
        .join(", ");
    if (!isMap(node)) return "";
    return node.items
      .filter(
        (pair) =>
          depth > 0 ||
          node !== doc.contents ||
          !(isScalar(pair.key) && UNSEARCHED.has(String(pair.key.value))),
      )
      .map((pair) => {
        const key = isScalar(pair.key) ? String(pair.key.value) : "";
        const value = render(pair.value, depth);
        if (!value) return "";
        const nested = isMap(isAlias(pair.value) ? pair.value.resolve(doc) : pair.value);
        return `${key.replaceAll("_", " ")}${nested ? ":" : ""} ${value}`;
      })
      .filter(Boolean)
      .join(", ");
  };
  return isMap(doc.contents) ? render(doc.contents) : "";
}

export function parseNote(raw: string): Note {
  const parts = splitNote(raw);
  const doc = parseFrontMatter(parts.yaml);
  let data: YamlValue;
  try {
    const js: unknown = doc.toJS() ?? {};
    assertJson(js, "front-matter");
    data = js;
  } catch (error) {
    throw new NoteParseError(
      `Front-matter can't be read: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isFields(data)) throw new NoteParseError("Front-matter must be a mapping of fields.");
  return { data: Object.fromEntries(Object.entries(data)), body: parts.body };
}
