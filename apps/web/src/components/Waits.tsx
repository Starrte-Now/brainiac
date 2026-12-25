import NumberFlow from "@number-flow/react";
import { Tray } from "@phosphor-icons/react";
import { Link, useLocation } from "@tanstack/react-router";

import { useCurrentInView, useGlide } from "../tabrow.ts";
import { pressingOf, useWaits } from "../waits.ts";
import type { Wait } from "../waits.ts";

const MOST = 99;

/** The way to everything that waits, on every page, with how much of it can't go on without the person. */
export function NeedsPlace({ here, icon = false }: { readonly here: boolean; readonly icon?: boolean }) {
  const waits = useWaits();
  const pressing = pressingOf(waits);
  return (
    <Link
      to="/today"
      className="needs-place"
      aria-current={here ? "page" : undefined}
      aria-keyshortcuts="1"
      aria-label={
        pressing > 0
          ? `Needs you: ${pressing} waiting`
          : waits.length > 0
            ? "Needs you: things to check"
            : undefined
      }
    >
      {icon && <Tray size={23} weight={here ? "fill" : "regular"} aria-hidden />}
      Needs you
      {pressing > 0 ? (
        <b>
          <NumberFlow value={Math.min(pressing, MOST)} suffix={pressing > MOST ? "+" : ""} />
        </b>
      ) : (
        waits.length > 0 && <i className="dot" aria-hidden />
      )}
    </Link>
  );
}

/** Decided on a page that isn't one of these, so the arrow keys pass it by. */
const AWAY = new Set(["files", "refused", "invite", "company"]);

export function WaitLinks({ waits }: { readonly waits: ReadonlyArray<Wait> }) {
  return waits.map(({ key, label, link }) => (
    <Link
      key={key}
      {...link}
      activeOptions={{ exact: true }}
      data-away={AWAY.has(key.split(" ")[0] ?? key) || undefined}
    >
      {label}
    </Link>
  ));
}

/** Each kind of thing that waits, a press away from the others. */
export function WaitsNav() {
  const waits = useWaits();
  const pathname = useLocation({ select: (location) => location.pathname });
  const row = useCurrentInView(pathname, waits.length);
  useGlide(row, "waits", pathname);
  if (waits.length === 0) return null;
  return (
    <nav ref={row} className="waits" data-tabs aria-label="What needs you">
      {/* Review is the same cards, begun at one of the values. */}
      <Link to="/today" aria-current={pathname === "/review" ? "page" : undefined}>
        One at a time
      </Link>
      <WaitLinks waits={waits} />
    </nav>
  );
}
