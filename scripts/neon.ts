// A stage's shared database for scripts that read it (search-samples.ts, struggles.ts): the stage's Neon branch,
// found through Neon's API with the key in the stage's Doppler config, and queried over HTTP.
import { dopplerConfig, secret } from "./logs.ts";

/** The string fields `keys` of each object in `value`, an array from Neon's API, dropping any that lacks one. */
function records(value: unknown, ...keys: Array<string>): Array<Record<string, string>> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    if (typeof item !== "object" || item === null) return [];
    const got = Object.fromEntries(
      Object.entries(item).filter(
        (entry): entry is [string, string] => keys.includes(entry[0]) && typeof entry[1] === "string",
      ),
    );
    return keys.every((key) => key in got) ? [got] : [];
  });
}

/** A stage's Neon branch, as alchemy.run.ts names it (the stage), through Neon's API: its connection string. */
async function branchUri(apiKey: string, projectId: string, stage: string): Promise<string> {
  /** One field of an answer from Neon's API, checked to be there. */
  const api = async (path: string, field: string): Promise<unknown> => {
    const res = await fetch(`https://console.neon.tech/api/v2/projects/${projectId}${path}`, {
      headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" },
    });
    if (!res.ok) throw new Error(`Neon API ${path}: ${res.status} ${(await res.text()).slice(0, 200)}`);
    const body: unknown = await res.json();
    const value =
      typeof body === "object" && body !== null
        ? Object.entries(body).find(([key]) => key === field)?.[1]
        : undefined;
    if (value === undefined) throw new Error(`Neon API ${path} answered without ${field}.`);
    return value;
  };
  const branches = records(
    await api(`/branches?search=${encodeURIComponent(stage)}`, "branches"),
    "id",
    "name",
  );
  const branch = branches.find((b) => b["name"] === stage);
  if (!branch)
    throw new Error(
      `No Neon branch named ${stage}. Deploy the stage, or run \`vp run dev\` (stage dev_$USER) and search through it.`,
    );
  const [db] = records(await api(`/branches/${branch["id"]}/databases`, "databases"), "name", "owner_name");
  if (!db) throw new Error(`Neon branch ${stage} has no database.`);
  const uri = await api(
    `/connection_uri?branch_id=${branch["id"]}&database_name=${encodeURIComponent(db["name"] ?? "")}&role_name=${encodeURIComponent(db["owner_name"] ?? "")}`,
    "uri",
  );
  if (typeof uri !== "string") throw new Error("Neon API gave no connection string.");
  return uri;
}

/** One query through Neon's SQL-over-HTTP endpoint, which needs no driver: the branch's own host, `/sql`. */
async function sqlOverHttp(
  uri: string,
  query: string,
  params: ReadonlyArray<unknown>,
): Promise<Array<unknown>> {
  const res = await fetch(`https://${new URL(uri).hostname}/sql`, {
    method: "POST",
    headers: { "neon-connection-string": uri, "content-type": "application/json" },
    body: JSON.stringify({ query, params }),
  });
  if (!res.ok) {
    const text = await res.text();
    // 42P01 and 42703: no such table or column, on a branch that hasn't had the newest infra/migrations yet.
    if (/"42P01"|"42703"/.test(text))
      throw new Error(
        "This stage's Neon branch is behind infra/migrations: `vp run dev` or a deploy from this checkout applies them.",
      );
    throw new Error(`Neon SQL: ${res.status} ${text.slice(0, 300)}`);
  }
  const body: unknown = await res.json();
  if (typeof body !== "object" || body === null || !("rows" in body) || !Array.isArray(body.rows))
    throw new Error("Neon SQL answered without rows.");
  return body.rows;
}

/** The rows one query gives on `stage`'s database. */
export async function queryStage(
  stage: string,
  query: string,
  params: ReadonlyArray<unknown>,
): Promise<Array<unknown>> {
  const config = dopplerConfig(stage);
  const apiKey = secret("NEON_API_KEY", config);
  const projectId = secret("NEON_PROJECT_ID", config);
  if (!apiKey || !projectId)
    throw new Error(`Couldn't read NEON_API_KEY and NEON_PROJECT_ID from Doppler ${config}.`);
  return sqlOverHttp(await branchUri(apiKey, projectId, stage), query, params);
}
