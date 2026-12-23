import {
  companyManifest,
  companyNotes,
  isYamlList,
  memberNote,
  newNote,
  patch,
  PROFILE_PATH,
  str,
  ulid,
} from "@kipi/core";
import type { Fields, MemberDetails, PatchOp, Role } from "@kipi/core";

import { relationTarget } from "./approvals.ts";
import {
  canSee,
  COMPANY,
  disconnect,
  getConnection,
  isCompany,
  LEVELS,
  seatConnection,
  seatId,
} from "./connections.ts";
import type { Connection, Level } from "./connections.ts";
import { mutate, mutateAll } from "./mutate.ts";
import type { Context, MutationResult } from "./mutate.ts";
import { fieldsOf, freePath, listNotes } from "./notes.ts";
import type { NoteRow } from "./notes.ts";
import { manifestVersion } from "./organize.ts";
import { setSharing } from "./sharing.ts";
import type { Sql } from "./sql.ts";

/** Someone in a company, as the server's list of members has them. The record keeps no list of its own. */
export interface Member {
  readonly userId: string;
  readonly role: Role;
  /** Which change to the company's members this is from. Each one gets the next number. */
  readonly rev: number;
}

/** What each role may do, in the terms every connection is already held to. `sensitive` is the notes only owners see. */
const SEATS: Readonly<Record<Role, Pick<Connection, "level" | "sensitive">>> = {
  owner: { level: "write", sensitive: true },
  editor: { level: "write", sensitive: false },
  viewer: { level: "read", sensitive: false },
};

/** Makes an empty record a company's: its types, its first notes, and nothing shared with the Kipi team. */
export function startCompany(sql: Sql, name: string, now: number): void {
  sql.transaction(() => {
    if (isCompany(sql)) return;
    if (listNotes(sql).length > 0) throw new Error("Only an empty record can become a company's.");
    const actor = "company";
    sql.all(
      "INSERT INTO schema (version, manifest, actor, at) VALUES (?, ?, ?, ?)",
      manifestVersion(sql) + 1,
      companyManifest(),
      actor,
      now,
    );
    const written = mutateAll(
      sql,
      companyNotes(name).map((note) => ({ op: "create", class: "normal", ...note })),
      { actor, now },
    );
    if (written.status !== "applied")
      throw new Error(`The company's first notes weren't written: ${JSON.stringify(written)}`);
    setSharing(sql, false, now);
    sql.all("INSERT INTO meta (key, value) VALUES (?, '1')", COMPANY);
  });
}

const revKey = (userId: string) => `member:${seatId(userId)}`;

const lastRev = (sql: Sql, userId: string): number =>
  Number(sql.all<{ value: string }>("SELECT value FROM meta WHERE key = ?", revKey(userId))[0]?.value ?? 0);

