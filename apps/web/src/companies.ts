import { isRole, parseNote, Refusal, str } from "@kipi/core";
import type { Fields, Manifest, Role } from "@kipi/core";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { sign } from "./approve.ts";
import { ask, errorOf, jsonPost } from "./ask.ts";
import { decode, filesListOf, jsonObject, manifestOf, proposalsListOf, waitingListOf } from "./decode.ts";
import { useLoad } from "./load.ts";
import type { Asked, FileItem, ProposalItem, Waiting } from "./decode.ts";

const { type } = Refusal.$;

const RoleField = type("string").narrow(isRole);
const Listed = type({
  companies: type({ id: "string", name: "string", role: RoleField, "waiting?": "number" }).array(),
  invites: type({ id: "string", company: "string", role: RoleField, expiresAt: "number" }).array(),
});
const Member = type({
  id: "string",
  role: RoleField,
  joinedAt: "number",
  "you?": "boolean",
  "name?": "string",
  "email?": "string",
  "position?": "string",
  "account?": "string",
});
const View = type({
  id: "string",
  name: "string",
  role: RoleField,
  members: Member.array(),
  invites: type({ id: "string", email: "string", role: RoleField, expiresAt: "number" }).array(),
});
const Note = type({
  id: "string",
  path: "string",
  rev: "number",
  raw: "string",
  class: "'normal' | 'sensitive'",
});
const Notes = type({ notes: Note.array() });
const Invited = type({ company: "string", role: RoleField, email: "string", expiresAt: "number" });
const Made = type({ id: "string" });
const Keeping = type({
  "role?": "string",
  "title?": "string",
  "summary?": "string",
}).and(type({ state: "'no' | 'waiting'" }).or({ state: "'kept'", noteId: "string" }));
const Sent = type({ link: "string", mailed: "boolean" });
const Reminders = type({ on: "boolean" });

export type Companies = typeof Listed.infer;
export type CompanyView = typeof View.infer;
export type CompanyMember = typeof Member.infer;
export type Invited = typeof Invited.infer;
export type Keeping = typeof Keeping.infer;
type Reminders = typeof Reminders.infer;

export interface CompanyNote {
  readonly id: string;
  readonly path: string;
  readonly rev: number;
  readonly raw: string;
  readonly class: "normal" | "sensitive";
  readonly type: string;
  readonly title: string;
  readonly data: Fields;
}

export const ROLE_NAMES: Readonly<Record<Role, { readonly label: string; readonly can: string }>> = {
  owner: { label: "Owner", can: "Everything, money and who is in included" },
  editor: { label: "Editor", can: "Adds and changes facts. Goals wait for an owner" },
  viewer: { label: "Viewer", can: "Reads only" },
};

const ROOT = "/api/companies";
export const companyPath = (id: string, rest = "") => `${ROOT}/${id}${rest}`;

// The sidebar and several pages show the same list, so one copy of it serves them all.
let listed: Companies | undefined;
let asking = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

async function loadCompanies(): Promise<void> {
  if (asking) return;
  asking = true;
  const answer = await ask(ROOT, undefined, decode(Listed));
  asking = false;
  if (answer.kind !== "ok") return;
  listed = answer.value;
  for (const listener of listeners) listener();
}

export function useCompanies(online: boolean): Companies | undefined {
  useEffect(() => {
    if (!online) return;
    const load = () => {
      if (document.visibilityState === "visible") void loadCompanies();
    };
    load();
    document.addEventListener("visibilitychange", load);
    return () => document.removeEventListener("visibilitychange", load);
  }, [online]);
  return useSyncExternalStore(
    subscribe,
    () => listed,
    () => undefined,
  );
}

const loadedOf = <T>(answer: Asked<T>): T | "gone" | "error" =>
  answer.kind === "ok" ? answer.value : answer.kind === "refused" && answer.status === 404 ? "gone" : "error";

function noteOf(note: typeof Note.infer): CompanyNote {
  let data: Fields = {};
  try {
    data = parseNote(note.raw).data;
  } catch {
    // Shown by its path, and its text can still be fixed.
  }
  return { ...note, data, type: str(data["type"]) ?? "", title: str(data["title"]) ?? note.path };
}

export interface CompanyRecord {
  readonly view: CompanyView;
  readonly notes: ReadonlyArray<CompanyNote>;
  readonly manifest: Manifest | null;
  readonly files: ReadonlyArray<FileItem>;
  readonly proposals: ReadonlyArray<ProposalItem>;
  readonly approvals: ReadonlyArray<Waiting>;
}

