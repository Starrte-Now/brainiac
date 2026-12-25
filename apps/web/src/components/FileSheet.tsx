import { Check } from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";
import { motion } from "motion/react";
import { useRef } from "react";
import type { ReactNode } from "react";

import { useMedia } from "../media.ts";
import { FLIGHT } from "../motion.ts";
import { beginWalk } from "../shelf.ts";
import type { Shelved } from "../shelf.ts";
import { Thumb } from "./Thumb.tsx";

/** A mouse or a pen can carry a page. A finger scrolls. */
const CARRIES = "(hover: hover) and (pointer: fine)";

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Choosing {
  readonly chosen: ReadonlySet<string>;
  readonly toggle: (sha256: string) => void;
}

/** A file's page. It keeps its identity across the screen, so it travels from where it was to where it went. */
export function Page({ shelved, travels = true }: { readonly shelved: Shelved; readonly travels?: boolean }) {
  const place = useRef<HTMLSpanElement>(null);
  // Over its new neighbours while it's on the way.
  const lift = (z: string) => {
    const home = place.current?.closest("li");
    if (home) home.style.zIndex = z;
  };
  if (!travels) return <Thumb file={shelved.file} />;
  return (
    <motion.span
      ref={place}
      className="page"
      layoutId={`page-${shelved.file.sha256}`}
      transition={FLIGHT}
      onLayoutAnimationStart={() => lift("3")}
      onLayoutAnimationComplete={() => lift("")}
    >
      <Thumb file={shelved.file} />
    </motion.span>
  );
}

export function FileSheet({
  shelved,
  choosing,
  travels = true,
  onCarry,
  children,
}: {
  readonly shelved: Shelved;
  readonly choosing?: Choosing | undefined;
  readonly travels?: boolean;
  /** Given, the page can be carried, and this hears where it is and where it was let go. */
  readonly onCarry?: ((at: Point, dropped: boolean) => void) | undefined;
  readonly children?: ReactNode;
}) {
  const { sha256 } = shelved.file;
  const carries = useMedia(CARRIES) && onCarry !== undefined && !choosing;
  const carried = useRef(false);
  const picked = choosing?.chosen.has(sha256) ?? false;
  const body = (
    <>
      <span className="sheet-box">
        <Page shelved={shelved} travels={travels} />
        {choosing && <i className="pick">{picked && <Check size={16} weight="bold" aria-hidden />}</i>}
      </span>
      <span className="shelved-name">{shelved.name}</span>
    </>
  );
  return (
    <motion.li
      className="shelved"
      data-chosen={picked || undefined}
      drag={carries}
      dragSnapToOrigin
      dragMomentum={false}
      whileDrag={{ zIndex: 9, scale: 0.92, rotate: 2 }}
      onDragStart={() => {
        carried.current = true;
      }}
      onDrag={(event) => "clientX" in event && onCarry?.({ x: event.clientX, y: event.clientY }, false)}
      onDragEnd={(event) => {
        if ("clientX" in event) onCarry?.({ x: event.clientX, y: event.clientY }, true);
        // The click that ends a drag comes after this, and isn't one.
        setTimeout(() => {
          carried.current = false;
        });
      }}
      onClickCapture={(event) => {
        if (carried.current) event.preventDefault();
      }}
    >
      {choosing ? (
        <button
          type="button"
          className="shelved-open"
          data-line
          aria-pressed={picked}
          onClick={() => choosing.toggle(sha256)}
        >
          {body}
        </button>
      ) : (
        <Link
          to="/files/$fileId"
          params={{ fileId: sha256 }}
          className="shelved-open"
          data-line
          draggable={false}
          onClick={beginWalk}
        >
          {body}
        </Link>
      )}
      {children}
    </motion.li>
  );
}
