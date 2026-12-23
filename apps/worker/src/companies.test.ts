import { describe, expect, it } from "vite-plus/test";

import { testPostgres } from "../test/postgres.ts";
import {
  changeMember,
  companiesOf,
  companyFor,
  createCompany,
  declineInvite,
  INVITE_MS,
  invite,
  inviteFor,
  invitesOf,
  invitesTo,
  joinCompany,
  mayMail,
  membersOf,
  nameCompany,
  OPEN_INVITES,
  tell,
  withdrawInvite,
} from "./companies.ts";
import { ownerOf } from "./registry.ts";
import type { Role } from "@kipi/core";

const db = testPostgres();
const T0 = Date.UTC(2026, 11, 23);
const BASE = "a".repeat(64);
const ACME = { id: "acme", baseId: BASE, name: "Acme Robotics" };

const started = () => createCompany(db, { ...ACME, userId: "priya" });
async function invited(email: string, role: Role, invitedBy = "priya") {
  const made = await invite(db, { companyId: "acme", email, role, invitedBy }, T0);
  if (typeof made === "string") throw new Error(made);
  return made;
}
async function joined(userId: string, role: Role) {
  const { token } = await invited(`${userId}@acme.example`, role);
  await joinCompany(db, { token }, userId, T0);
}
const roles = async () =>
  Object.fromEntries((await membersOf(db, "acme")).map(({ userId, role }) => [userId, role]));
const change = async (by: string, userId: string, role?: Role, from?: Role) => {
  const has = (await membersOf(db, "acme")).find((member) => member.userId === userId)?.role ?? "viewer";
  const to = role && { role, from: from ?? has };
  const result = await changeMember(db, { companyId: "acme", userId, by, to });
  return typeof result === "string" ? result : "changed";
};

