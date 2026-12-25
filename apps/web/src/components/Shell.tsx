import { Archive, MagnifyingGlass, PlugsConnected, Trash, UserCircle } from "@phosphor-icons/react";
import { Link, useLocation } from "@tanstack/react-router";
import { Toaster } from "@yusufceng1z/ding-react";
import { MotionConfig } from "motion/react";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Drawer } from "vaul";

import { forgetSentBack, sentBack } from "../auth.ts";
import { useMedia } from "../media.ts";
import { BASE, PHONE } from "../motion.ts";
import { useNeeds } from "../needs.ts";
import { tourOpen } from "../onboarding.ts";
import { notesOf, start, useRecord } from "../record.ts";
import { followDevice, useTheme } from "../theme.ts";
import { viewed } from "../usage.ts";
import { AddingDock, DropAnywhere } from "./AddFile.tsx";
import { CompanyPlaces, CompanySide } from "./CompanySide.tsx";
import { Background } from "./Background.tsx";
import { Feedback } from "./Feedback.tsx";
import { Files } from "./Files.tsx";
import { Mark } from "./Mark.tsx";
import { ChecklistChip, Tour } from "./Onboarding.tsx";
import { Palette } from "./Palette.tsx";
import { Say } from "./Say.tsx";
import { Tree } from "./Tree.tsx";

const PLACES = [
  { to: "/", label: "Files" },
  { to: "/record", label: "Data" },
  { to: "/diary", label: "Diary" },
] as const;

/** Files come in and are asked about at home. Notes and what's behind them sit under Data. */
const placeOf = (pathname: string) =>
  /^\/(?:record|n\/|deleted|backup)/.test(pathname)
    ? "/record"
    : pathname === "/diary"
      ? "/diary"
      : /^\/(?:$|files|today|review|questions|proposals|approvals)/.test(pathname)
        ? "/"
        : undefined;

function Places({ here }: { readonly here: string | undefined }) {
  return PLACES.map(({ to, label }) => (
    <Link key={to} to={to} aria-current={here === to ? "page" : undefined}>
      {label}
    </Link>
  ));
}

/** Its own component, so working out what waits never redraws the page under the header. */
function Home({ asking }: { readonly asking: boolean }) {
  const { proposals, questions, unsorted, review } = useNeeds();
  const needed = proposals.length + questions.length + unsorted.length + review.length > 0;
  return (
    <Link to="/" className="home" aria-label={needed ? "Your files: something needs you" : "Your files"}>
      {/* Where something is asked, the dot is on the thing itself. */}
      <Mark needed={needed && !asking} />
    </Link>
  );
}

/**
 * Straight to sign-in, unless that can't help: offline, or sign-in found a live session and sent the person back here
 * (a deleted record), which would go round forever.
 */
function SignedOut() {
  const [stay] = useState(() => !navigator.onLine || sentBack());
  const signIn = `/sign-in?next=${encodeURIComponent(location.pathname + location.search)}`;
  useEffect(() => {
    if (stay) forgetSentBack();
    else location.replace(signIn);
  }, [stay, signIn]);
  return (
    <div className="clear">
      <Mark />
      {stay && (
        <>
          <Say>Sign in to see your record.</Say>
          <a className="button" href={signIn}>
            Sign in
          </a>
        </>
      )}
    </div>
  );
}

