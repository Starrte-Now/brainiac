import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";

export interface Config {
  readonly deviceId: string;
  readonly vault?: string;
  readonly server?: string;
  readonly token?: string;
  readonly keepSensitive?: boolean;
  readonly filing?: { readonly claude: string };
  readonly offlineModel?: false;
}

export function configDir(env = process.env, platform = process.platform, home = homedir()): string {
  if (platform === "darwin") return posix.join(home, "Library", "Application Support", "kipi");
  if (platform === "win32")
    return win32.join(env["APPDATA"] || win32.join(home, "AppData", "Roaming"), "kipi");
  return posix.join(env["XDG_CONFIG_HOME"] || posix.join(home, ".config"), "kipi");
}

export function loadConfig(dir: string): Config {
  try {
    return JSON.parse(readFileSync(join(dir, "config.json"), "utf8")) as Config;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const config = { deviceId: randomUUID() };
    saveConfig(dir, config);
    return config;
  }
}

export function saveConfig(dir: string, config: Config): void {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "config.json");
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}
