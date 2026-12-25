import { Fragment, useEffect, useRef, useState } from "react";
import type { FocusEvent, PointerEvent, ReactNode } from "react";

import { alsoIn, linkedAt } from "../linked.ts";
import type { Linked, LinkedRecord } from "../linked.ts";
import { LinkIcon, LinkPeek } from "./LinkCard.tsx";

const PEEK_MS = 350;
/** Once one card is open, the next link along shows its own almost at once. */
const NEXT_MS = 60;

interface Peeked {
  readonly anchor: Element;
  readonly linked: Linked;
  readonly also: ReadonlyArray<string>;
}

/** What any link inside goes to, while it's pointed at or focused. `at` goes on the element that holds the links. */
export function usePeeks(record: LinkedRecord, from: string | undefined) {
  const [peek, setPeek] = useState<Peeked>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const close = () => {
    clearTimeout(timer.current);
    setPeek(undefined);
  };
  /** A link with a line to itself is a card that shows all of this already. */
  const point = (target: EventTarget, wait: number) => {
    const anchor = target instanceof Element ? target.closest("a[href]:not(.link-card)") : null;
    if (anchor && anchor === peek?.anchor) return;
    close();
    const href = anchor?.getAttribute("href") ?? "";
    const linked = anchor && linkedAt(record, href);
    if (!linked) return;
    timer.current = setTimeout(
      () => setPeek({ anchor, linked, also: linked.kind === "site" ? alsoIn(record, href, from) : [] }),
      wait,
    );
  };
  const at = {
    onPointerOver: (event: PointerEvent) =>
      event.pointerType === "mouse" && point(event.target, peek ? NEXT_MS : PEEK_MS),
    onPointerLeave: close,
    onPointerDown: close,
    onFocus: (event: FocusEvent) => event.target.matches(":focus-visible") && point(event.target, 0),
    onBlur: close,
  };
  const card: ReactNode = peek && (
    <LinkPeek linked={peek.linked} also={peek.also} anchor={peek.anchor} onClose={close} />
  );
  return { at, card };
}

/** An address as a link that says where it goes, for a value that is nothing but one. */
export function SiteLink({
  record,
  href,
  as,
}: {
  readonly record: LinkedRecord;
  readonly href: string;
  /** What the note calls it. */
  readonly as?: string | undefined;
}) {
  const linked = linkedAt(record, href);
  if (linked?.kind !== "site") return href;
  return (
    <a className="site-link" href={href} target="_blank" rel="noopener noreferrer">
      <LinkIcon linked={linked} />
      <span>
        {/* Where a line runs out, it breaks after a slash rather than inside a name. */}
        {linked.name.split(/(?<=\/)/).map((part, i) => (
          <Fragment key={i}>
            {i > 0 && <wbr />}
            {part}
          </Fragment>
        ))}
      </span>
      {as !== undefined && <small>{as}</small>}
    </a>
  );
}
