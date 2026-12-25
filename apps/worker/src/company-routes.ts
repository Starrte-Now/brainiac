import { createHash } from "node:crypto";

import { isDay, isFields, isRole, isYamlValue, ulid } from "@kipi/core";
import type { MemberDetails, Refusal, Role } from "@kipi/core";
import { seatId } from "@kipi/base";
import type { MutationResult } from "@kipi/base";
import { type } from "arktype";

import { nameInMail } from "./auth/email.ts";
import type { Mailer } from "./auth/email.ts";
import type { Caller, Signed } from "./base.ts";
import {
  changeMember,
  COMPANIES_EACH,
  companiesOf,
  companyFor,
  createCompany,
  declineInvite,
  invite,
  inviteFor,
  invitesOf,
  invitesTo,
  joinCompany,
  mayMail,
  membersOf,
  withdrawInvite,
} from "./companies.ts";
import type { Claim, Company, Invite, Refused } from "./companies.ts";
import type { Env } from "./env.ts";
import type { Db } from "./registry.ts";
import { failed, json, refusal, serveApi, trusted, refuseSwitched } from "./site.ts";
import type { Session } from "./site.ts";

const ROOT = "/api/companies";
/** Who someone is in their own record. In the company's they are a member. */
const PERSON: Caller = { actor: "human" };
export const isCompanyRoute = (pathname: string): boolean =>
  pathname === ROOT || pathname.startsWith(`${ROOT}/`);

export interface CompanyDeps {
  /** One connection, which every statement of this request shares. */
  readonly db: Db;
  readonly person: NonNullable<Awaited<ReturnType<Session>>>;
  /** The person's verified sign-in address, and other members', for the owners who let them in. */
  readonly emailsOf: (userIds: ReadonlyArray<string>) => Promise<Map<string, string>>;
  readonly mail: Mailer | undefined;
  readonly now: number;
}

const Line = type("string.trim").to("1 <= string <= 120");
const Email = type("string.trim").to("string.email <= 254");
const Token = type(/^[\w-]{43}$/);
const Id = type(/^[\w-]{1,64}$/);
const You = type({ name: Line, "email?": Email.or("null"), "position?": Line.or("null") });
const Me = You.partial();
const NewCompany = type({ name: Line, you: You });
const Held = type({ token: Token }).or({ invite: Id });
const Joining = Held.and({ you: You });
const Inviting = type({ email: Email, role: "string", "challenge?": "string <= 128" });
const Roling = type({ role: "string", "challenge?": "string <= 128" });
const When = type("string.trim").narrow(isDay);
const Part = type({ "role?": Line, "start?": When, "end?": When });
const Switch = type({ on: "boolean" });
const Adding = type({ type: "1 <= string <= 60", title: Line, "fields?": "object" });

const detailsOf = ({ name, email, position }: typeof Me.infer): MemberDetails => ({
  ...(name !== undefined && { name }),
  ...(email !== undefined && { email }),
  ...(position !== undefined && { position }),
});

const NOTE = "[0-9A-HJKMNP-TV-Z]{26}";
/** What a member may ask of the company's record. The record then holds each call to their role. */
const MEMBER_ROUTES: ReadonlyArray<readonly ["GET" | "POST", RegExp]> = [
  ["GET", /^\/(?:notes|schema|proposals)$/],
  ["POST", /^\/files$/],
  ["POST", new RegExp(`^/notes/${NOTE}(?:/(?:move|delete))?$`)],
];
/** What only an owner may. The rest of the site's API is about a person: their agents, secrets, emails and plan. */
const OWNER_ROUTES: typeof MEMBER_ROUTES = [
  ["GET", /^\/(?:approvals|deleted|files)$/],
  ["POST", /^\/(?:approve|approvals\/decline)$/],
  ["POST", new RegExp(`^/proposals/${NOTE}$`)],
  ["POST", new RegExp(`^/notes/${NOTE}/classify$`)],
  ["POST", /^\/files\/[0-9a-f]{64}\/(?:token|kind|share|retry)$/],
];
const allows = (routes: typeof MEMBER_ROUTES, method: string, path: string) =>
  routes.some(([allowed, route]) => allowed === method && route.test(path));

