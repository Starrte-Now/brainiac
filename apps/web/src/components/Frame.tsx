import { MagnifyingGlass, SidebarSimple } from "@phosphor-icons/react";

import { PageLoading } from "./Loading.tsx";
import { Mark } from "./Mark.tsx";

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
          <a href="/today" className="needs-place">
            Needs you
          </a>
          <a href="/">Data</a>
          <a href="/files">Files</a>
          <a href="/diary">Diary</a>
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
        <a href="/today" className="needs-place">
          Needs you
        </a>
        <a href="/">Data</a>
        <a href="/files">Files</a>
        <a href="/diary">Diary</a>
        <button type="button" inert>
          Find
        </button>
      </nav>
    </div>
  );
}
