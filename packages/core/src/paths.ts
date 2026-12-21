export class PathError extends Error {
  override readonly name = "PathError";
}

export function normalizePath(path: string): string {
  const nfc = path.normalize("NFC");
  if (nfc.startsWith("/") || nfc.includes("\\")) throw new PathError(`Not a record path: ${path}`);
  const segments = nfc.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new PathError(`Not a record path: ${path}`);
  }
  return nfc;
}

export const pathKey = (path: string): string => normalizePath(path).toLowerCase();

export function findClash(existing: Iterable<string>, candidate: string): string | undefined {
  const key = pathKey(candidate);
  for (const path of existing) if (pathKey(path) === key) return path;
  return undefined;
}

export function isRelationPath(value: string): boolean {
  return value.endsWith(".md") && !value.startsWith("/") && !value.includes("\\") && !value.includes("://");
}

export function resolveRelation(from: string, relation: string): string {
  if (!isRelationPath(relation)) throw new PathError(`Not a relation: ${relation}`);
  return resolveFrom(from, relation);
}

export function resolveFile(from: string, file: string): string {
  if (file.startsWith("/") || file.includes("\\") || file.includes("://"))
    throw new PathError(`Not a file path: ${file}`);
  return resolveFrom(from, file);
}

function resolveFrom(from: string, relative: string): string {
  const parts = normalizePath(from).split("/").slice(0, -1);
  for (const segment of relative.normalize("NFC").split("/")) {
    if (segment === "..") {
      if (parts.pop() === undefined) throw new PathError(`${relative} from ${from} leaves the record.`);
    } else if (segment !== "." && segment !== "") {
      parts.push(segment);
    }
  }
  return normalizePath(parts.join("/"));
}

export function relationTo(from: string, to: string): string {
  const fromDir = normalizePath(from).split("/").slice(0, -1);
  const target = normalizePath(to).split("/");
  let shared = 0;
  while (shared < fromDir.length && shared < target.length - 1 && fromDir[shared] === target[shared])
    shared++;
  return [...Array.from({ length: fromDir.length - shared }, () => ".."), ...target.slice(shared)].join("/");
}
