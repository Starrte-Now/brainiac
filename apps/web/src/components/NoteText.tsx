import { Markdown } from "@kipi/render";
import type { Spot } from "@kipi/render";
import { Check, Copy, Info, Lightbulb, Megaphone, Warning, WarningOctagon } from "@phosphor-icons/react";
import type { Icon } from "@phosphor-icons/react";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import type { CompanyRecord } from "../companies.ts";
import { companyRecord, linkedAt, ownRecord } from "../linked.ts";
import { companyPageAt, pageAt } from "../links.ts";
import { useRecord } from "../record.ts";
import { LinkCard, LinkIcon } from "./LinkCard.tsx";
import { usePeeks } from "./Peeks.tsx";

const ALERTS: ReadonlyMap<string, Icon> = new Map([
  ["note", Info],
  ["tip", Lightbulb],
  ["important", Megaphone],
  ["warning", Warning],
  ["caution", WarningOctagon],
]);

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
      <Glyph key={copied ? "copied" : "copy"} aria-hidden />
      <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}

/** Markdown as it reads, with its links to other notes and files opening them here. */
export function NoteText({
  text,
  from,
  company,
}: {
  readonly text: string;
  /** Where the text is kept, which its links are written from. Without it, they name nothing. */
  readonly from: string | undefined;
  /** The company whose record it's in, when it isn't the person's own. */
  readonly company?: CompanyRecord | undefined;
}) {
  const router = useRouter();
  const { client, manifest, files } = useRecord();
  const record = company ? companyRecord(company) : ownRecord(client, manifest, files);
  const { at, card } = usePeeks(record, from);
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
  return (
    <div className="note-text" {...at}>
      <Markdown text={text} pageOf={pageOf} open={(page) => router.history.push(page)} draw={draw} />
      {card}
    </div>
  );
}
