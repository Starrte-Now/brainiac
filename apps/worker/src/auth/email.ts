export type Mailer = (message: { to: string; subject: string; text: string }) => Promise<void>;

/**
 * Someone else's words in a mail Kipi sends: one line, and no link but Kipi's own. Mail apps make a link of a bare
 * name.tld too, so the dot in one gets a space after it.
 */
export const plainLine = (text: string): string =>
  text
    .replaceAll(/\p{C}/gu, " ")
    .replaceAll(/\b(?:[a-z][a-z0-9+.-]*:\/\/|mailto:|tel:|www\.)\S*/gi, "")
    .replaceAll(/(?<=[\p{L}\p{M}\p{N}-])[.\u3002\uFF0E\uFF61](?=\p{L})/gu, ". ")
    .replaceAll(/\s+/g, " ")
    .trim();

/** Someone else's name in one, which is short too. */
export const nameInMail = (name: string): string => plainLine(name).slice(0, 80);
