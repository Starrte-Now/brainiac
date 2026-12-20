export type Mailer = (message: { to: string; subject: string; text: string }) => Promise<void>;