describe("companies", () => {
  it("belongs to whoever started it, and nobody else finds it", async () => {
    await started();
    expect(await companiesOf(db, "priya")).toEqual([{ ...ACME, role: "owner", rev: 1 }]);
    expect(await companiesOf(db, "nadia")).toEqual([]);
    expect(await companyFor(db, "acme", "nadia")).toBeUndefined();
    const { rows } = await db.query(`select "ownerId", "usageSharing" from "bases"`);
    expect(rows).toEqual([{ ownerId: "company:acme", usageSharing: false }]);
  });

  it("lets one person in per link, once, until it runs out", async () => {
    await started();
    const { token } = await invited("nadia@acme.example", "editor");
    expect(await inviteFor(db, { token }, T0)).toMatchObject({ company: "Acme Robotics", role: "editor" });
    expect(await inviteFor(db, { token }, T0 + INVITE_MS)).toBeUndefined();
    expect(await joinCompany(db, { token }, "nadia", T0 + INVITE_MS)).toBeUndefined();
    const both = await Promise.all(["nadia", "mallory"].map((user) => joinCompany(db, { token }, user, T0)));
    expect(both.filter(Boolean)).toEqual(["acme"]);
    expect(Object.keys(await roles())).toHaveLength(2);
  });

  it("shows an invite to its own address only, and that address can take it without the link", async () => {
    await started();
    const { id } = await invited("Nadia@Acme.example", "viewer");
    expect(await invitesTo(db, "nadia@acme.example", T0)).toHaveLength(1);
    expect(await invitesTo(db, "mallory@acme.example", T0)).toEqual([]);
    expect(await joinCompany(db, { id, email: "mallory@acme.example" }, "mallory", T0)).toBeUndefined();
    expect(await joinCompany(db, { id, email: "nadia@acme.example" }, "nadia", T0)).toBe("acme");
    expect(await roles()).toEqual({ priya: "owner", nadia: "viewer" });
  });

  it("replaces an address's older invite, and a declined or withdrawn one lets nobody in", async () => {
    await started();
    const first = await invited("nadia@acme.example", "owner");
    const second = await invited("NADIA@acme.example", "viewer");
    expect(await joinCompany(db, { token: first.token }, "nadia", T0)).toBeUndefined();
    expect(await invitesOf(db, "acme", T0)).toMatchObject([{ id: second.id, role: "viewer" }]);
    expect(await declineInvite(db, { token: second.token }, T0)).toBe(true);
    expect(await joinCompany(db, { token: second.token }, "nadia", T0)).toBeUndefined();
    const third = await invited("nadia@acme.example", "viewer");
    expect(await withdrawInvite(db, { companyId: "other", id: third.id, by: "priya" })).toBe(false);
    expect(await withdrawInvite(db, { companyId: "acme", id: third.id, by: "lowered" })).toBe(false);
    expect(await withdrawInvite(db, { companyId: "acme", id: third.id, by: "priya" })).toBe(true);
    expect(await joinCompany(db, { token: third.token }, "nadia", T0)).toBeUndefined();
  });

  it("never lowers someone already in who takes another invite", async () => {
    await started();
    const { token } = await invited("priya@acme.example", "viewer");
    expect(await joinCompany(db, { token }, "priya", T0)).toBe("acme");
    expect(await roles()).toEqual({ priya: "owner" });
  });

  it("lets no one but an owner invite, even one removed a moment before", async () => {
    await started();
    await joined("nadia", "owner");
    const asked = { companyId: "acme", email: "x@else.example", role: "owner", invitedBy: "nadia" } as const;
    expect(await change("priya", "nadia", "editor")).toBe("changed");
    expect(await invite(db, asked, T0)).toBe("not-owner");
    expect(await change("priya", "nadia")).toBe("changed");
    expect(await invite(db, asked, T0)).toBe("not-owner");
    expect(await invitesOf(db, "acme", T0)).toEqual([]);
  });

  it("keeps a limit on open invites", async () => {
    await started();
    for (let n = 0; n < OPEN_INVITES; n++) await invited(`p${n}@acme.example`, "viewer");
    const over = {
      companyId: "acme",
      email: "one@more.example",
      role: "viewer",
      invitedBy: "priya",
    } as const;
    expect(await invite(db, over, T0)).toBe("full");
    expect(await invite(db, over, T0 + INVITE_MS)).not.toBe("full");
  });

  it("emails an address once a day from one account and rarely from all, however often it is invited", async () => {
    const mail = (userId: string, email: string, now = T0) => mayMail(db, { userId, email }, now);
    expect(await mail("priya", "Nadia@acme.example")).toBe(true);
    expect(await mail("priya", "nadia@acme.example")).toBe(false);
    expect(await mail("priya", "nadia+again@acme.example")).toBe(false);
    expect(await mail("priya", "n.karim@gmail.com")).toBe(true);
    expect(await mail("priya", "nk.arim+x@googlemail.com")).toBe(false);
    expect(await mail("m1", "nadia@acme.example")).toBe(true);
    expect(await mail("m2", "nadia@acme.example")).toBe(true);
    expect(await mail("m3", "nadia@acme.example")).toBe(false);
    const sent = [];
    for (let n = 0; n < 30; n++) sent.push(await mail("spam", `p${n}@acme.example`));
    expect(sent.filter(Boolean)).toHaveLength(20);
    expect(await mail("priya", "nadia@acme.example", T0 + INVITE_MS)).toBe(true);
  });

  it("lets only an owner change or remove someone, and anyone leave", async () => {
    await started();
    await joined("nadia", "editor");
    await joined("lena", "viewer");
    expect(await change("nadia", "lena", "editor")).toBe("not-owner");
    expect(await change("nadia", "nadia", "owner")).toBe("not-owner");
    expect(await change("nadia", "lena")).toBe("not-owner");
    expect(await change("priya", "nobody", "viewer")).toBe("gone");
    expect(await change("priya", "lena", "editor")).toBe("changed");
    expect(await change("nadia", "nadia")).toBe("changed");
    expect(await roles()).toEqual({ priya: "owner", lena: "editor" });
  });

  it("gives a role only over the one it was asked for, so a step nobody signed is never taken", async () => {
    await started();
    await joined("nadia", "owner");
    await joined("bob", "editor");
    // Priya asks to keep Bob an owner while Nadia lowers him: with no raise to sign, it must not raise him now.
    expect(await change("nadia", "bob", "viewer")).toBe("changed");
    expect(await change("priya", "bob", "owner", "owner")).toBe("moved");
    // And one she signed as editor to owner doesn't take a viewer there.
    expect(await change("priya", "bob", "owner", "editor")).toBe("moved");
    expect(await roles()).toEqual({ priya: "owner", nadia: "owner", bob: "viewer" });
  });

  it("numbers each change to its members, and someone who comes back is past the one that removed them", async () => {
    await started();
    const revOf = async (user: string) => (await companyFor(db, "acme", user))?.rev ?? 0;
    await joined("nadia", "editor");
    const first = await revOf("nadia");
    expect(first).toBeGreaterThan(await revOf("priya"));
    const lowered = await changeMember(db, {
      companyId: "acme",
      userId: "nadia",
      by: "priya",
      to: { role: "viewer", from: "editor" },
    });
    expect(lowered).toEqual({ rev: await revOf("nadia") });
    expect(await revOf("nadia")).toBeGreaterThan(first);
    const removed = await changeMember(db, { companyId: "acme", userId: "nadia", by: "priya" });
    await joined("nadia", "viewer");
    if (typeof removed === "string") throw new Error(removed);
    expect(await revOf("nadia")).toBeGreaterThan(removed.rev);
  });

  it("always keeps an owner", async () => {
    await started();
    expect(await change("priya", "priya")).toBe("last-owner");
    expect(await change("priya", "priya", "viewer")).toBe("last-owner");
    await joined("nadia", "owner");
    expect(await change("priya", "nadia", "viewer")).toBe("changed");
    // The other's own request, sent before that landed: they are no owner now.
    expect(await change("nadia", "priya", "viewer")).toBe("not-owner");
    expect(await roles()).toEqual({ priya: "owner", nadia: "viewer" });
  });

  it("takes back what an owner invited when they stop being one", async () => {
    await started();
    await joined("nadia", "owner");
    const { token } = await invited("friend@else.example", "owner", "nadia");
    expect(await change("priya", "nadia")).toBe("changed");
    expect(await joinCompany(db, { token }, "friend", T0)).toBeUndefined();
  });

  it("takes a new name for the lists, and only for that company", async () => {
    await started();
    await createCompany(db, { id: "other", baseId: "b".repeat(64), name: "Other", userId: "priya" });
    await nameCompany(db, BASE, "Acme Farms");
    expect((await companiesOf(db, "priya")).map(({ name }) => name)).toEqual(["Acme Farms", "Other"]);
  });

  it("is nobody's own record, so a laptop's token for one names no person", async () => {
    await started();
    await db.query(`insert into "bases" ("id", "ownerId") values ('b', 'tomas')`);
    expect(await ownerOf(db, BASE)).toBeUndefined();
    expect(await ownerOf(db, "b")).toBe("tomas");
  });

  it("tells each member's own record of a project, and one that fails keeps no other from it", async () => {
    await started();
    await joined("nadia", "viewer");
    await joined("lena", "editor");
    for (const owner of ["priya", "nadia", "lena", "stranger"])
      await db.query(`insert into "bases" ("id", "ownerId") values ($1, $1)`, [owner]);
    const told = { project: "p", rev: 2, line: { title: "Gripper v2" } };
    const heard: Array<string> = [];
    const hear = async (baseId: string, said: object) => {
      expect(said).toEqual({ ...told, company: { id: "acme", name: "Acme Robotics" } });
      if (baseId === "nadia") throw new Error("unreachable");
      heard.push(baseId);
    };
    await expect(tell(db, hear)(BASE, told)).rejects.toThrow(/weren't told/);
    expect(heard.toSorted()).toEqual(["lena", "priya"]);
    await change("priya", "lena");
    heard.length = 0;
    await expect(tell(db, hear)(BASE, told)).rejects.toThrow(/weren't told/);
    expect(heard).toEqual(["priya"]);
  });
});
