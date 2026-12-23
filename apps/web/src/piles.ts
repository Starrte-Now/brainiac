import { parseNote, pathKey, PathError, resolveRelation } from "@kipi/core";
import type { SyncClient } from "@kipi/sync";

import { pileLabel } from "./names.ts";
import { notesOf } from "./record.ts";
import type { Shelved } from "./shelf.ts";

export type GatherBy = "kind" | "month" | "use";

export interface Pile {
  readonly key: string;
  readonly label: string;
  /** The newest last, since that's the page on top. */
  readonly files: ReadonlyArray<Shelved>;
}

const MONTH = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" });

const newestLast = (files: ReadonlyArray<Shelved>) =>
  files.toSorted((a, b) => (a.added ?? 0) - (b.added ?? 0));

function byKind(files: ReadonlyArray<Shelved>): Array<Pile> {
  return [...Map.groupBy(files, ({ kind }) => kind ?? "other")]
    .map(([key, group]) => ({ key, label: pileLabel(key), files: newestLast(group) }))
    .toSorted((a, b) => a.label.localeCompare(b.label));
}

function byMonth(files: ReadonlyArray<Shelved>): Array<Pile> {
  const newest = files.toSorted((a, b) => (b.added ?? 0) - (a.added ?? 0));
  return [...Map.groupBy(newest, ({ added }) => (added === undefined ? "Earlier" : MONTH.format(added)))].map(
    ([label, group]) => ({ key: label, label, files: newestLast(group) }),
  );
}

interface Application {
  readonly id: string;
  readonly title: string;
  readonly folder: string;
  readonly packet: ReadonlySet<string>;
}

const keyFrom = (from: string, relation: unknown) => {
  if (typeof relation !== "string") return undefined;
  try {
    return pathKey(resolveRelation(from, relation));
  } catch (error) {
    if (error instanceof PathError) return undefined;
    throw error;
  }
};

const itemOf = (entry: unknown) =>
  typeof entry === "object" && entry !== null && "item" in entry ? entry.item : entry;

function applicationsOf(client: SyncClient | undefined): Array<Application> {
  return notesOf(client, "Application").map(({ id, path, raw }) => {
    const { title, packet } = parseNote(raw).data;
    return {
      id,
      title: typeof title === "string" ? title : path,
      folder: pathKey(path).slice(0, path.lastIndexOf("/") + 1),
      packet: new Set(
        (Array.isArray(packet) ? packet : []).flatMap((entry) => keyFrom(path, itemOf(entry)) ?? []),
      ),
    };
  });
}

/** The applications each file goes with: its packet names it, or its note is in that application's folder. */
function byUse(files: ReadonlyArray<Shelved>, applications: ReadonlyArray<Application>): Array<Pile> {
  const used = new Set<string>();
  const piles = applications.map(({ id, title, folder, packet }) => ({
    key: id,
    label: title,
    files: newestLast(
      files.filter(({ file, notePath }) => {
        const key = notePath === undefined ? undefined : pathKey(notePath);
        const uses =
          key !== undefined && (packet.has(key) || (folder.split("/").length > 2 && key.startsWith(folder)));
        if (uses) used.add(file.sha256);
        return uses;
      }),
    ),
  }));
  const rest = files.filter(({ file }) => !used.has(file.sha256));
  return [
    ...piles.filter((pile) => pile.files.length > 0),
    ...(rest.length > 0 ? [{ key: "none", label: "Not used yet", files: newestLast(rest) }] : []),
  ];
}

export function pilesOf(
  files: ReadonlyArray<Shelved>,
  by: GatherBy,
  client: SyncClient | undefined,
): ReadonlyArray<Pile> {
  switch (by) {
    case "kind":
      return byKind(files);
    case "month":
      return byMonth(files);
    case "use":
      return byUse(files, applicationsOf(client));
    default: {
      const unknown: never = by;
      return unknown;
    }
  }
}
