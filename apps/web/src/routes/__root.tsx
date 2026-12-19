import { createRootRoute, HeadContent, Link, Outlet, Scripts } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { Pip } from "../components/Pip.tsx";
import { Shell as AppShell } from "../components/Shell.tsx";
import styles from "../styles.css?url";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      // oxlint-disable-next-line unicorn/text-encoding-identifier-case -- HTML's charset value is spelled "utf-8".
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "color-scheme", content: "light" },
      { name: "theme-color", content: "#f5f1e8" },
      { title: "Brainiac" },
    ],
    links: [{ rel: "stylesheet", href: styles }],
    // `brainiacAuth` (auth.ts), which the Worker serves: before the app, so its first request has a good session.
    scripts: [{ src: "/auth.js" }],
  }),
  shellComponent: Shell,
  component: Outlet,
  // A path that isn't a page still gets the bar and the record beside it, so there's always a way back.
  notFoundComponent: () => (
    <AppShell>
      <div className="empty">
        <Pip sticker="detective" say="No such page." />
        <Link to="/">Back to your record</Link>
      </div>
    </AppShell>
  ),
});

function Shell({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}