async function loadCompany(id: string): Promise<CompanyRecord | "gone" | "error"> {
  const at = (rest: string) => companyPath(id, `/record${rest}`);
  const view = loadedOf(await ask(companyPath(id), undefined, decode(View)));
  if (typeof view === "string") return view;
  const owner = view.role === "owner";
  const [notes, schema, files, proposals, approvals] = await Promise.all([
    ask(at("/notes"), undefined, decode(Notes)),
    ask(at("/schema"), undefined, manifestOf),
    // Only an owner opens a company's files, and only an owner decides, so only they are asked for.
    owner ? ask(at("/files"), undefined, filesListOf) : undefined,
    ask(at("/proposals"), undefined, proposalsListOf),
    owner ? ask(at("/approvals"), undefined, waitingListOf) : undefined,
  ]);
  if (notes.kind !== "ok" || schema.kind !== "ok") return "error";
  return {
    view,
    notes: notes.value.notes.map(noteOf).toSorted((a, b) => a.path.localeCompare(b.path)),
    manifest: schema.value.manifest,
    files: files?.kind === "ok" ? files.value : [],
    proposals: proposals.kind === "ok" ? proposals.value : [],
    approvals: approvals?.kind === "ok" ? approvals.value : [],
  };
}

/** The company as it is now. Nothing of it is kept in the browser, so someone who leaves takes no copy along. */
export function useCompany(id: string | undefined, online: boolean) {
  const [asked, setAsked] = useState(0);
  const last = useRef<CompanyRecord>(undefined);
  const reload = useCallback(() => setAsked((n) => n + 1), []);
  useEffect(() => {
    const shown = () => {
      if (document.visibilityState === "visible") reload();
    };
    document.addEventListener("visibilitychange", shown);
    return () => document.removeEventListener("visibilitychange", shown);
  }, [reload]);
  const company = useLoad(
    id !== undefined && online ? `${id}:${asked}` : undefined,
    async () => {
      const loaded = await loadCompany(id ?? "");
      // A blip keeps what is on screen. Being out of the company doesn't.
      if (loaded === "error" && last.current?.view.id === id) return last.current;
      last.current = typeof loaded === "string" ? undefined : loaded;
      return loaded;
    },
    id,
  );
  return { company, reload };
}

export type Done<T> = { readonly value: T } | { readonly error: string };
const OFFLINE = "You're offline, so nothing changed.";

const doneOf = <T>(answer: Asked<T>, fallback: string): Done<T> =>
  answer.kind === "ok"
    ? { value: answer.value }
    : { error: answer.kind === "offline" ? OFFLINE : errorOf(answer, fallback) };

/** Sends a change, and when the server asks for the owner's passkey, has them sign that exact change and sends it again. */
async function signedPost<T>(
  company: string,
  path: string,
  body: object,
  parse: (body: unknown) => T | undefined,
): Promise<Done<T>> {
  const asked = await ask(path, jsonPost(body), parse);
  if (asked.kind !== "refused" || !("challenge" in asked)) return doneOf(asked, "That didn't go through.");
  const { challenge } = asked;
  const signed = await sign(`${company}:${challenge}`);
  if ("error" in signed) return signed;
  return doneOf(await ask(path, jsonPost({ ...body, challenge }), parse), "Your passkey didn't check out.");
}

const anything = () => true as const;

export interface You {
  readonly name: string;
  readonly email?: string;
  readonly position?: string;
}

/** What someone changed in their own details: only that is sent, so a teammate's fix to the rest stays. */
export type YouChange = Readonly<Partial<Record<keyof You, string | null>>>;

export const startCompany = async (name: string, you: You) => {
  const done = doneOf(await ask(ROOT, jsonPost({ name, you }), decode(Made)), "It couldn't be started.");
  await loadCompanies();
  return done;
};

export type Claim = { readonly token: string } | { readonly invite: string };
export const lookAtInvite = async (claim: Claim) =>
  loadedOf(await ask(`${ROOT}/look`, jsonPost(claim), decode(Invited)));
export const joinCompany = async (claim: Claim, you: You) => {
  const done = doneOf(
    await ask(`${ROOT}/join`, jsonPost({ ...claim, you }), decode(Made)),
    "You didn't join.",
  );
  await loadCompanies();
  return done;
};
export const declineInvite = async (claim: Claim) => {
  const done = doneOf(await ask(`${ROOT}/decline`, jsonPost(claim), anything), "That didn't go through.");
  await loadCompanies();
  return done;
};

export const sendInvite = (company: string, email: string, role: Role) =>
  signedPost(company, companyPath(company, "/invites"), { email, role }, decode(Sent));
export const withdrawInvite = async (company: string, invite: string) =>
  doneOf(
    await ask(companyPath(company, `/invites/${invite}/withdraw`), jsonPost({}), anything),
    "It wasn't withdrawn.",
  );
export const setRole = (company: string, member: string, role: Role) =>
  signedPost(company, companyPath(company, `/members/${member}/role`), { role }, anything);