const hashOf = (change: object) => createHash("sha256").update(JSON.stringify(change)).digest("base64url");

const WHY: Readonly<Record<Refused, readonly [number, string]>> = {
  moved: [409, "Someone's role changed just now. Look again."],
  gone: [404, "They aren't in this company any more."],
  "last-owner": [409, "A company needs an owner. Make someone else an owner first."],
  "not-owner": [403, "Only an owner can do that."],
};

export function inviteEmail(
  { email, company: called, role }: Pick<Invite, "email" | "company" | "role">,
  inviter: string,
  link: string,
) {
  const company = nameInMail(called) || "a company";
  const by = nameInMail(inviter) || "Someone";
  const as = { owner: "an owner", editor: "an editor", viewer: "a viewer" }[role];
  return {
    to: email,
    subject: `${by} invited you to ${company} on Kipi`,
    text: [
      `${by} invited you to join ${company} on Kipi as ${as}.`,
      `Join here, with the Kipi account you already have or a new one:\n${link}`,
      "The link works once and runs out in 7 days. Your own Kipi record stays yours: the company never sees it.",
      "If you don't know them, ignore this email.",
    ].join("\n\n"),
  };
}

const gone = () => failed(404, "This invite was used, withdrawn or has run out. Ask for a new one.");

const written = (result: MutationResult): Response | undefined => {
  switch (result.status) {
    case "applied":
      return undefined;
    case "invalid":
      return failed(400, result.issues.map((issue) => issue.message).join(" "));
    case "forbidden":
      return failed(403, result.reason);
    case "conflict":
      return failed(409, "This note changed just now. Try again.");
    case "proposed":
      return json({ proposed: true }, 202);
    case "needsApproval":
      return failed(409, "Someone checked this, so changing it needs an owner's passkey.");
  }
};

