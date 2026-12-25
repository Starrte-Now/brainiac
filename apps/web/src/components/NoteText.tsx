import { Markdown } from "@kipi/render";
import type { Spot } from "@kipi/render";
import { Check, Copy, Info, Lightbulb, Megaphone, Warning, WarningOctagon } from "@phosphor-icons/react";
import type { Icon } from "@phosphor-icons/react";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import type { CompanyRecord } from "../companies.ts";
import { companyRecord, linkedAt, ownRecord } from "../linked.ts";
import type { Linked } from "../linked.ts";
import { companyPageAt, pageAt } from "../links.ts";
import { useRecord } from "../record.ts";
import { hasPeek, LinkCard, LinkIcon, LinkPeek } from "./LinkCard.tsx";

const ALERTS: ReadonlyMap<string, Icon> = new Map([
  ["note", Info],
  ["tip", Lightbulb],
  ["important", Megaphone],
  ["warning", Warning],
  ["caution", WarningOctagon],
]);

const PEEK_MS = 350;
const COPIED_MS = 1600;

function CopyCode({ text }: { readonly text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  const Glyph = copied ? Check : Copy;
  return (
    <button
      type="button"
      className="copy-code"
      onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))}
    >
      <Glyph aria-hidden />
      <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}

/** Markdown as it reads, with its links to other notes and files opening them here. */
export function NoteText({
  text,
  from,
  company,
  images = true,
}: {
  readonly text: string;
  /** Where the text is kept, which its links are written from. Without it, they name nothing. */
  readonly from: string | undefined;
  /** The company whose record it's in, when it isn't the person's own. */
  readonly company?: CompanyRecord | undefined;
  /** Off for a file from anywhere: loading a picture tells the site it is on that someone opened the file. */
  readonly images?: boolean;
}) {
  const router = useRouter();
  const { client, manifest, files } = useRecord();
  const record = company ? companyRecord(company) : ownRecord(client, manifest, files);
  const [peek, setPeek] = useState<{ readonly anchor: Element; readonly linked: Linked }>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const pageOf = (link: string) => {
    if (from === undefined) return undefined;
    if (company) return companyPageAt(company, from, link);
    return client && pageAt(client, files, from, link);
  };
  const draw = (spot: Spot) => {
    if (spot.kind === "code") return <CopyCode text={spot.text} />;
    if (spot.kind === "alert") {
      const Glyph = ALERTS.get(spot.alert) ?? Info;
      return <Glyph weight="fill" aria-hidden />;
    }
    const linked = linkedAt(record, spot.href);
    if (!linked) return spot.alone ? spot.label : null;
    return spot.alone ? <LinkCard linked={linked} label={spot.label} /> : <LinkIcon linked={linked} />;
  };
  const close = () => {
    clearTimeout(timer.current);
    setPeek(undefined);
  };
  /** Only a link in a sentence: one with a line to itself shows all of this already. */
  const point = (target: EventTarget, wait: number) => {
    const anchor = target instanceof Element ? target.closest("a[href]:not(.link-card)") : null;
    if (anchor && anchor === peek?.anchor) return;
    close();
    const linked = anchor && linkedAt(record, anchor.getAttribute("href") ?? "");
    if (linked && hasPeek(linked)) timer.current = setTimeout(() => setPeek({ anchor, linked }), wait);
  };
  return (
    <div
      className="note-text"
      onPointerOver={(event) => event.pointerType === "mouse" && point(event.target, PEEK_MS)}
      onPointerLeave={close}
      onPointerDown={close}
      onFocus={(event) => event.target.matches(":focus-visible") && point(event.target, 0)}
      onBlur={close}
    >
      <Markdown
        text={text}
        pageOf={pageOf}
        images={images}
        open={(page) => router.history.push(page)}
        draw={draw}
      />
      {peek && <LinkPeek linked={peek.linked} anchor={peek.anchor} onClose={close} />}
    </div>
  );
}
