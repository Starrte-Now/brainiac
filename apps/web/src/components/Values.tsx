import { parseNote, patch, reviewFields, reviewQueue, reviewsBody, splitNote, verifyOps } from "@kipi/core";
import type { Fields, Item } from "@kipi/core";
import { CaretRight, Check } from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";
import { useRef, useState } from "react";

import { typeSpec, wordsOf } from "../fields.ts";
import { asWritten, glance } from "../glance.ts";
import { fieldLabel, nameOf, plainLine } from "../names.ts";
import { sorted } from "../needs.ts";
import { fileOfNote, reviewBase, useRecord } from "../record.ts";
import { overviewOf } from "../review.ts";
import { saveChecked } from "../reviewing.ts";
import { bare, forgetReview } from "./Review.tsx";
import { Unfold } from "./Unfold.tsx";

export const looksOff = ({ mark }: Item) => mark === "wrong" || mark === "conflict";

interface Saved {
  readonly before: string;
  readonly after: { readonly rev: number; readonly raw: string };
}

/**
 * What nobody has checked yet, in two parts: what looks wrong or an open application uses, and all the rest. A line stays
 * where it was once it's checked, so the next one is where the pointer already is.
 */
export function useToCheck() {
  const { client, manifest, proposals, status, schemaLoaded } = useRecord();
  const [now] = useState(Date.now);
  const [listed, setListed] = useState<ReadonlyMap<string, "soon" | "later">>(new Map());
  const ready = client !== undefined && status === "live" && schemaLoaded;
  const items = ready ? overviewOf(client, manifest, now, proposals).items : [];
  const arrived = ready ? sorted(client, reviewQueue(items)).filter(({ noteId }) => !listed.has(noteId)) : [];
  if (arrived.length > 0)
    setListed(
      new Map([
        ...listed,
        ...arrived.map(
          (item) => [item.noteId, looksOff(item) || item.usedBy.length > 0 ? "soon" : "later"] as const,
        ),
      ]),
    );
  const byId = new Map(items.map((item) => [item.noteId, item]));
  const part = (which: "soon" | "later") =>
    [...listed].flatMap(([id, when]) => {
      const item = byId.get(id);
      return when === which && item && !item.superseded ? [item] : [];
    });
  return { soon: part("soon"), later: part("later") };
}

/** How many are left, of lines that stay where they are once they're checked. */
const unchecked = (items: ReadonlyArray<Item>) => items.filter(({ mark }) => mark !== "checked").length;

