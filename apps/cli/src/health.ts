import type { Daemon } from "./daemon.ts";
import { mustBeEncrypted } from "./link.ts";

/**
 * How sync is going on this laptop, for "Help improve Kipi": counts, and why each thing that isn't synced isn't, by
 * the labels below. A reason in words can name a file or quote a note, so its words never leave.
 */
export interface Health {
  readonly platform: string;
  readonly keepsSensitive: boolean;
  readonly filesOn: boolean;
  readonly paused: "no" | "notes" | "files";
  readonly notes: number;
  readonly copies: number;
  readonly pending: number;
  /** Saves the system never reported, found by looking the folder over. */
  readonly late: number;
  readonly held: Readonly<Record<string, number>>;
}

/** The reasons the daemon and its file sync give (daemon.ts, file-sync.ts, guards.ts), as labels. */
const LABELS: ReadonlyArray<readonly [said: RegExp, label: string]> = [
  [/symlink/i, "symlink"],
  [/has this file here|has this name/i, "name-taken"],
  [/can't add an id/, "no-atomic-swap"],
  [/^An empty save/, "empty-save"],
  [/^Not put back/, "edit-refused"],
  [/larger than/, "too-large"],
  [/^it's empty/, "empty-file"],
  [/couldn't be uploaded/, "upload-failed"],
  [/couldn't be downloaded/, "download-failed"],
  [/couldn't be moved/, "move-failed"],
  [/couldn't be removed/, "remove-failed"],
  [/couldn't be read/, "unreadable"],
  [/`kipi resume` tries it again/, "upload-refused"],
  [/reached the \d+ MB/, "copy-full"],
  [/^its (name|path)|^Windows can't|^a markdown file/, "unplaceable"],
  [
    /line \d+|must be a|can't be (stored|a field)|finite number|contains itself|too long for a number/i,
    "broken-yaml",
  ],
];

export const labelOf = (why: string) => LABELS.find(([said]) => said.test(why))?.[1] ?? "other";

export function healthOf(daemon: Daemon, settings: Pick<Health, "keepsSensitive" | "filesOn">): Health {
  const files = settings.filesOn ? daemon.files : undefined;
  const held: Record<string, number> = {};
  for (const why of [...daemon.held.values(), ...(files?.store.issues() ?? []).map((issue) => issue.why)]) {
    const label = labelOf(why);
    held[label] = (held[label] ?? 0) + 1;
  }
  return {
    platform: process.platform,
    ...settings,
    paused: daemon.state.pause() ? "notes" : files?.paused() === undefined ? "no" : "files",
    notes: daemon.client.state.remote.size,
    copies: files?.store.held().filter((file) => !file.gone).length ?? 0,
    pending: daemon.client.state.pending.length,
    late: daemon.late,
    held,
  };
}

const CHECK_MS = 60_000;
const CHANGED_MS = 15 * 60_000;
const SAME_MS = 24 * 60 * 60_000;

export interface Sent {
  readonly at: number;
  readonly trouble: string;
}

const troubleIn = ({ paused, held }: Health) =>
  JSON.stringify([paused, Object.entries(held).toSorted(([a], [b]) => a.localeCompare(b))]);

/** A day apart while nothing changes, sooner when what is wrong does, so a busy day of edits says nothing new. */
export function isDue(last: Sent | undefined, health: Health, now: number): boolean {
  if (!last) return true;
  return now - last.at >= (last.trouble === troubleIn(health) ? SAME_MS : CHANGED_MS);
}

/** Reports now and then while the daemon runs. The record drops a report when its person doesn't share usage. */
export function reportHealth(server: string, token: string, read: () => Health): () => void {
  const url = new URL("/cli/health", server);
  let last: Sent | undefined;
  const timer = setInterval(() => {
    try {
      const health = read();
      const now = Date.now();
      if (!isDue(last, health, now)) return;
      mustBeEncrypted(url);
      last = { at: now, trouble: troubleIn(health) };
      void fetch(url, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(health),
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      }).catch(() => {}); // The next one says the same: a report is never worth a line in the person's log.
    } catch {
      // A daemon being restarted has no state to read.
    }
  }, CHECK_MS);
  return () => clearInterval(timer);
}
