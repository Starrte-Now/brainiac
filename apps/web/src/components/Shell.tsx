import {
  Archive,
  CalendarBlank,
  Files as FilesIcon,
  Keyboard,
  EnvelopeSimple,
  Key,
  MagnifyingGlass,
  PlugsConnected,
  SidebarSimple,
  Stack,
  Trash,
  X,
} from "@phosphor-icons/react";
import { Link, useLocation, useMatch, useMatches, useRouter } from "@tanstack/react-router";
import type { AnyRoute } from "@tanstack/react-router";
import { Toasts } from "../toast.tsx";
import { MotionConfig } from "motion/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerTitle } from "@ui-sdk/react/drawer";

import { forgetSentBack, sentBack } from "../auth.ts";
import { useMedia } from "../media.ts";
import { BASE, PHONE, still } from "../motion.ts";
import { tourOpen } from "../onboarding.ts";
import { useHotkeys } from "../hotkeys.ts";
import { notesOf, start, useOnline, useRecord } from "../record.ts";
import type { Status } from "../record.ts";
import { useGlide } from "../tabrow.ts";
import { followDevice } from "../theme.ts";
import { viewed } from "../usage.ts";
import { AddingDock, DropAnywhere } from "./AddFile.tsx";
import { CompanyPlaces, CompanySide } from "./CompanySide.tsx";
import { Accounts } from "./Accounts.tsx";
import { Background } from "./Background.tsx";
import { Feedback } from "./Feedback.tsx";
import { Files } from "./Files.tsx";
import { HotkeysHelp } from "./Hotkeys.tsx";
import { Mark } from "./Mark.tsx";
import { ChecklistChip, Tour } from "./Onboarding.tsx";
import { Palette } from "./Palette.tsx";
import { Say } from "./Say.tsx";
import { Tree } from "./Tree.tsx";
import { NeedsPlace, WaitsNav } from "./Waits.tsx";

const PLACES = [
  { to: "/", label: "Data", icon: Stack },
  { to: "/files", label: "Files", icon: FilesIcon },
  { to: "/diary", label: "Diary", icon: CalendarBlank },
] as const;

/** Where Account's own bar sends Find (apps/worker/src/auth/pages.ts): that page has nothing to look through. */
const FIND = "#find";

/** By now the last part of a page has come in. */
const WAVE_MS = 700;

/** Where what waits is decided. Each of these pages leads to the others. */
const DECIDING = /^\/(?:today|review|values|questions|proposals|approvals)/;

/** Home is the data. Notes and what's behind them sit under it. */
const placeOf = (pathname: string) =>
  /^\/(?:$|n\/|deleted|backup)/.test(pathname)
    ? "/"
    : pathname === "/diary"
      ? "/diary"
      : DECIDING.test(pathname)
        ? "/today"
        : pathname.startsWith("/files")
          ? "/files"
          : undefined;