const sawRev = (sql: Sql, { userId, rev }: Pick<Member, "userId" | "rev">) =>
  sql.all(
    `INSERT INTO meta (key, value) VALUES (?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    revKey(userId),
    String(rev),
  );

/**
 * The member's seat, brought in line with their role. None for a request that read the list of members before their
 * place in it last changed: it would give someone just removed or lowered back what they had.
 */
export function takeSeat(sql: Sql, member: Member, now: number): Connection | undefined {
  if (!isCompany(sql)) throw new Error("Only a company's record has members.");
  const { userId, role, rev } = member;
  return sql.transaction(() => {
    const last = lastRev(sql, userId);
    if (rev < last) return undefined;
    if (rev > last) sawRev(sql, member);
    return seatConnection(sql, userId, SEATS[role], now);
  });
}

/** The member's seat as it is, for a call that waited on something: none once their place changed meanwhile. */
export const seatStill = (sql: Sql, { userId, rev }: Member): Connection | undefined =>
  lastRev(sql, userId) === rev ? getConnection(sql, seatId(userId)) : undefined;

/** Ends what someone who left could do here, a request of theirs still on its way included. */
export function endSeat(sql: Sql, member: Pick<Member, "userId" | "rev">): string {
  return sql.transaction(() => {
    const id = seatId(member.userId);
    // They have joined again since.
    if (member.rev < lastRev(sql, member.userId)) return id;
    sawRev(sql, member);
    disconnect(sql, id);
    return id;
  });
}

/** What a person let one of their agents do in their own record. It does no more than that in a company. */
export type Agent = Pick<Connection, "level" | "sensitive" | "holdDays">;

const lower = (a: Level, b: Level): Level => (LEVELS.indexOf(a) <= LEVELS.indexOf(b) ? a : b);

export const agentSeat = (seat: Connection, agent: Agent): Connection => ({
  ...seat,
  level: lower(seat.level, agent.level),
  sensitive: seat.sensitive && agent.sensitive,
  directReads: false,
  holdDays: Math.max(seat.holdDays, agent.holdDays),
});

const accountOf = (note: NoteRow) => str(fieldsOf(note)["account"]);
const emailIn = (note: NoteRow) => str(fieldsOf(note)["email"]);
const sameEmail = (a: string | undefined, b: string | undefined) =>
  a !== undefined && a.toLowerCase() === b?.toLowerCase();

/**
 * A member's own note, which holds the work address a form about them takes. They write it whatever their role. A note
 * someone already made for them becomes theirs only by an address in `proven`, which the server knows is theirs: one
 * they only typed could be anyone's.
 */
export function saveMember(
  sql: Sql,
  seat: Connection,
  details: MemberDetails,
  now: number,
  proven: ReadonlyArray<string> = [],
): MutationResult {
  const team = listNotes(sql, { type: "TeamMember" });
  const mine =
    team.find((note) => accountOf(note) === seat.id) ??
    team.find(
      (note) =>
        accountOf(note) === undefined &&
        canSee(seat, note) &&
        proven.some((email) => sameEmail(emailIn(note), email)),
    );
  const ctx = { actor: ownerActor(seat), now };
  const { name } = details;
  if (!mine) {
    if (name === undefined)
      return { status: "invalid", issues: [{ field: "name", message: "Say your name first." }] };
    return mutate(
      sql,
      {
        op: "create",
        path: freePath(sql, "TeamMember", name, ulid(now)),
        raw: memberNote({ ...details, name }, seat.id),
        class: "normal",
      },
      ctx,
    );
  }
  const values = { title: name, email: details.email, position: details.position, account: seat.id };
  const ops = Object.entries(values).flatMap(([key, value]): Array<PatchOp> => {
    if (value === undefined) return [];
    return [value === null ? { op: "unset", path: [key] } : { op: "set", path: [key], value }];
  });
  if (patch(mine.raw, ops) === mine.raw)
    return { status: "applied", noteId: mine.id, rev: mine.rev, seq: mine.seq, runId: ulid(now) };
  return mutate(sql, { op: "patch", noteId: mine.id, baseRev: mine.rev, ops }, ctx);
}

/** A new note of one of the company's types, in that type's folder. */
export function addNote(sql: Sql, type: string, title: string, fields: Fields, ctx: Context): MutationResult {
  const { id: _id, type: _type, title: _title, verified: _verified, account: _account, ...given } = fields;
  return mutate(
    sql,
    {
      op: "create",
      path: freePath(sql, type, title, ulid(ctx.now)),
      raw: newNote({ type, title, ...given }),
      class: "normal",
    },
    ctx,
  );
}

export const memberOf = (sql: Sql, seatId: string): NoteRow | undefined =>
  listNotes(sql, { type: "TeamMember" }).find((note) => accountOf(note) === seatId);

/** What someone may take along of a project here: what it is called and what it is for. */
export interface ProjectLine {
  readonly title?: string;
  readonly summary?: string;
}

const LINE_CHARS = { title: 120, summary: 1_000 } as const;

const wordsOf = (text: string): ReadonlyArray<string> =>
  text.normalize("NFC").match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

const upper = (word: string) => word.toUpperCase();

/**
 * Whether a word is written as a name is: someone called Will is no reason to hold back what a project "will" do. In
 * capitals throughout, a short one is as likely to be initials, like AI, and WILL is the verb.
 */
const asName = (word: string): boolean =>
  /^\p{Lu}/u.test(word) && (word !== upper(word) || (word.length > 3 && word !== "WILL"));

/** Whether `said` has the name of someone on the team in it, or part of one, or anyone's email address. */
function namesSomeone(said: string, team: ReadonlyArray<NoteRow>): boolean {
  const text = said.normalize("NFC");
  const words = wordsOf(text);
  const written = new Set(words);
  const names = new Set(words.filter(asName).map(upper));
  const phrase = (of: ReadonlyArray<string>) => ` ${of.map(upper).join(" ")} `;
  return (
    /\S@\S/.test(text) ||
    team.some(({ title }) => {
      if (!title) return false;
      const name = wordsOf(title);
      return (
        text.includes(title.normalize("NFC")) ||
        // Nobody writes a whole name by chance, so its case says nothing.
        (name.length > 1 && phrase(words).includes(phrase(name))) ||
        name.some(
          (word) =>
            word.length > 1 &&
            (written.has(`${upper(word.charAt(0))}${word.slice(1)}`) || names.has(upper(word))),
        )
      );
    })
  );
}

/**
 * The only words of a project that leave the company, for its members' own records. None while it is for owners only,
 * and none that name someone: what is left out is as if the project never said it.
 */
export function projectLine(sql: Sql, note: NoteRow): ProjectLine | null {
  if (note.class !== "normal") return null;
  const team = listNotes(sql, { type: "TeamMember" });
  const fields = fieldsOf(note);
  const may = (field: keyof ProjectLine): ProjectLine => {
    const text = str(fields[field])?.replaceAll(/\s+/g, " ").trim();
    // The whole of it, before it is cut: half a name at the end is still someone's.
    return text && !namesSomeone(text, team) ? { [field]: text.slice(0, LINE_CHARS[field]) } : {};
  };
  return { ...may("title"), ...may("summary") };
}

/**
 * What the company's notes say this member does on a project, for them to correct before they keep it. Nothing when the
 * note about them is one `reader`, their own connection, can't see.
 */
export function partIn(
  sql: Sql,
  note: NoteRow,
  seatId: string,
  reader: Connection | undefined,
): string | undefined {
  const me = memberOf(sql, seatId);
  if (!me || !canSee(reader, me)) return undefined;
  return relationTarget(sql, note, fieldsOf(note)["lead"])?.id === me.id
    ? "Lead"
    : str(fieldsOf(me)["position"]);
}

const OWNER = "owner:";
/** An owner on the site acts as the record's person, under their own name. */
export const ownerActor = (seat: Pick<Connection, "id">): string => `${OWNER}${seat.id}`;

/** The name of whoever `actor` is, when they are a member and gave one. */
export function memberName(sql: Sql, actor: string): string | undefined {
  const id = actor.startsWith(OWNER)
    ? actor.slice(OWNER.length)
    : actor.startsWith("connection:")
      ? actor.slice("connection:".length)
      : undefined;
  if (id === undefined || !isCompany(sql)) return undefined;
  const connection = getConnection(sql, id);
  return memberOf(sql, id)?.title ?? (connection ? "A member" : "Someone who left");
}

/** The name on the company's profile, on one line, for the lists that show it outside the record. */
export function companyName(sql: Sql): string | undefined {
  if (!isCompany(sql)) return undefined;
  const title = listNotes(sql, { type: "Company" }).find((note) => note.path === PROFILE_PATH)?.title;
  return title?.replaceAll(/\s+/g, " ").trim().slice(0, 120) || undefined;
}

const EMAIL_RULES = [
  "Which email: a field about the applicant, a founder or a contact person takes that person's own work email from team/, and `you` is the person you are filling this for. A field about the company, or a login the team shares, takes the address in `company` whose use fits the form, else the one for general.",
  "Never use a private address, someone's sign-in address or one the notes don't hold. If none fits, leave it empty and ask which to use, then offer to save it in contacts/ or team/.",
];

/** Which address a company's form takes: the member's own, and the company's by what each is for. */
export function emailsFor(facts: ReadonlyArray<NoteRow>, seatId: string | undefined) {
  const you = facts.find((note) => note.type === "TeamMember" && accountOf(note) === seatId);
  return {
    you: you ? { name: you.title, email: emailIn(you) ?? null } : null,
    company: facts.flatMap((note) => {
      if (note.type !== "Contact") return [];
      const uses = fieldsOf(note)["use_for"];
      return [{ email: emailIn(note), for: isYamlList(uses) ? uses : [] }];
    }),
    rules: EMAIL_RULES,
  };
}

/** What every company form needs whatever it asks: the profile, the addresses, and who is filling it. */
export const firstForForms = (facts: ReadonlyArray<NoteRow>, seatId: string | undefined): Array<string> =>
  facts
    .filter(
      (note) =>
        note.path === PROFILE_PATH ||
        note.type === "Contact" ||
        (note.type === "TeamMember" && accountOf(note) === seatId),
    )
    .map((note) => note.id);
