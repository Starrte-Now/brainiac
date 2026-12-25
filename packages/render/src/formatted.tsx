import { useId, useLayoutEffect, useRef, useState } from "react";
import type { MouseEvent, ReactNode } from "react";
import { createPortal } from "react-dom";

import { markdownHtml } from "./words.ts";
import type { PageOf } from "./words.ts";

/** A place in the text the app draws something of its own. */
export type Spot =
  /** `alone` is a link with a line to itself, which the app draws whole. Any other keeps its words after what's drawn. */
  | { readonly kind: "link"; readonly href: string; readonly label: string; readonly alone: boolean }
  | { readonly kind: "alert"; readonly alert: string }
  | { readonly kind: "code"; readonly text: string };

export interface MarkdownProps {
  readonly text: string;
  readonly pageOf: PageOf;
  /** Whether pictures load from the sites they are on. Without them, their descriptions show. */
  readonly images: boolean;
  /** Goes to one of the app's own pages without loading the site again. */
  readonly open: (page: string) => void;
  readonly draw: (spot: Spot) => ReactNode;
}

interface Slot {
  readonly host: HTMLElement;
  readonly spot: Spot;
}

const slotIn = (parent: Element) => {
  const host = document.createElement("span");
  parent.prepend(host);
  return host;
};

function slotsOf(root: HTMLElement): Array<Slot> {
  const links = [...root.querySelectorAll<HTMLAnchorElement>("a[href]:not([href^='#'])")].map(
    (link): Slot => {
      const label = link.textContent.trim();
      const line = link.parentElement;
      const alone =
        line?.tagName === "P" &&
        line.parentElement === root &&
        line.textContent.trim() === label &&
        label !== "";
      if (alone) {
        link.replaceChildren();
        link.classList.add("link-card");
      }
      return {
        host: slotIn(link),
        spot: { kind: "link", href: link.getAttribute("href") ?? "", label, alone },
      };
    },
  );
  const alerts = [...root.querySelectorAll<HTMLElement>(".alert-name")].map((name): Slot => ({
    host: slotIn(name),
    spot: { kind: "alert", alert: name.parentElement?.dataset["alert"] ?? "" },
  }));
  const code = [...root.querySelectorAll<HTMLElement>("[data-markdown='code-header']")].flatMap(
    (header): Array<Slot> => {
      const text = header.parentElement?.querySelector("pre")?.textContent;
      const host = header.lastElementChild;
      return text && host instanceof HTMLElement ? [{ host, spot: { kind: "code", text } }] : [];
    },
  );
  return [...links, ...alerts, ...code];
}

/** Its own component, so a page's text is set again only when it changed, which would empty the slots. */
function Html({ html, onSlots }: { readonly html: string; readonly onSlots: (slots: Array<Slot>) => void }) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!root.current) return;
    root.current.innerHTML = html;
    // The page's own title is its one first-level heading, so what the text calls its first is the second here.
    for (const heading of root.current.querySelectorAll("h1, h2, h3, h4, h5"))
      heading.ariaLevel = String(Number(heading.tagName.slice(1)) + 1);
    onSlots(slotsOf(root.current));
  }, [html, onSlots]);
  return <div className="markdown" ref={root} />;
}

export default function Formatted({ text, pageOf, images, open, draw }: MarkdownProps) {
  const id = useId();
  const [slots, setSlots] = useState<ReadonlyArray<Slot>>([]);
  const follow = (event: MouseEvent) => {
    const link = event.target instanceof Element ? event.target.closest("a") : null;
    const page = link?.getAttribute("href");
    if (!page?.startsWith("/") || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    open(page);
  };
  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- Enter on a link inside clicks it.
    <div onClick={follow}>
      <Html html={markdownHtml(text, { pageOf, images, id })} onSlots={setSlots} />
      {slots.map(({ host, spot }, i) => createPortal(draw(spot), host, String(i)))}
    </div>
  );
}
