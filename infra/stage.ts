export interface Run {
  readonly stage: string;
  /** Doppler's config, `dev` or `prd`. */
  readonly doppler: string;
  /** GitHub Actions sets GITHUB_ACTIONS to "true". Only `main` can use the environment that holds prod's token. */
  readonly ci: boolean;
}

/** Why Alchemy may not run on this stage, or nothing. Prod holds real people's records, so only CI reaches it. */
export function refusal({ stage, doppler, ci }: Run): string | undefined {
  if ((stage === "prod") !== (doppler === "prd"))
    return `Stage ${stage} can't run with Doppler config ${doppler}.`;
  if (stage === "prod" && !ci)
    return "Prod runs only from CI on main. Merge the change, or re-run main's CI.";
  return undefined;
}