/** A line shows all that pressing its button vouches for. What looks off takes more than a line, so it opens its card. */
export function ToCheck({
  list: { soon, later },
  open,
}: {
  readonly list: ReturnType<typeof useToCheck>;
  /** Someone came for the whole list, so it is open. */
  readonly open: boolean;
}) {
  const { client, files, manifest } = useRecord();
  const [done, setDone] = useState<ReadonlyMap<string, Saved>>(new Map());
  const [saving, setSaving] = useState<ReadonlySet<string>>(new Set());
  const [message, setMessage] = useState<string>();
  const [pressed, setPressed] = useState<boolean>();
  // One save after another, so the first asks for the passkey and the rest go through on it.
  const line = useRef<{ last: Promise<void>; stopped: number }>({ last: Promise.resolve(), stopped: 0 });
  if (!client || soon.length + later.length === 0) return null;
  const order = [...soon, ...later].map(({ noteId }) => noteId);
  const shown = pressed ?? open;

  const press = (id: string) => {
    const was = done.get(id);
    const base = was?.after ?? reviewBase(id);
    if (saving.has(id)) return;
    if (!base) return setMessage("An edit to this note is still on its way. Check it again once it's saved.");
    setMessage(undefined);
    setSaving((all) => new Set(all).add(id));
    const from = line.current.stopped;
    const save = async () => {
      // The one before it was refused, or its passkey was put away: nobody is asked again for each that waited.
      const saved =
        from === line.current.stopped
          ? await saveChecked(
              id,
              (raw) =>
                was ? was.before : patch(raw, verifyOps(parseNote(raw).data, manifest, base.rev, Date.now())),
              base,
              order,
            )
          : undefined;
      setSaving((all) => new Set([...all].filter((other) => other !== id)));
      if (!saved) return;
      if ("error" in saved) {
        line.current.stopped++;
        return setMessage(saved.error);
      }
      setDone((all) => {
        const next = new Map(all);
        if (was) next.delete(id);
        else next.set(id, { before: base.raw, after: saved });
        return next;
      });
    };
    line.current.last = line.current.last.then(save);
  };

  const row = (item: Item) => {
    const id = item.noteId;
    const raw = client.working(id) ?? "";
    let data: Fields = {};
    try {
      data = parseNote(raw).data;
    } catch {}
    const spec = typeSpec(manifest, data["type"]);
    const fields = reviewFields(data, manifest);
    const body = reviewsBody(data, manifest) ? splitNote(raw).body : undefined;
    const name = plainLine(nameOf(glance(item.headline).name, fileOfNote(client, files, id)));
    const right = item.mark === "checked" || done.has(id);
    const off = looksOff(item) || bare(fields, body);
    return (
      <li key={id} className="to-check" data-card data-checked={right || undefined}>
        <div>
          <Link to="/review" search={{ from: id }} onClick={forgetReview} className="headline" data-line>
            {name}
          </Link>
          {!right && item.aside && !item.aside.startsWith("proof:") && (
            <p className={looksOff(item) ? "small warn" : "muted small"}>{item.aside}</p>
          )}
          {fields.length > 0 && (
            <dl>
              {fields.map((field) => (
                <div key={field}>
                  <dt>{fieldLabel(field)}</dt>
                  <dd>{asWritten(item, wordsOf(field, data[field], spec?.fields[field]))}</dd>
                </div>
              ))}
            </dl>
          )}
          {body?.trim() && <p className="text">{body.trim()}</p>}
        </div>
        {right && !done.has(id) ? (
          <span className="is-right">
            <Check size={16} weight="bold" aria-hidden />
            Checked
          </span>
        ) : off && !right ? (
          <Link to="/review" search={{ from: id }} onClick={forgetReview} className="button quiet">
            Look<span className="sr-only"> at {name}</span>
          </Link>
        ) : (
          <>
            {right && (
              <span className="is-right">
                <Check size={16} weight="bold" aria-hidden />
                Checked
              </span>
            )}
            <button
              type="button"
              className={right ? "ghost" : undefined}
              aria-busy={saving.has(id) || undefined}
              data-usage="values-right"
              data-key={right ? undefined : "y"}
              aria-label={`${right ? "Undo" : "It's right"}: ${name}`}
              onClick={() => press(id)}
            >
              {right ? "Undo" : "It's right"}
            </button>
          </>
        )}
      </li>
    );
  };

  return (
    <>
      {message && <p role="alert">{message}</p>}
      {soon.length > 0 && (
        <section aria-labelledby="soon">
          <h2 id="soon">
            {soon.some(looksOff) ? "Worth a look" : "Used by your applications"}{" "}
            <span className="count">{unchecked(soon)}</span>
          </h2>
          <p className="muted">
            Nobody has checked these yet. Look once now, and a wrong one never goes out with an application.
          </p>
          <ul>{soon.map(row)}</ul>
        </section>
      )}
      {later.length > 0 && (
        <section id="to-check" aria-label="Not checked yet">
          <h2>
            <button type="button" className="later" aria-expanded={shown} onClick={() => setPressed(!shown)}>
              <CaretRight size={16} weight="bold" aria-hidden />
              <span>
                Check the rest when you like <span className="count">{unchecked(later)}</span>
              </span>
            </button>
          </h2>
          <Unfold open={shown}>
            <p className="muted">Nothing waits on these. Each says “Not checked” until you look.</p>
            <ul>{later.map(row)}</ul>
          </Unfold>
        </section>
      )}
    </>
  );
}
