/** How the Worker sends mail (reminders, the weekly questions). Cloudflare Email Service backs it; tests capture it. */
export type Mailer = (message: { to: string; subject: string; text: string }) => Promise<void>;
