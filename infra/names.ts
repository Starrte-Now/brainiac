// The names Alchemy 0.94 gave (`kipi-<id>-<stage>`), so 2.0 adopted prod in place and every stage
// keeps a readable workers.dev URL. R2 names allow no underscores, and 2.0 stages have them (`dev_sam`).
export const name = (stage: string, id: string) => `kipi-${id}-${stage.replaceAll("_", "-")}`;
