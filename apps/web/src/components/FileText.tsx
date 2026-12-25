import { Markdown } from "@kipi/render";
import { Copy } from "@phosphor-icons/react";
import { toast } from "@yusufceng1z/ding-react";
import { useEffect, useState } from "react";

import { asMarkdown } from "../as-markdown.ts";
import { ask, errorOf, jsonPost } from "../ask.ts";
import { fileTextOf } from "../decode.ts";
import type { Reach } from "../handoff.ts";
import { useLoad } from "../load.ts";
import type { FileItem } from "../record.ts";
import { unlock, useUnlocked } from "../unlock.ts";
import { Words } from "./Reader.tsx";
import type { Look } from "./Reader.tsx";

const AGAIN_MS = 3_000;

/** Why there is no text to show, in words that say what would change it. */
function whyNone(reach: Reach): string {
  switch (reach.via) {
    case "text":
      if (!reach.confirmed) return SAY_WHAT;
      if (reach.reading === "pending") return "Kipi is reading it. This takes a minute.";
      return reach.reading === "failed"
        ? "Kipi couldn't read it."
        : "It has no text, so your Claude reads none.";
    case "photo":
      return `Kipi reads no text from a ${reach.scan ? "scan" : "photo"}, so your Claude gets none.`;
    case "none":
      return reach.why === "secret"
        ? LOCKED
        : "Kipi can't read this file, so your Claude gets none of its text.";
    default: {
      const unknown: never = reach;
      return unknown;
    }
  }
}
const SAY_WHAT = "Say what this file is, and what your Claude reads of it shows here.";
const LOCKED = "It's in your vault. Kipi keeps none of its text, and no agent reads any.";

/** The text Kipi read in a file, which is what the person's agents are given of it. */
export function FileText({ file, look }: { readonly file: FileItem; readonly look: Look }) {
  const [tries, setTries] = useState(0);
  const unlocked = useUnlocked();
  const known =
    file.class === "vault" ? LOCKED : file.class === "unclassified" && !file.confirmed ? SAY_WHAT : undefined;
  const scope = `${file.sha256}:${file.class}:${file.text ?? ""}`;
  const answer = useLoad(
    known === undefined ? `${scope}:${tries}:${String(unlocked)}` : undefined,
    (signal) => ask(`/api/files/${file.sha256}/text`, { ...jsonPost({}), signal }, fileTextOf),
    scope,
  );
  const reading =
    answer?.kind === "ok" && answer.value.reach.via === "text" && answer.value.reach.reading === "pending";
  useEffect(() => {
    if (!reading) return;
    const timer = setInterval(() => setTries((n) => n + 1), AGAIN_MS);
    return () => clearInterval(timer);
  }, [reading]);
  if (known !== undefined) return <p className="reader-none">{known}</p>;
  if (!answer) return <p className="reader-none late">Getting its text…</p>;
  if (answer.kind === "refused" && "needsPasskey" in answer)
    return (
      <div className="reader-none">
        <p>Your passkey shows what Kipi read in it.</p>
        <button
          type="button"
          onClick={() =>
            void unlock().catch(() => toast.error("The passkey check failed. Nothing was shown."))
          }
        >
          Check with your passkey
        </button>
      </div>
    );
  if (answer.kind !== "ok")
    return (
      <p className="reader-none" role="alert">
        {answer.kind === "offline"
          ? "Go online to see its text."
          : errorOf(answer, "Its text couldn't be shown.")}
      </p>
    );
  const { pages: read, reach } = answer.value;
  if (read.length === 0) return <p className="reader-none">{whyNone(reach)}</p>;
  const pdf = file.mime === "application/pdf";
  const pages = read.map(({ page, text }) => ({ page, text: pdf ? asMarkdown(text) : text }));
  const copy = () =>
    void navigator.clipboard.writeText(pages.map(({ text }) => text).join("\n\n")).then(
      () => toast.success("Copied as markdown."),
      () => toast.error("This browser didn't let Kipi copy it."),
    );
  return (
    <div className="reader-text">
      <button type="button" className="reader-copy" onClick={copy}>
        <Copy size={18} aria-hidden />
        Copy as markdown
      </button>
      {reach.via === "text" && !reach.whole && (
        <p className="muted">
          Your Claude finds this text by searching. It never gets the whole file, since there's more in it
          than text.
        </p>
      )}
      <Words look={look}>
        {pages.map(({ page, text }) => (
          <Markdown
            key={page}
            text={text}
            pageOf={() => undefined}
            images={false}
            open={() => {}}
            draw={(spot) => (spot.kind === "link" && spot.alone ? spot.label : null)}
          />
        ))}
      </Words>
    </div>
  );
}
