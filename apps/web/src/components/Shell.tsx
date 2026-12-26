import { MagnifyingGlass, SidebarSimple, X } from "@phosphor-icons/react";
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
import { linkHere } from "../invite.ts";
import { notesOf, start, useOnline, useRecord } from "../record.ts";
import type { Status } from "../record.ts";
import { PHONE_PLACES, PLACES } from "../places.ts";
import { useGlide } from "../tabrow.ts";
import { followDevice } from "../theme.ts";
import { viewed } from "../usage.ts";
import { AddingDock, DropAnywhere } from "./AddFile.tsx";
import { AddMenu } from "./AddMenu.tsx";
import { Accounts } from "./Accounts.tsx";
import { Feedback } from "./Feedback.tsx";
import { Files } from "./Files.tsx";
import { HotkeysHelp } from "./Hotkeys.tsx";
import { Mark } from "./Mark.tsx";
import { Tour } from "./Onboarding.tsx";
import { Palette } from "./Palette.tsx";
import { Say } from "./Say.tsx";
import { IN_SETTINGS, SettingsBack } from "./Settings.tsx";
import { Tree } from "./Tree.tsx";
import { NeedsPlace, WaitsNav } from "./Waits.tsx";

/** Where Account's own bar sends Find (apps/worker/src/auth/pages.ts): that page has nothing to look through. */
const FIND = "#find";
const ADD = "#add";

/** By now the last part of a page has come in. */
const WAVE_MS = 700;

/** Where what waits is decided. Each of these pages leads to the others. */
const DECIDING = /^\/(?:today|review|values|questions|proposals|approvals)/;

/** Home is the data. Notes and what's behind them sit under it. */
const placeOf = (pathname: string) =>
  /^\/(?:$|n\/)/.test(pathname)
    ? "/"
    : pathname === "/diary"
      ? "/diary"
      : DECIDING.test(pathname)
        ? "/today"
        : pathname.startsWith("/files")
          ? "/files"
          : undefined;

function Place({
  place: { to, label, icon: Glyph },
  here,
  icon = false,
}: {
  readonly place: (typeof PLACES)[number];
  readonly here: string | undefined;
  readonly icon?: boolean;
}) {
  const lit = here === to;
  return to === "/today" ? (
    <NeedsPlace here={lit} icon={icon} />
  ) : (
    <Link
      to={to}
      aria-current={lit ? "page" : undefined}
      aria-keyshortcuts={String(PLACES.findIndex((place) => place.to === to) + 1)}
    >
      {icon && <Glyph size={23} weight={lit ? "fill" : "regular"} aria-hidden />}
      {label}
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
    // An invite's link says who it's for after its #, which sign-in wouldn't bring back.
    if (location.pathname === "/join") linkHere();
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
  const [feedback, setFeedback] = useState(false);
  /** Which of the two Adds is open: the bar's, or a phone's. Only one is ever on the screen. */
  const [adding, setAdding] = useState<"bar" | "phone" | undefined>(() =>
    location.hash !== ADD ? undefined : matchMedia(PHONE).matches ? "phone" : "bar",
  );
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
    setAdding(undefined);
  }
  useEveryPage(client !== undefined);
  // A note opened beside the list is a note seen.
  const address = useLocation({
    select: (location) => location.maskedLocation?.pathname ?? location.pathname,
  });
  const here = placeOf(pathname);
  // What is added or dropped goes in the person's own record, so never while a company's page is open.
  const ownRecord = !own.startsWith("/c/");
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
    if (location.hash === FIND || location.hash === ADD)
      history.replaceState(history.state, "", location.pathname + location.search);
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
            <Link to="/" className="home" aria-label="Home">
              <Mark />
            </Link>
          </div>
          <nav ref={bar} data-tour="nav" aria-label="Main">
            {PLACES.map((place) => (
              <Place key={place.to} place={place} here={here} />
            ))}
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
            {ownRecord && (
              <AddMenu open={adding === "bar"} onOpenChange={(open) => setAdding(open ? "bar" : undefined)} />
            )}
            <Accounts onFeedback={() => setFeedback(true)} />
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
          {IN_SETTINGS.test(own) && <SettingsBack />}
          {children}
        </main>
        <nav className="tabs" data-tour="nav" aria-label="Main, at the bottom">
          <div>
            {PHONE_PLACES.map((place) =>
              place !== "add" ? (
                <Place key={place.to} place={place} here={here} icon />
              ) : (
                ownRecord && (
                  <AddMenu
                    key="add"
                    phone
                    open={adding === "phone"}
                    onOpenChange={(open) => setAdding(open ? "phone" : undefined)}
                  />
                )
              ),
            )}
          </div>
          {/* Something to do, not a place to be, so it stands apart from them. */}
          <button type="button" data-tour="find" aria-label="Find" onClick={() => setPalette(true)}>
            <MagnifyingGlass size={25} weight="bold" aria-hidden />
          </button>
        </nav>
        {ownRecord && <DropAnywhere />}
        <AddingDock shown={!/^\/files\/?$/.test(pathname)} />
        <Palette open={palette} onOpenChange={setPalette} onKeys={() => setHelp(true)} />
        <HotkeysHelp open={help} onOpenChange={setHelp} />
        <Feedback open={feedback} onOpenChange={setFeedback} />
        <Tour phone={phone} />
        <Toasts />
      </div>
    </MotionConfig>
  );
}
