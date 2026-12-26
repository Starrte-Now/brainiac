import NumberFlow from "@number-flow/react";
import { ArrowLeft, Tray } from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";

import { pressingOf, useWaits } from "../waits.ts";

const MOST = 99;

/** The way to everything that waits, on every page, with how much of it can't go on without the person. */
export function NeedsPlace({ here, icon = false }: { readonly here: boolean; readonly icon?: boolean }) {
  const pressing = pressingOf(useWaits());
  return (
    <Link
      to="/today"
      className="needs-place"
      aria-current={here ? "page" : undefined}
      aria-keyshortcuts="2"
      aria-label={pressing > 0 ? `Needs you: ${pressing} waiting` : undefined}
    >
      {icon && <Tray size={23} weight={here ? "fill" : "regular"} aria-hidden />}
      Needs you
      {/* Files to sort and values to check can always wait, and a mark that never clears is one nobody sees. */}
      {pressing > 0 && (
        <b>
          <NumberFlow value={Math.min(pressing, MOST)} suffix={pressing > MOST ? "+" : ""} />
        </b>
      )}
    </Link>
  );
}

/** A card opened from Needs you leads back to it. */
export const NeedsBack = () => (
  <Link to="/today" className="back" data-back>
    <ArrowLeft size={16} weight="bold" aria-hidden />
    Needs you
  </Link>
);