export function Shell({
  noteId,
  fileId,
  companyId,
  children,
}: {
  readonly noteId?: string;
  readonly fileId?: string;
  readonly companyId?: string;
  readonly children: ReactNode;
}) {
  const { status, client, files } = useRecord();
  const [drawer, setDrawer] = useState(false);
  const [palette, setPalette] = useState(false);
  const phone = useMedia(PHONE);
  const pathname = useLocation({ select: (location) => location.pathname });
  const theme = useTheme();
  const here = placeOf(pathname);
  useEffect(() => void start(), []);
  useEffect(followDevice, []);
  useEffect(() => {
    // A field saves when it's left, and closing the page is leaving it.
    const leave = () => document.activeElement instanceof HTMLElement && document.activeElement.blur();
    addEventListener("pagehide", leave);
    return () => removeEventListener("pagehide", leave);
  }, []);
  // After start, whose session lets usage events begin; each page mounts its own Shell, so repeats are dropped there.
  useEffect(() => {
    if (status === "loading" || status === "signed-out") return;
    forgetSentBack();
    viewed(pathname);
  }, [pathname, status]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "k" || !(event.metaKey || event.ctrlKey) || tourOpen()) return;
      event.preventDefault();
      setPalette((open) => !open);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
  if (status === "signed-out") return <SignedOut />;
  const side = (
    <>
      <Tree notes={notesOf(client)} files={files} selected={noteId} onOpen={() => setDrawer(false)} />
      <Files files={files} selected={fileId} onOpen={() => setDrawer(false)} />
      <CompanySide onOpen={() => setDrawer(false)} />
      <div className="side-links">
        <Link className="deleted-link" to="/deleted" onClick={() => setDrawer(false)}>
          <Trash size={15} aria-hidden />
          Recently deleted
        </Link>
        <Link className="deleted-link" to="/backup" onClick={() => setDrawer(false)}>
          <Archive size={15} aria-hidden />
          Backup
        </Link>
        <a className="deleted-link" href="/account#connect-agent">
          <PlugsConnected size={15} aria-hidden />
          Connect an agent
        </a>
      </div>
      <Background />
      <ChecklistChip onOpen={() => setDrawer(false)} />
    </>
  );
  return (
    <MotionConfig reducedMotion="user" transition={BASE}>
      <div className="app">
        <header className="bar">
          <Home asking={pathname === "/" || pathname === "/today"} />
          <nav data-tour="nav" aria-label="Main">
            <Places here={here} />
            <CompanyPlaces />
            <button type="button" aria-expanded={drawer} onClick={() => setDrawer(true)}>
              Folders
            </button>
          </nav>
          <button
            type="button"
            className="find"
            data-tour="find"
            aria-label="Find anything"
            onClick={() => setPalette(true)}
          >
            <MagnifyingGlass size={17} />
            <span className="find-label">Find anything</span>
            <kbd>⌘K</kbd>
          </button>
          {status !== "live" && status !== "loading" && (
            <span className="status" role="status">
              {status === "offline" ? "Offline: this device's copy" : "Connecting…"}
            </span>
          )}
          <Feedback />
          <a href="/account" className="account" aria-label="Account">
            <UserCircle size={24} />
          </a>
        </header>
        {/* handleOnly: dragging from anywhere captures the pointer, and then a click never reaches the tree's own rows. */}
        <Drawer.Root open={drawer} onOpenChange={setDrawer} direction="left" handleOnly>
          <Drawer.Portal>
            <Drawer.Overlay className="drawer-overlay" />
            <Drawer.Content className="drawer" aria-describedby={undefined}>
              <Drawer.Title className="sr-only">Your notes</Drawer.Title>
              {side}
            </Drawer.Content>
          </Drawer.Portal>
        </Drawer.Root>
        <main className="main">{children}</main>
        <nav className="tabs" aria-label="Main, at the bottom">
          <Places here={here} />
          <button type="button" onClick={() => setPalette(true)}>
            Find
          </button>
          <button type="button" onClick={() => setDrawer(true)}>
            Folders
          </button>
        </nav>
        {/* A file dropped goes in the person's own record, so never while a company's page is open. */}
        {companyId === undefined && <DropAnywhere />}
        <AddingDock shown={pathname !== "/"} />
        <Palette open={palette} onOpenChange={setPalette} />
        <Tour phone={phone} />
        <Toaster position="top-center" theme={theme === "white" ? "light" : "dark"} />
      </div>
    </MotionConfig>
  );
}