export async function routeCompanies(
  request: Request,
  env: Pick<Env, "BASE" | "USERCONTENT_ORIGIN" | "TYPST">,
  { db, person, emailsOf, mail, now }: CompanyDeps,
): Promise<Response> {
  const { pathname, origin } = new URL(request.url);
  const post = request.method === "POST";
  if (post ? !trusted(request, pathname) : request.method !== "GET") return failed(403, "Forbidden");
  const { userId } = person;
  const switched = refuseSwitched(request, userId);
  if (switched) return switched;
  const recordOf = (baseId: string) => env.BASE.get(env.BASE.idFromString(baseId));
  const myEmail = async () => (await emailsOf([userId])).get(userId);
  const [, id, rest = ""] = /^\/api\/companies\/([\w-]{1,64})(\/.*)?$/.exec(pathname) ?? [];
  const inRecord = /^\/record(\/.*)$/.exec(rest)?.[1];
  const body: unknown = post && inRecord === undefined ? await request.json().catch(() => null) : null;

  if (id === undefined) {
    if (!post) {
      const email = await myEmail();
      const invites = email === undefined ? [] : await invitesTo(db, email, now);
      const mine = await companiesOf(db, userId);
      return json({
        companies: await Promise.all(
          mine.map(async ({ id: company, name, role, rev, baseId }) => ({
            id: company,
            name,
            role,
            // Only an owner decides. A record that doesn't answer never hides the list.
            waiting:
              role === "owner"
                ? await recordOf(baseId)
                    .waitingCount({ actor: "member", member: { userId, role, rev } })
                    .catch(() => 0)
                : 0,
          })),
        ),
        invites: invites.map(({ id: of, company, role, expiresAt }) => ({
          id: of,
          company,
          role,
          expiresAt: new Date(expiresAt).getTime(),
        })),
      });
    }
    const asked = NewCompany(body);
    if (asked instanceof type.errors) return failed(400, "Give the company a name, and your own.");
    const started = (await companiesOf(db, userId)).filter(({ role }) => role === "owner");
    if (started.length >= COMPANIES_EACH)
      return failed(409, `You can own up to ${COMPANIES_EACH} companies.`);
    const company = { id: ulid(now), name: asked.name, baseId: env.BASE.newUniqueId().toString() };
    // The record first: one nobody is registered to is never reached, and a company always finds its record ready.
    const record = recordOf(company.baseId);
    await record.startCompany(asked.name);
    const refused = written(
      await record.saveMember({ userId, role: "owner", rev: 1 }, detailsOf(asked.you), []),
    );
    if (refused) return refused;
    await createCompany(db, { ...company, userId });
    return json({ id: company.id });
  }

  if (post && rest === "" && (id === "look" || id === "join" || id === "decline")) {
    const held = Held(body);
    if (held instanceof type.errors) return failed(400, "Open the invite's link again.");
    const email = "invite" in held ? await myEmail() : undefined;
    if ("invite" in held && email === undefined) return gone();
    const claim: Claim = "token" in held ? { token: held.token } : { id: held.invite, email: email ?? "" };
    if (id === "decline") return (await declineInvite(db, claim, now)) ? json({ declined: true }) : gone();
    const found = await inviteFor(db, claim, now);
    if (!found) return gone();
    if (id === "look")
      return json({
        company: found.company,
        role: found.role,
        email: found.email,
        expiresAt: new Date(found.expiresAt).getTime(),
      });
    const joining = Joining(body);
    if (joining instanceof type.errors) return failed(400, "Say the name people there know you by.");
    const joined = await joinCompany(db, claim, userId, now);
    const company = joined === undefined ? undefined : await companyFor(db, joined, userId);
    if (!company) return gone();
    // They are in whether or not this lands: the company page asks for it again.
    // Holding the link shows the invited address is theirs, as signing in with it does.
    await recordOf(company.baseId).saveMember(
      { userId, role: company.role, rev: company.rev },
      detailsOf(joining.you),
      [found.email],
    );
    return json({ id: company.id });
  }

  const company = await companyFor(db, id, userId);
  // The same answer for a company that isn't there, so nobody learns which ids are.
  if (!company) return failed(404, "No such company, or you aren't in it.");
  const record = recordOf(company.baseId);
  const member = { userId, role: company.role, rev: company.rev };
  const caller = { actor: "member", member };
  const owner = company.role === "owner";

  if (inRecord !== undefined) {
    const allowed =
      allows(MEMBER_ROUTES, request.method, inRecord) ||
      (owner && allows(OWNER_ROUTES, request.method, inRecord));
    if (!allowed) return failed(owner ? 404 : 403, owner ? "Not found" : "Only an owner can do that.");
    const session: Session = async () => ({
      ...person,
      baseId: company.baseId,
      // A check names the company too, so one made for a change here never passes in the person's own record.
      approval: (action) => person.approval(`${company.id}:${action}`),
      caller,
    });
    return serveApi(request, env, session, `/api${inRecord}`);
  }

  /** The change's name, once the owner's passkey signed it, or what to answer to have them sign. */
  const checked = async (plan: object, challenge: string | undefined): Promise<Response | undefined> => {
    const about = { company: company.id, ...plan };
    const expected = hashOf(about);
    if (challenge !== expected)
      return json({ needsApproval: true, challenge: expected } satisfies Refusal, 409);
    const signature = await person.approval(`${company.id}:${expected}`);
    const signed: Signed | undefined = signature && { challenge: expected, signature };
    const kept = signed && (await record.keepCheck(about, signed, caller));
    if (typeof kept === "object") return refusal(kept);
    if (!kept)
      return json(
        { needsPasskey: true, error: "Confirm with your passkey to approve this." } satisfies Refusal,
        403,
      );
    return undefined;
  };

  const project = new RegExp(`^/projects/(${NOTE})$`).exec(rest)?.[1];
  if (project !== undefined) return keep(project);
  if (!post && rest === "") return companyView(company, { db, record, userId, emailsOf, now });
  if (rest === "/reminders") {
    if (!owner) return failed(403, "Only an owner can do that.");
    const asked = post ? Switch(body) : undefined;
    if (asked instanceof type.errors) return failed(400, "Say whether the reminders are on.");
    const set = await record.companyReminders(caller, asked?.on);
    return "status" in set ? refusal(set) : json(set);
  }
  if (!post) return failed(404, "Not found");

  if (rest === "/me") {
    const you = Me(body);
    if (you instanceof type.errors)
      return failed(400, "Give your name, and an email address if you have one.");
    const email = await myEmail();
    return (
      written(await record.saveMember(member, detailsOf(you), email === undefined ? [] : [email])) ??
      json({ saved: true })
    );
  }
  if (rest === "/notes") {
    const adding = Adding(body);
    const fields = adding instanceof type.errors ? undefined : (adding.fields ?? {});
    if (adding instanceof type.errors || !isYamlValue(fields) || !isFields(fields))
      return failed(400, "Say what kind of note it is, and give it a title.");
    const result = await record.addNote(adding.type, adding.title, fields, caller);
    return result.status === "applied" ? json({ id: result.noteId }) : (written(result) ?? json({}));
  }
  if (rest === "/leave") return change(userId);

  if (!owner) return failed(403, "Only an owner can do that.");
  if (rest === "/invites") {
    const asked = Inviting(body);
    if (asked instanceof type.errors || !isRole(asked.role))
      return failed(400, "Give their email address, and what they can do.");
    const { email, role } = asked;
    const unsigned = await checked({ invite: email.toLowerCase(), role }, asked.challenge);
    if (unsigned) return unsigned;
    const made = await invite(db, { companyId: company.id, email, role, invitedBy: userId }, now);
    if (made === "not-owner") return failed(...WHY[made]);
    if (made === "full") return failed(409, "Too many invites are open. Withdraw one first.");
    // After the #, which the browser never sends, so no request log holds it.
    const link = `${origin}/join#${made.token}`;
    const team = await record.team(member);
    if ("status" in team) return refusal(team);
    const by = team.find((mate) => mate.seat === seatId(userId))?.name ?? "Someone";
    let mailed = false;
    try {
      if (mail && (await mayMail(db, { userId, email }, now))) {
        await mail(inviteEmail({ email, company: company.name, role }, by, link));
        mailed = true;
      }
    } catch (error) {
      console.error("company invite email failed", { company: company.id, error: String(error) });
    }
    return json({ link, mailed });
  }
  const withdrawn = /^\/invites\/([\w-]{1,64})\/withdraw$/.exec(rest)?.[1];
  if (withdrawn !== undefined)
    return (await withdrawInvite(db, { companyId: company.id, id: withdrawn, by: userId }))
      ? json({ withdrawn: true })
      : failed(404, "That invite is gone.");
  const [, of, action] = /^\/members\/([\w-]{1,64})\/(role|remove)$/.exec(rest) ?? [];
  if (of === undefined) return failed(404, "Not found");
  const target = (await membersOf(db, company.id)).find((each) => seatId(each.userId) === of);
  if (!target) return failed(...WHY.gone);
  if (action === "remove") return change(target.userId);
  const asked = Roling(body);
  if (asked instanceof type.errors || !isRole(asked.role)) return failed(400, "Say what they can do.");
  const to = { role: asked.role, from: target.role };
  if (to.role === to.from) return json({ changed: true });
  const unsigned =
    RANK[to.role] > RANK[to.from] ? await checked({ member: of, ...to }, asked.challenge) : undefined;
  return unsigned ?? change(target.userId, to);

  /** One project in the member's own record: whether it is there, and on a post, proposing it to them. */
  async function keep(noteId: string): Promise<Response> {
    if (!company) return failed(404, "Not found");
    const said = await record.project(noteId, caller);
    if (!said) return failed(404, "No such project, or it's for owners only.");
    if ("status" in said) return refusal(said);
    const { line, role } = said;
    const own = recordOf(person.baseId);
    const had = await own.keeping(company.id, noteId, PERSON);
    if ("status" in had) return refusal(had);
    if (!post) return json({ ...had, ...(role && { role }), ...line });
    const part = Part(body);
    if (part instanceof type.errors)
      return failed(400, "Write dates like 2026-03, or only the year, and your part on one short line.");
    if (!line) return failed(409, "This project is for owners only, so none of it leaves the company.");
    const { title } = line;
    if (title === undefined)
      return failed(
        409,
        "This project's name has someone's name or email in it, so it can't leave the company. Add the project to your record yourself, in your own words.",
      );
    // Their record already listens, so there is nothing to ask for and nothing to take back.
    if (had.state !== "no") return json(had);
    const of = { id: company.id, name: company.name };
    const kept = await own.keepProject({ ...said, company: of, line: { ...line, title } }, part, PERSON);
    if ("status" in kept) return written(kept) ?? json({ state: "waiting" });
    // It may have changed since it was read, and been told while their record didn't listen yet.
    const latest = await record.project(noteId, caller);
    const seen = latest && !("status" in latest) ? latest : undefined;
    if (seen?.rev === said.rev) return json(kept);
    if (seen) await own.hearProject({ ...seen, company: of });
    const left = seen
      ? await own.keeping(company.id, noteId, PERSON)
      : await own.unkeep(company.id, noteId, PERSON);
    return "status" in left ? refusal(left) : json(left);
  }

  async function change(
    who: string,
    given?: { readonly role: Role; readonly from: Role },
  ): Promise<Response> {
    if (!company) return failed(404, "Not found");
    const result = await changeMember(db, { companyId: company.id, userId: who, by: userId, to: given });
    if (typeof result === "string") return failed(...WHY[result]);
    // The list above already stops them. This ends what their seat holds in the record, and what is on its way there.
    if (given) await record.seat({ userId: who, role: given.role, rev: result.rev });
    else await record.unseat({ userId: who, rev: result.rev });
    return json({ changed: true });
  }
}

