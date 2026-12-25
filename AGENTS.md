# Kipi

Kipi keeps a person's record (achievements, grades, test scores, documents) as typed markdown notes, synced
between a site, laptops and agents over MCP. A pnpm monorepo, run with `vp` (Vite+).

Check your work with `vp check`, `vp run typecheck` and `vp test run <files>`.

After changing the shell, routing, loading states or motion in `apps/web`, also run `vp run test:tear` (presses in the
bar while pages load in any order) and `vp run test:bombadil` (a visitor who presses anything for 45 seconds, on an app
it starts itself). Both print how to replay a failure. Their rules are in `apps/web/test`: add one when a bug gets past.