function Places({ here, icons = false }: { readonly here: string | undefined; readonly icons?: boolean }) {
  return (
    <>
      <NeedsPlace here={here === "/today"} icon={icons} />
      {PLACES.map(({ to, label, icon: Glyph }, index) => (
        <Link
          key={to}
          to={to}
          aria-current={here === to ? "page" : undefined}
          aria-keyshortcuts={String(index + 2)}
        >
          {icons && <Glyph size={23} weight={here === to ? "fill" : "regular"} aria-hidden />}
          {label}
        </Link>
      ))}
    </>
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

/** Long enough that a page opening, or a line that drops and comes straight back, says nothing. */
const LOST_MS = 2500;

/** Said once the record is out of reach for good, and not each time the tab tries again. */
function Reach({ status }: { readonly status: Status }) {
  const online = useOnline();
  const [said, setSaid] = useState(false);
  const lost = status === "offline" || status === "connecting";
  useEffect(() => {
    if (!lost) return;
    const timer = setTimeout(() => setSaid(true), online ? LOST_MS : 0);
    return () => {
      clearTimeout(timer);
      setSaid(false);
    };
  }, [lost, online]);
  if (!lost || !said) return null;
  return (
    <span
      className="status"
      role="status"
      title={status === "offline" ? "Your sensitive notes come in when you're online." : undefined}
    >
      {status === "offline" ? "Offline: this device's copy" : "Connecting…"}
    </span>
  );
}

/** The code of every page, asked for once the first one is up, so a press only ever has to draw. */
function useEveryPage(up: boolean) {
  const router = useRouter();
  useEffect(() => {
    if (!up) return;
    const routes: ReadonlyArray<AnyRoute> = Object.values({ ...router.routesById });
    const timer = setTimeout(() => {
      // One that doesn't load now is asked for again by the press that needs it.
      for (const route of routes) void Promise.resolve(router.loadRouteChunk(route)).catch(() => undefined);
    }, 200);
    return () => clearTimeout(timer);
  }, [router, up]);
}

export function Shell({ children }: { readonly children: ReactNode }) {
  const { status, client, files } = useRecord();
  // The page on the screen. The one being gone to is known before that (`pathname`), and must not move this one.
  const own = useMatches({ select: (matches) => matches.at(-1)?.pathname ?? "/" });
  const note = useMatch({ from: "/n/$noteId", shouldThrow: false, select: ({ params }) => params.noteId });
  const beside = useMatch({ from: "/", shouldThrow: false, select: ({ search }) => search.note });
  const fileId = useMatch({
    from: "/files/$fileId",
    shouldThrow: false,
    select: ({ params }) => params.fileId,
  });
  const [drawer, setDrawer] = useState(false);
  const [palette, setPalette] = useState(() => location.hash === FIND);
  const [help, setHelp] = useState(false);
  useHotkeys({
    find: () => setPalette(true),
    folders: () => setDrawer(true),
    help: () => setHelp(true),
  });
  const phone = useMedia(PHONE);
  const pathname = useLocation({ select: (location) => location.pathname });
  const [over, setOver] = useState(pathname);
  if (over !== pathname) {
    // Whatever stood open over the last page, Back included.
    setOver(pathname);
    setDrawer(false);
    setPalette(false);
    setHelp(false);
  }
  useEveryPage(client !== undefined);
  // A note opened beside the list is a note seen.
  const address = useLocation({
    select: (location) => location.maskedLocation?.pathname ?? location.pathname,
  });
  const here = placeOf(pathname);
  const bar = useRef<HTMLElement>(null);
  useGlide(bar, "bar", pathname);
  const main = useRef<HTMLElement>(null);
  const shown = useRef<string>(undefined);
  useLayoutEffect(() => {
    const element = main.current;
    if (!element) return;
    // The first page takes over from the frame it was painted in. Each one gone to comes in as a wave (motion.css).
    if (shown.current === undefined) still(element);
    else if (shown.current !== own) delete element.dataset["still"];
    shown.current = own;
    // The page's first wave has steps. What comes later comes when it's asked for.
    delete element.dataset["settled"];
    const timer = setTimeout(() => {
      element.dataset["settled"] = "";
    }, WAVE_MS);
    return () => clearTimeout(timer);
  }, [own]);
  useEffect(() => void start(), []);
  useEffect(followDevice, []);
  // Found once: coming back to this page later isn't asking again.
  useEffect(() => {
    if (location.hash === FIND) history.replaceState(history.state, "", location.pathname + location.search);
  }, []);
  useEffect(() => {
    // A field saves when it's left, and closing the page is leaving it.
    const leave = () => document.activeElement instanceof HTMLElement && document.activeElement.blur();
    addEventListener("pagehide", leave);
    return () => removeEventListener("pagehide", leave);
  }, []);
  // After start, whose session lets usage events begin.
  useEffect(() => {
    if (status === "loading" || status === "signed-out") return;
    forgetSentBack();
    viewed(address);
  }, [address, status]);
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
      <Tree notes={notesOf(client)} files={files} selected={note ?? beside} onOpen={() => setDrawer(false)} />
      <Files files={files} selected={fileId} onOpen={() => setDrawer(false)} />
      <CompanySide onOpen={() => setDrawer(false)} />
      <div className="side-links">
        <Link className="deleted-link" to="/deleted" onClick={() => setDrawer(false)}>
          <Trash size={15} aria-hidden />
          Recently deleted
        </Link>
        <Link className="deleted-link" to="/secrets" onClick={() => setDrawer(false)}>
          <Key size={15} aria-hidden />
          Secrets
        </Link>
        <Link className="deleted-link" to="/emails" onClick={() => setDrawer(false)}>
          <EnvelopeSimple size={15} aria-hidden />
          Emails
        </Link>
        <Link className="deleted-link" to="/backup" onClick={() => setDrawer(false)}>
          <Archive size={15} aria-hidden />
          Backup
        </Link>
        <a className="deleted-link" href="/account#connect-agent">
          <PlugsConnected size={15} aria-hidden />
          Connect an agent
        </a>
        <button
          type="button"
          className="deleted-link keys-link"
          onClick={() => {
            setDrawer(false);
            setHelp(true);
          }}
        >
          <Keyboard size={15} aria-hidden />
          Keyboard shortcuts
        </button>
      </div>
      <Background />
      <ChecklistChip onOpen={() => setDrawer(false)} />
    </>
  );
  return (
    <MotionConfig reducedMotion="user" transition={BASE}>
      <div className="app">
        <header className="bar">
          {/* Opens what is beside the page, so it sits at that edge and not among the places to go. */}
          <div className="bar-start">
            <button
              type="button"
              className="side-toggle"
              aria-label="Folders"
              title="Folders"
              aria-expanded={drawer}
              onClick={() => setDrawer(true)}
            >
              <SidebarSimple size={23} />
            </button>
            <Link to="/" className="home" aria-label="Your data">
              <Mark />
            </Link>
          </div>
          <nav ref={bar} data-tour="nav" aria-label="Main">
            <Places here={here} />
            <CompanyPlaces />
          </nav>
          <div className="bar-end">
            <Reach status={status} />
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
            <Feedback />
            <Accounts />
          </div>
        </header>
        <Drawer open={drawer} onOpenChange={setDrawer} side="left">
          <DrawerBackdrop className="drawer-overlay" />
          <DrawerContent className="drawer" initialFocus="content">
            <header className="drawer-head">
              <DrawerTitle>Folders</DrawerTitle>
              <DrawerClose className="ghost" aria-label="Close folders">
                <X size={20} />
              </DrawerClose>
            </header>
            {side}
          </DrawerContent>
        </Drawer>
        <main ref={main} className="main">
          {DECIDING.test(own) && <WaitsNav />}
          {children}
        </main>
        <nav className="tabs" data-tour="nav" aria-label="Main, at the bottom">
          <div>
            <Places here={here} icons />
          </div>
          {/* Something to do, not a place to be, so it stands apart from them. */}
          <button type="button" data-tour="find" aria-label="Find" onClick={() => setPalette(true)}>
            <MagnifyingGlass size={25} weight="bold" aria-hidden />
          </button>
        </nav>
        {/* A file dropped goes in the person's own record, so never while a company's page is open. */}
        {!own.startsWith("/c/") && <DropAnywhere />}
        <AddingDock shown={!/^\/files\/?$/.test(pathname)} />
        <Palette open={palette} onOpenChange={setPalette} onKeys={() => setHelp(true)} />
        <HotkeysHelp open={help} onOpenChange={setHelp} />
        <Tour phone={phone} />
        <Toasts />
      </div>
    </MotionConfig>
  );
}
