import { parseNote, patch, reviewFields, reviewQueue, reviewsBody, splitNote, verifyOps } from "@kipi/core";
import type { Fields, Item } from "@kipi/core";
import { Link } from "@tanstack/react-router";
import { useRef, useState } from "react";

import { typeSpec, wordsOf } from "../fields.ts";
import { glance } from "../glance.ts";
import { fieldLabel, nameOf, plainLine } from "../names.ts";
import { sorted } from "../needs.ts";
import { fileOfNote, reviewBase, useRecord } from "../record.ts";
import { overviewOf } from "../review.ts";
import { saveChecked } from "../reviewing.ts";
import { Clear } from "./Clear.tsx";
import { PageLoading } from "./Loading.tsx";
import { Tick } from "./Overview.tsx";
import { bare, forgetReview } from "./Review.tsx";
import { Say } from "./Say.tsx";

const looksOff = ({ mark }: Item) => mark === "wrong" || mark === "conflict";

/** The order review goes in, said out loud. */
const whyOf = (item: Item) =>
  looksOff(item)
    ? "Something's off"
    : item.usedBy.length > 0
      ? "Used by an open application"
      : "Everything else";

interface Saved {
  readonly before: string;
  readonly after: { readonly rev: number; readonly raw: string };
}

/**
 * Every value to check at once, checked where it stands. A line shows all that its circle vouches for, and stays put
 * once checked, so the next one is where it was. What looks off takes more than a line, so it opens its card.
 */
export function Values() {
  const { client, files, manifest, proposals, status, schemaLoaded } = useRecord();
  const [now] = useState(Date.now);
  const [listed, setListed] = useState<ReadonlyMap<string, string>>(new Map());
  const [done, setDone] = useState<ReadonlyMap<string, Saved>>(new Map());
  const [saving, setSaving] = useState<ReadonlySet<string>>(new Set());
  const [message, setMessage] = useState<string>();
  // One save after another, so the first asks for the passkey and the rest go through on it.
  const line = useRef<{ last: Promise<void>; stopped: number }>({ last: Promise.resolve(), stopped: 0 });
  if (status === "offline")
    return (
      <Clear title="You're offline.">
        <Say>Checking values needs your record. They show up here once you're back.</Say>
      </Clear>
    );
  if (!client || status !== "live" || !schemaLoaded) return <PageLoading label="Opening your record" />;
  const { items } = overviewOf(client, manifest, now, proposals);
  const arrived = sorted(client, reviewQueue(items)).filter(({ noteId }) => !listed.has(noteId));
  if (arrived.length > 0)
    setListed(new Map([...listed, ...arrived.map((item) => [item.noteId, whyOf(item)] as const)]));
  const byId = new Map(items.map((item) => [item.noteId, item]));
  const rows = [...listed].flatMap(([id, why]) => {
    const item = byId.get(id);
    return item && !item.superseded ? [{ item, why }] : [];
  });
  if (rows.length === 0 && arrived.length === 0)
    return (
      <Clear title="Everything is checked." art="checked">
        <Say>Nothing to review. Everything your Claude filed is checked.</Say>
      </Clear>
    );
  const checked = rows.filter(({ item }) => item.mark === "checked" || done.has(item.noteId)).length;

  const press = (id: string) => {
    const was = done.get(id);
    const shown = was?.after ?? reviewBase(id);
    if (saving.has(id)) return;
    if (!shown)
      return setMessage("An edit to this note is still on its way. Check it again once it's saved.");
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
                was
                  ? was.before
                  : patch(raw, verifyOps(parseNote(raw).data, manifest, shown.rev, Date.now())),
              shown,
              rows.map(({ item }) => item.noteId),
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
        else next.set(id, { before: shown.raw, after: saved });
        return next;
      });
    };
    line.current.last = line.current.last.then(save);
  };

  return (
    <section className="proposals values">
      <header className="pane-head">
        <h1>To check</h1>
        <p className="muted">
          {checked === rows.length
            ? "All checked. Press a circle again to take one back."
            : "Is the line right? Press its circle. Press the name to see what proves it, or to change it."}
        </p>
        <p className="muted" role="status">
          {checked} of {rows.length} checked
        </p>
        {message && <p role="alert">{message}</p>}
      </header>
      {[...Map.groupBy(rows, ({ why }) => why)].map(([why, group], _, groups) => (
        <section key={why} className="group">
          {groups.length > 1 && (
            <h2>
              {why} <span className="count">{group.length}</span>
            </h2>
          )}
          <ul>
            {group.map(({ item }) => {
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
                    <Link
                      to="/review"
                      search={{ from: id }}
                      onClick={forgetReview}
                      className="headline"
                      data-line
                    >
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
                            <dd>{wordsOf(field, data[field], spec?.fields[field])}</dd>
                          </div>
                        ))}
                      </dl>
                    )}
                    {body?.trim() && <p className="text">{body.trim()}</p>}
                  </div>
                  {off && !right ? (
                    <Link to="/review" search={{ from: id }} onClick={forgetReview} className="button">
                      Look<span className="sr-only"> at {name}</span>
                    </Link>
                  ) : (
                    <button
                      type="button"
                      role="checkbox"
                      className="tick"
                      aria-checked={right}
                      aria-label={`${name} is correct`}
                      aria-busy={saving.has(id) || undefined}
                      // Checked elsewhere, there is nothing here to take back.
                      disabled={right && !done.has(id)}
                      data-key={right ? undefined : "y"}
                      onClick={() => press(id)}
                    >
                      <Tick done={right} />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </section>
  );
}
