import type { Digest } from "@kipi/base";

import type { Mailer } from "./auth/email.ts";
import type { Db } from "./registry.ts";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function digestEmail(to: string, digest: Digest, origin: string) {
  const asked = digest.lines.length + digest.private + digest.filer;
  const url = `${origin}/questions`;
  return {
    to,
    subject:
      asked > 0
        ? `${plural(asked, "question", "questions")} about your Kipi record`
        : "Your Kipi record could use a tidy",
    text: [
      asked > 0 ? "Kipi found gaps in your record before an application does. Answer them on the site:" : "",
      digest.lines.map((line) => `- ${line}`).join("\n"),
      digest.private > 0
        ? `${plural(digest.private, "private question", "private questions")}, shown only when you sign in.`
        : "",
      digest.filer > 0
        ? `${plural(digest.filer, "question", "questions")} from background filing, shown only when you sign in.`
        : "",
      digest.more > 0 ? `${digest.more} more wait until these are answered.` : "",
      asked > 0 ? url : "",
      digest.untidy > 0
        ? `${plural(digest.untidy, "note looks", "notes look")} misfiled or saved twice, so a list can miss them. Ask your Claude to "Tidy my record". It shows you one plan, and nothing changes until you approve it.`
        : "",
      `You get this once a week while something here is waiting. Turn it off at ${origin}/emails.`,
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}

type Records = (baseId: string) => { questionDigest(): Promise<Digest | undefined> | Digest | undefined };

export async function sendDigests(
  db: Db,
  emailsOf: (userIds: ReadonlyArray<string>) => Promise<Map<string, string>>,
  records: Records,
  mail: Mailer,
  origin: string,
) {
  const { rows } = await db.query<{ id: string; ownerId: string }>(
    // A company's questions are on its page. The weekly email is about a person's own record.
    `select "id", "ownerId" from "bases" where "deletedAt" is null and "ownerId" not like 'company:%'`,
    [],
  );
  const emails = await emailsOf(rows.map((row) => row.ownerId));
  let sent = 0;
  let failed = 0;
  for (const { id, ownerId } of rows) {
    const email = emails.get(ownerId);
    if (!email) continue;
    try {
      const digest = await records(id).questionDigest();
      if (!digest) continue;
      await mail(digestEmail(email, digest, origin));
      sent++;
    } catch (error) {
      failed++;
      console.error("weekly questions email failed", { base: id, error: String(error) });
    }
  }
  return { sent, failed };
}
