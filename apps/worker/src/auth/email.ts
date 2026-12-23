export type Mailer = (message: { to: string; subject: string; text: string }) => Promise<void>;

/** Someone else's words in a mail Kipi sends: one line, and no link but Kipi's own. */
export const plainLine = (text: string): string =>
  text
    .replaceAll(/\p{C}/gu, " ")
    .replaceAll(/\b(?:https?:|www\.)\S*/gi, "")
    .replaceAll(/\s+/g, " ")
    .trim();

/** Someone else's name in one, which is short too. */
export const nameInMail = (name: string): string => plainLine(name).slice(0, 80);
