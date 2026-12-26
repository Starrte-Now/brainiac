import { MagnifyingGlass, Plus, SidebarSimple } from "@phosphor-icons/react";

import { PHONE_PLACES, PLACES } from "../places.ts";
import { PageLoading } from "./Loading.tsx";
import { Mark } from "./Mark.tsx";

const Place = ({
  place: { to, label, icon: Glyph },
  icon = false,
}: {
  readonly place: (typeof PLACES)[number];
  readonly icon?: boolean;
}) => (
  <a href={to} className={to === "/today" ? "needs-place" : undefined}>
    {icon && <Glyph size={23} aria-hidden />}
    {label}
  </a>
);

const Add = ({ phone = false }: { readonly phone?: boolean }) => (
  <button type="button" inert className="add-menu">
    <Plus size={phone ? 23 : 17} weight="bold" aria-hidden />
    Add
  </button>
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
          <a href="/" className="home" aria-label="Home">
            <Mark />
          </a>
        </div>
        <nav aria-label="Main">
          {PLACES.map((place) => (
            <Place key={place.to} place={place} />
          ))}
        </nav>
        <div className="bar-end">
          <button type="button" inert className="find" aria-label="Find anything">
            <MagnifyingGlass size={17} />
            <span className="find-label">Find anything</span>
            <kbd>⌘K</kbd>
          </button>
          <Add />
          <span className="account" />
        </div>
      </header>
      <main className="main">
        <PageLoading />
      </main>
      <nav className="tabs" aria-label="Main, at the bottom">
        <div>
          {PHONE_PLACES.map((place) =>
            place === "add" ? <Add key="add" phone /> : <Place key={place.to} place={place} icon />,
          )}
        </div>
        <button type="button" inert aria-label="Find">
          <MagnifyingGlass size={25} weight="bold" aria-hidden />
        </button>
      </nav>
    </div>
  );
}
