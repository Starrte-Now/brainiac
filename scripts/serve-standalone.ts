import { spawn } from "node:child_process";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");

/** Starts the standalone app and waits until it answers. What comes back stops it. */
export async function serve(): Promise<() => Promise<void>> {
  const server = spawn(process.execPath, [join(ROOT, "apps/worker/standalone/standalone.ts")], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout.on("data", (data) => {
      if (String(data).includes("Kipi (standalone) on")) resolve();
    });
    server.on("close", (code) => reject(new Error(`the standalone server stopped (${code})`)));
  });
  return async () => {
    const closed = new Promise((resolve) => void server.on("close", resolve));
    server.kill("SIGTERM");
    await closed;
  };
}
