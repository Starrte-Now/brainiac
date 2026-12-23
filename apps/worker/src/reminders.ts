import type { Reminder } from "@kipi/base";

import { nameInMail, plainLine } from "./auth/email.ts";
import type { Mailer } from "./auth/email.ts";
import type { Db } from "./registry.ts";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

interface Words {
  readonly why: string;
  readonly next: string;
  readonly off: string;
}

const email = (to: string, subject: string, { lines, private: hidden }: Reminder, about: Words) => ({
  to,
  subject,
  text: [
    about.why,
    lines.map((line) => `- ${line}`).join("\n"),
    hidden > 0 ? `${plural(hidden, "private item", "private items")} too, shown only when you sign in.` : "",
    about.next,
    about.off,
  ]
    .filter(Boolean)
    .join("\n\n"),
});

export const reminderEmail = (to: string, reminder: Reminder, origin: string) =>
  email(to, "Something in your Kipi record expires soon", reminder, {
    why: "Kipi reminds you 60, 30 and 7 days before something in your record expires, and on the day.",
    next: `See what relies on it, and add the renewed one: ${origin}/`,
    off: `Turn these reminders off at ${origin}/emails.`,
  });

function companyReminderEmail(
  to: string,
  reminder: Reminder,
  origin: string,
  { id, name }: { readonly id: string; readonly name: string },
) {
  const company = nameInMail(name) || "your company";
  const page = `${origin}/c/${id}`;
  // Its editors write the titles and its name, and a person's own are theirs alone.
  return email(
    to,
    `Something at ${company} expires soon`,
    { ...reminder, lines: reminder.lines.map(plainLine) },
    {
      why: `Kipi reminds the owners of ${company} 60, 30 and 7 days before something in its record expires, and on the day.`,
      next: `Open ${company}, and add the renewed one: ${page}`,
      off: `Any owner can turn these reminders off, for all of you, on its page: ${page}`,
    },
  );
}

export type Remind = (baseId: string, reminder: Reminder) => Promise<void>;

/**
 * Mails a person's reminder to them, or a company's to whoever owns it now. It fails only when nobody is known to have
 * got it, so the job may run again: a send that failed after all arrived is mailed twice, which beats a document that
 * expires in silence. An owner whose mail failed while another's went out hears of the next stage.
 */
export const remind =
  (db: Db, emailOf: (userId: string) => Promise<string | undefined>, mail: Mailer, origin: string): Remind =>
  async (baseId, reminder) => {
    if (reminder.lines.length === 0 && reminder.private === 0) return;
    const recipients = async () =>
      (
        await db.query<{ userId: string; id: string | null; name: string | null }>(
          `select coalesce(m."userId", b."ownerId") as "userId", c."id", c."name" from "bases" b
           left join "companies" c on c."baseId" = b."id"
           left join "company_members" m on m."companyId" = c."id" and m."role" = 'owner'
           where b."id" = $1 and b."deletedAt" is null and (m."userId" is not null or b."ownerId" not like 'company:%')`,
          [baseId],
        )
      ).rows;
    // Looking up an address takes a while, and owners may come and go meanwhile. So the list is read again after each
    // round, until it has nobody new.
    const addresses = new Map<string, string | undefined | { readonly error: unknown }>();
    let people = await recipients();
    for (
      let fresh = people;
      fresh.length > 0;
      fresh = people.filter(({ userId }) => !addresses.has(userId))
    ) {
      await Promise.all(
        fresh.map(async ({ userId }) =>
          addresses.set(userId, await emailOf(userId).catch((error: unknown) => ({ error }))),
        ),
      );
      people = await recipients();
    }
    const sent = await Promise.allSettled(
      people.map(async ({ userId, id, name }) => {
        const to = addresses.get(userId);
        if (typeof to === "object") throw to.error;
        if (!to) return false;
        await mail(
          id === null
            ? reminderEmail(to, reminder, origin)
            : companyReminderEmail(to, reminder, origin, { id, name: name ?? "" }),
        );
        return true;
      }),
    );
    const failed = sent.filter((each) => each.status === "rejected").map((each) => String(each.reason));
    if (failed.length === 0) return;
    if (!sent.some((each) => each.status === "fulfilled" && each.value))
      throw new Error(`A reminder reached nobody: ${failed.join("; ")}`);
    console.error("company reminder missed an owner", { base: baseId, errors: failed });
  };
