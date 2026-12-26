import {
  createRootRoute,
  HeadContent,
  Outlet,
  Scripts,
  useHydrated,
  useMatches,
} from "@tanstack/react-router";
import type { ReactNode } from "react";

import { Frame } from "../components/Frame.tsx";
import { Shell } from "../components/Shell.tsx";

import look from "../look.css?url";
import motion from "../motion.css?url";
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
      // Found only in the stylesheet, they came after the first words, which then moved.
      ...["sans", "display"].map((face) => ({
        rel: "preload",
        as: "font",
        type: "font/woff2",
        href: `/fonts/funnel-${face}-latin.woff2`,
        crossOrigin: "anonymous" as const,
      })),
      { rel: "stylesheet", href: styles },
      { rel: "stylesheet", href: look },
      { rel: "stylesheet", href: motion },
    ],
    scripts: [{ src: "/theme.js" }, { src: "/auth.js" }],
  }),
  shellComponent: Document,
  component: App,
});

/** One shell for every page, so the bar someone pressed is still there, and still theirs to press, when the page comes. */
function App() {
  const hydrated = useHydrated();
  // Its own window, which the extension opens over a form.
  const bare = useMatches({ select: (matches) => matches.at(-1)?.routeId === "/fill" });
  if (!hydrated) return <Frame />;
  return bare ? (
    <Outlet />
  ) : (
    <Shell>
      <Outlet />
    </Shell>
  );
}

function Document({ children }: { children: ReactNode }) {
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
