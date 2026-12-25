import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { useState } from "react";
import type { ReactNode } from "react";

import { keyed, UNFOLD } from "../motion.ts";

function Panel({ children }: { readonly children: ReactNode }) {
  const present = useIsPresent();
  const [pace] = useState(() => (keyed() ? { duration: 0 } : UNFOLD));
  return (
    <motion.div
      className="unfold"
      inert={!present}
      aria-hidden={!present || undefined}
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1 }}
      exit={{ height: 0, opacity: 0, transition: { ...pace, duration: pace.duration * 0.7 } }}
      transition={pace}
    >
      {children}
    </motion.div>
  );
}

/** What a press opens in the middle of a page. The rest makes room as it opens, and closes up as it goes. */
export function Unfold({ open, children }: { readonly open: boolean; readonly children: ReactNode }) {
  return <AnimatePresence initial={false}>{open && <Panel>{children}</Panel>}</AnimatePresence>;
}
