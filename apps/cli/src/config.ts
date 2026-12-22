import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";

import { codeOf } from "./errors.ts";

export interface Config {
  readonly deviceId: string;
  readonly vault?: string;
  readonly server?: string;
  readonly token?: string;
  readonly keepSensitive?: boolean;
  readonly filing?: { readonly claude: string };
  readonly offlineModel?: false;
  readonly files?: false;
  /** This laptop logs its repos to the work diary. */
  readonly diary?: Diary;
}

export interface Diary {
  /** Off keeps `skip`, so a repo left out stays out when the diary comes back on. */
  readonly on: boolean;
  /** Where the person's repos are. */
  readonly folders: ReadonlyArray<string>;
  /** Repos this laptop never sends, whatever the record knows of them yet. */
  readonly skip: ReadonlyArray<string>;
  /** The whole history went once. Until the person accepts the diary on the site, nothing does. */
  readonly sent: boolean;
}

const isTexts = (value: unknown) => Array.isArray(value) && value.every((item) => typeof item === "string");
const isDiary = (value: unknown) =>
  typeof value === "object" &&
  value !== null &&
  "on" in value &&
  typeof value.on === "boolean" &&
  "folders" in value &&
  isTexts(value.folders) &&
  "skip" in value &&
  isTexts(value.skip) &&
  "sent" in value &&
  typeof value.sent === "boolean";

function isConfig(value: unknown): value is Config {
  return (
    typeof value === "object" &&
    value !== null &&
    "deviceId" in value &&
    typeof value.deviceId === "string" &&
    (!("vault" in value) || typeof value.vault === "string") &&
    (!("server" in value) || typeof value.server === "string") &&
    (!("token" in value) || typeof value.token === "string") &&
    (!("keepSensitive" in value) || typeof value.keepSensitive === "boolean") &&
    (!("offlineModel" in value) || value.offlineModel === false) &&
    (!("files" in value) || value.files === false) &&
    (!("diary" in value) || isDiary(value.diary)) &&
    (!("filing" in value) ||
      (typeof value.filing === "object" &&
        value.filing !== null &&
        "claude" in value.filing &&
        typeof value.filing.claude === "string"))
  );
}

export function configDir(env = process.env, platform = process.platform, home = homedir()): string {
  if (platform === "darwin") return posix.join(home, "Library", "Application Support", "kipi");
  if (platform === "win32")
    return win32.join(env["APPDATA"] || win32.join(home, "AppData", "Roaming"), "kipi");
  return posix.join(env["XDG_CONFIG_HOME"] || posix.join(home, ".config"), "kipi");
}

export function readConfig(dir: string): Config | undefined {
  try {
    const config: unknown = JSON.parse(readFileSync(join(dir, "config.json"), "utf8"));
    if (!isConfig(config)) throw new Error("Invalid Kipi config.json.");
    return config;
  } catch (error) {
    if (codeOf(error) !== "ENOENT") throw error;
    return undefined;
  }
}

/** Makes the config, with a new device id, when there is none. */
export function loadConfig(dir: string): Config {
  const found = readConfig(dir);
  if (found) return found;
  const config = { deviceId: randomUUID() };
  saveConfig(dir, config);
  return config;
}

export function saveConfig(dir: string, config: Config): void {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "config.json");
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}
