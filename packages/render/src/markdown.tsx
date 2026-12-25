import { lazy, Suspense } from "react";

import type { MarkdownProps } from "./formatted.tsx";

const Unformatted = ({ text }: MarkdownProps) => <div className="markdown unformatted">{text}</div>;

// Words compiles its WebAssembly as it loads, which a browser can refuse (iOS Lockdown Mode does). The text still shows.
const Formatted = lazy(() => import("./formatted.tsx").catch(() => ({ default: Unformatted })));

export function Markdown(props: MarkdownProps) {
  return (
    <Suspense fallback={<div className="markdown" aria-busy />}>
      <Formatted {...props} />
    </Suspense>
  );
}
