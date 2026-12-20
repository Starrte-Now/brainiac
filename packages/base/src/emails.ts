import type { Sql } from "./sql.ts";

const OFF = { questions: "questionEmails", reminders: "reminderEmails" } as const;

export type Email = keyof typeof OFF;

export const isEmail = (value: unknown): value is Email =>
  typeof value === "string" && Object.hasOwn(OFF, value);

export const emailOn = (sql: Sql, email: Email): boolean =>
  sql.all("SELECT 1 FROM meta WHERE key = ? AND value = 'off'", OFF[email]).length === 0;

export const emails = (sql: Sql): Record<Email, boolean> => ({
  questions: emailOn(sql, "questions"),
  reminders: emailOn(sql, "reminders"),
});

export function setEmail(sql: Sql, email: Email, on: boolean): void {
  if (on) sql.all("DELETE FROM meta WHERE key = ?", OFF[email]);
  else
    sql.all(
      "INSERT INTO meta (key, value) VALUES (?, 'off') ON CONFLICT (key) DO UPDATE SET value = 'off'",
      OFF[email],
    );
}
