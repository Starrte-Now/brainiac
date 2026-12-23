import { namesPrivate } from "@kipi/core";
import { useSyncExternalStore } from "react";

import { opensToAgents } from "./names.ts";
import type { FileItem } from "./record.ts";
import type { Shelved } from "./shelf.ts";

/** What a file Kipi has no guess for is called, until the agent that reads it says more in its note. */
const PLAIN = "document";
export const handedKind = ({ likely }: Shelved): string => likely ?? PLAIN;

/** A laptop's file that opened by itself (packages/base/src/vault.ts) and that nobody has put anywhere yet. */
export const openedUnseen = ({ file, filed }: Shelved): boolean => file.opened === true && !filed;

/**
 * Whether an agent could read this file once the person says what it is. A photo or a scan takes its own passkey, and
 * what looks like an ID stays with the person, so neither is ever handed over with the rest.
 */
export const readable = (shelved: Shelved): boolean =>
  openedUnseen(shelved) ||
  (!shelved.file.mime.startsWith("image/") &&
    opensToAgents(shelved.file, shelved.likely) &&
    !namesPrivate(shelved.file.name ?? "") &&
    mayRead(shelved.file));

const mayRead = ({ checks, text, pageImages }: FileItem) =>
  checks === "clean" || text === "waiting" || pageImages === "pending";

export const promptFor = (count: number) =>
  `In Kipi, organize the ${count === 1 ? "file" : `${count} files`} I just added. ${
    count === 1 ? "Its note is" : "Their notes are"
  } the Documents titled "Uploaded document" in unorganized/. For each one: get the note with its file's text, give the note a title that says what the file is, fill in its kind, issuer and dates, and move it to the folder where my record keeps that kind of document, or to the application it's for. Then add the facts it proves to the notes they belong to, with the file as their source. Finish with a short list of what went where, and what you couldn't read.`;

/** Kept for this tab alone: after a reload, files wait with their kind like any others. */
let handed: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
function change(next: ReadonlySet<string>) {
  handed = next;
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const handOver = (shas: Iterable<string>) => change(new Set([...handed, ...shas]));
/** Those whose kind didn't save, which no agent can read after all. */
export const takeBack = (shas: Iterable<string>) => {
  const next = new Set(handed);
  for (const sha of shas) next.delete(sha);
  change(next);
};
export const forgetHanded = () => change(new Set());
export const useHanded = () =>
  useSyncExternalStore(
    subscribe,
    () => handed,
    () => handed,
  );

export interface HandedFiles {
  /** Still where uploads land, so the agent hasn't put them anywhere. */
  readonly waiting: ReadonlyArray<Shelved>;
  readonly away: ReadonlyArray<Shelved>;
}

/** Once its checks finish, a file can turn out to be a scan or an ID, and then no agent has it after all. */
const withAgent = ({ class: held, confirmed, text, pageImages }: FileItem) =>
  !confirmed || held === "sensitive" || held === "normal" || text === "searched" || pageImages === "pending";

export function handedFiles(all: ReadonlyArray<Shelved>, shas: ReadonlySet<string>): HandedFiles {
  const mine = all.filter(({ file }) => shas.has(file.sha256));
  return {
    waiting: mine.filter(({ file, filed }) => !filed && file.class !== "vault" && withAgent(file)),
    away: mine.filter(({ filed }) => filed),
  };
}