const RANK: Readonly<Record<Role, number>> = { viewer: 0, editor: 1, owner: 2 };

async function companyView(
  company: Company,
  {
    db,
    record,
    userId,
    emailsOf,
    now,
  }: Pick<CompanyDeps, "db" | "emailsOf" | "now"> & {
    readonly record: ReturnType<Env["BASE"]["get"]>;
    readonly userId: string;
  },
) {
  // The record says first whether their place is still what the server found: owners see more than the rest below.
  const member = { userId, role: company.role, rev: company.rev };
  const team = await record.team(member);
  if ("status" in team) return refusal(team);
  const members = await membersOf(db, company.id);
  const current = members.find((each) => each.userId === userId);
  if (current?.rev !== company.rev) return failed(...WHY.moved);
  const owner = current.role === "owner";
  // Which account joined is for the owners, who let it in. Everyone else sees the work address its member gave.
  const accounts = owner ? await emailsOf(members.map((each) => each.userId)) : new Map<string, string>();
  const invites = owner ? await invitesOf(db, company.id, now) : [];
  // And last, since looking those up takes a while.
  const named = await record.companyName(member);
  if ("status" in named) return refusal(named);
  return json({
    id: company.id,
    name: named.name ?? company.name,
    role: company.role,
    members: members.map(({ userId: who, role, joinedAt }) => {
      const seat = seatId(who);
      const { name: called, email, position } = team.find((mate) => mate.seat === seat) ?? {};
      const account = accounts.get(who);
      return {
        id: seat,
        role,
        joinedAt: new Date(joinedAt).getTime(),
        ...(who === userId && { you: true }),
        ...(called && { name: called }),
        ...(email && { email }),
        ...(position && { position }),
        ...(account && { account }),
      };
    }),
    invites: invites.map(({ id, email, role, expiresAt }) => ({
      id,
      email,
      role,
      expiresAt: new Date(expiresAt).getTime(),
    })),
  });
}
