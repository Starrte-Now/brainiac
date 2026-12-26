import { MagnifyingGlass, SidebarSimple, Tray } from "@phosphor-icons/react";

import { PLACES } from "../places.ts";
import { PageLoading } from "./Loading.tsx";
import { Mark } from "./Mark.tsx";

const Places = ({ icons = false }: { readonly icons?: boolean }) => (
  <>
    <a href="/today" className="needs-place">
      {icons && <Tray size={23} aria-hidden />}
      Needs you
    </a>
    {PLACES.map(({ to, label, icon: Glyph }) => (
      <a key={to} href={to}>
        {icons && <Glyph size={23} aria-hidden />}
        {label}
      </a>
    ))}
  </>
);

/**
 * The app as it looks before any of it runs. The build writes this into index.html (routes/__root.tsx), so the bar and a
 * page on its way are the first thing painted, and the app then comes up in the same place. It can't know the address,
 * so no place in the bar is lit. Its links are plain ones, so a press before the app is up still goes there.
 */
export function Frame() {
  return (
    <div className="app frame">
      <header className="bar">
        <div className="bar-start">
          <button type="button" inert className="side-toggle" aria-label="Folders">
            <SidebarSimple size={23} />
          </button>
          <a href="/" className="home" aria-label="Your data">
            <Mark />
          </a>
        </div>
        <nav aria-label="Main">
          <Places />
        </nav>
        <div className="bar-end">
          <button type="button" inert className="find" aria-label="Find anything">
            <MagnifyingGlass size={17} />
            <span className="find-label">Find anything</span>
            <kbd>⌘K</kbd>
          </button>
          <span className="feedback-button" />
          <span className="account" />
        </div>
      </header>
      <main className="main">
        <PageLoading />
      </main>
      <nav className="tabs" aria-label="Main, at the bottom">
        <div>
          <Places icons />
        </div>
        <button type="button" inert aria-label="Find">
          <MagnifyingGlass size={25} weight="bold" aria-hidden />
        </button>
      </nav>
    </div>
  );
}
