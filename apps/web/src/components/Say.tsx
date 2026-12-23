import type { ReactNode } from "react";

/** One short, true line where a page has nothing else to show. */
export function Say({ children }: { readonly children: ReactNode }) {
  return <p className="say">{children}</p>;
}
