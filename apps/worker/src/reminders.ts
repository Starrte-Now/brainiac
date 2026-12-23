import type { Reminder } from "@kipi/base";

import type { Mailer } from "./auth/email.ts";
import type { Db } from "./registry.ts";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function reminderEmail(to: string, reminder: Reminder, origin: string) {
  return {
    to,
    subject: "Something in your Kipi record expires soon",
    text: [
      "Kipi reminds you 60, 30 and 7 days before something in your record expires, and on the day.",
      reminder.lines.map((line) => `- ${line}`).join("\n"),
      reminder.private > 0
        ? `${plural(reminder.private, "private item", "private items")} too, shown only when you sign in.`
        : "",
      `See what relies on it, and add the renewed one: ${origin}/`,
      `Turn these reminders off at ${origin}/emails.`,
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}

export type Remind = (baseId: string, reminder: Reminder) => Promise<void>;

export const remind =
  (db: Db, emailOf: (userId: string) => Promise<string | undefined>, mail: Mailer, origin: string): Remind =>
  async (baseId, reminder) => {
    if (reminder.lines.length === 0 && reminder.private === 0) return;
    // A company's documents remind nobody yet: its owners would have no switch for it.
    const { rows } = await db.query<{ ownerId: string }>(
      `select "ownerId" from "bases" where "id" = $1 and "deletedAt" is null
       and "ownerId" not like 'company:%'`,
      [baseId],
    );
    const email = rows[0] && (await emailOf(rows[0].ownerId));
    if (email) await mail(reminderEmail(email, reminder, origin));
  };
