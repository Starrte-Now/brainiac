import { createRootRoute, HeadContent, Link, Outlet, Scripts } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { Say } from "../components/Say.tsx";
import { Shell as AppShell } from "../components/Shell.tsx";
import look from "../look.css?url";
import styles from "../styles.css?url";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      // oxlint-disable-next-line unicorn/text-encoding-identifier-case -- HTML's charset value is spelled "utf-8".
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "color-scheme", content: "dark light" },
      { name: "theme-color", content: "#000000" },
      { title: "Kipi" },
    ],
    links: [
      { rel: "stylesheet", href: "/fonts.css" },
      { rel: "stylesheet", href: styles },
      { rel: "stylesheet", href: look },
    ],
    scripts: [{ src: "/theme.js" }, { src: "/auth.js" }],
  }),
  shellComponent: Shell,
  component: Outlet,
  notFoundComponent: () => (
    <AppShell>
      <div className="clear">
        <Say>No such page.</Say>
        <Link to="/record">Back to your record</Link>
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
