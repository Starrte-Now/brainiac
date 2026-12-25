import type { ReactNode } from "react";

import { Art } from "./Art.tsx";
import type { Drawing } from "./Art.tsx";
import { Mark } from "./Mark.tsx";

/** A page with nothing to do on it: one drawing, one large line, and what to press next if there is anything. */
export function Clear({
  title,
  art,
  late = false,
  children,
}: {
  readonly title: string;
  /** Kipi's own mark, unless something else tells it better. */
  readonly art?: Drawing;
  /** Said only while something opens, which is most often over before it could be read. */
  readonly late?: boolean;
  readonly children?: ReactNode;
}) {
  return (
    <section className="clear" data-late={late || undefined}>
      {art ? <Art of={art} /> : <Mark />}
      <h1>{title}</h1>
      {children}
    </section>
  );
}