export const removeMember = async (company: string, member: string) =>
  doneOf(
    await ask(companyPath(company, `/members/${member}/remove`), jsonPost({}), anything),
    "They weren't removed.",
  );
export const leaveCompany = async (company: string) => {
  const done = doneOf(await ask(companyPath(company, "/leave"), jsonPost({}), anything), "You're still in.");
  await loadCompanies();
  return done;
};
export const saveYou = async (company: string, you: YouChange) =>
  doneOf(await ask(companyPath(company, "/me"), jsonPost(you), anything), "That didn't save.");

/** Whether the owners are emailed before something expires, or changes it for all of them. */
export const companyReminders = async (company: string, on?: boolean): Promise<Done<Reminders>> =>
  doneOf(
    await ask(
      companyPath(company, "/reminders"),
      on === undefined ? undefined : jsonPost({ on }),
      decode(Reminders),
    ),
    on === undefined ? "The reminder switch didn't load." : "That didn't save. Try again.",
  );

const projectPath = (company: string, project: string) => companyPath(company, `/projects/${project}`);
/** Whether a project is in the person's own record. The answer is theirs alone: the company isn't told. */
export const projectKept = async (company: string, project: string): Promise<Done<Keeping>> =>
  doneOf(await ask(projectPath(company, project), undefined, decode(Keeping)), "That didn't load.");
export const keepProject = async (
  company: string,
  project: string,
  part: { readonly role?: string; readonly start?: string; readonly end?: string },
) =>
  doneOf(
    await ask(projectPath(company, project), jsonPost(part), anything),
    "It wasn't added to your record.",
  );

/** What came of changing the company's record: done, or waiting for an owner to decide. */
export type Landed = "saved" | "waits";
const landedOf = (body: unknown): Landed => (jsonObject(body)?.["proposed"] === true ? "waits" : "saved");

export const addNote = async (company: string, kind: string, title: string, fields: Fields) =>
  doneOf(
    await ask(companyPath(company, "/notes"), jsonPost({ type: kind, title, fields }), landedOf),
    "That didn't save.",
  );

/** Changes the record, having an owner approve with their passkey what it holds back for that. */
async function change(
  company: CompanyView,
  path: string,
  body: object,
  fallback: string,
): Promise<Done<Landed>> {
  const at = companyPath(company.id, `/record${path}`);
  const answer = await ask(at, jsonPost(body), landedOf);
  if (answer.kind !== "refused" || !("planHash" in answer)) return doneOf(answer, fallback);
  if (company.role !== "owner")
    return { error: "Someone checked this value, so an owner has to change it, with their passkey." };
  const approved = await approve(company.id, answer.planHash, { items: answer.items });
  if ("error" in approved) return approved;
  return doneOf(await ask(at, jsonPost({ ...body, approvalId: approved.value }), landedOf), fallback);
}

async function approve(company: string, planHash: string, plan: object): Promise<Done<string>> {
  const signed = await sign(`${company}:${planHash}`);
  if ("error" in signed) return signed;
  return doneOf(
    await ask(companyPath(company, "/record/approve"), jsonPost({ ...plan, challenge: planHash }), (body) =>
      str(jsonObject(body)?.["approvalId"]),
    ),
    "Your passkey didn't check out.",
  );
}

/** Something was decided, so the bar's count of what waits there is out of date. */
const recounted = async <T>(deciding: Promise<T>): Promise<T> => {
  const done = await deciding;
  void loadCompanies();
  return done;
};

export const saveNote = (company: CompanyView, note: Pick<CompanyNote, "id" | "rev">, raw: string) =>
  change(company, `/notes/${note.id}`, { raw, baseRev: note.rev }, "That didn't save.");
export const deleteNote = (company: CompanyView, note: Pick<CompanyNote, "id" | "rev">) =>
  change(company, `/notes/${note.id}/delete`, { baseRev: note.rev }, "It wasn't deleted.");
export const decideProposal = (company: CompanyView, id: string, decision: "accept" | "reject") =>
  recounted(change(company, `/proposals/${id}`, { decision }, "That didn't go through."));

export const approveWaiting = (company: string, plan: Pick<Waiting, "approvalId" | "planHash">) =>
  recounted(approve(company, plan.planHash, { approvalId: plan.approvalId }));
export const declineWaiting = (company: string, approvalId: string) =>
  recounted(
    ask(companyPath(company, "/record/approvals/decline"), jsonPost({ approvalId }), anything).then(
      (answer) => doneOf(answer, "That didn't work."),
    ),
  );

export const confirmKind = (company: string, sha256: string, kind: string) =>
  signedPost(company, companyPath(company, `/record/files/${sha256}/kind`), { kind }, anything);
