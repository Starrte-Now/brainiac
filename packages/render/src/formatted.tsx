import { useId } from "react";
import type { MouseEvent } from "react";

import { markdownHtml } from "./words.ts";
import type { PageOf } from "./words.ts";

export interface MarkdownProps {
  readonly text: string;
  readonly pageOf: PageOf;
  /** Whether pictures load from the sites they are on. Without them, their descriptions show. */
  readonly images: boolean;
  /** Goes to one of the app's own pages without loading the site again. */
  readonly open: (page: string) => void;
}

export default function Formatted({ text, pageOf, images, open }: MarkdownProps) {
  const id = useId();
  const follow = (event: MouseEvent) => {
    const link = event.target instanceof Element ? event.target.closest("a") : null;
    const page = link?.getAttribute("href");
    if (!page?.startsWith("/") || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    open(page);
  };
  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- Enter on a link inside clicks it.
    <div
      className="markdown"
      onClick={follow}
      dangerouslySetInnerHTML={{ __html: markdownHtml(text, { pageOf, images, id }) }}
    />
  );
}
