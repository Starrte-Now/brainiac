import type { Item } from "@kipi/core";
import NumberFlow from "@number-flow/react";
import { ArrowLeft } from "@phosphor-icons/react";
import { Link, useLocation, useSearch } from "@tanstack/react-router";
import { createElement, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { aboutOf, scoreOf } from "../glance.ts";
import { kindIcon } from "../icons.ts";
import { useMedia, WIDE } from "../media.ts";
import { PHONE } from "../motion.ts";
import { groupLabel } from "../names.ts";
import { useAi } from "../offer.ts";
import { questionsOf } from "../questions.ts";
import { fileOfNote, notesOf, useRecord } from "../record.ts";
import { overviewOf, parsedNotes } from "../review.ts";
import { atHand, shelvesOf } from "../shelves.ts";
import type { Kinds } from "../shelves.ts";
import { useCurrentInView, useGlide } from "../tabrow.ts";
import { yearsOf } from "../years.ts";
import { Beside } from "./Beside.tsx";
import { Brief } from "./Brief.tsx";
import { CheckProfiles } from "./Drift.tsx";
import { Files } from "./Files.tsx";
import { Ask, OtherWays, Shelves, Slips, Slots, ToDiary } from "./Home.tsx";
import { PageLoading } from "./Loading.tsx";
import { FirstNeed } from "./NeedsYou.tsx";
import { Peek } from "./Peek.tsx";
import { proofOf } from "./Proof.tsx";
import { plural, Rows, titleLeft, trustOf } from "./Rows.tsx";
import type { Reading } from "./Rows.tsx";
import { MissingFromSearch } from "./SearchGap.tsx";
import { Timeline } from "./Timeline.tsx";
import { Tree } from "./Tree.tsx";
import { ConnectOffer, Welcome } from "./Welcome.tsx";
import { YearPages } from "./YearPages.tsx";

/** Every kind has the same path, so the hash decides which is the one shown. */
const ONE = { exact: true, includeHash: true, includeSearch: false };

/** The other kinds on the same shelf. Which one is open is in the address, so Back and a reload keep it. */
function KindTabs({ kinds, here }: { readonly kinds: Kinds; readonly here: string }) {
  const row = useCurrentInView(here, kinds.length);
  useGlide(row, "kinds", here);
  return (
    <nav ref={row} className="kind-tabs" data-tabs aria-label="Kinds on this shelf">
      {kinds.map(([type, { length }]) => (
        <Link key={type} to="/" hash={type} activeOptions={ONE}>
          {createElement(kindIcon(type), { size: 18, "aria-hidden": true })}
          {groupLabel(type)}{" "}
          <span className="count">
            <NumberFlow value={length} />
          </span>
        </Link>
      ))}
    </nav>
  );
}

const POINT_MS = 90;

/** The row whose page is shown beside the list. Moving across rows on the way to one doesn't open each of them. */
function usePointed() {
  const [pointed, setPointed] = useState<string>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const point = (noteId: string) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setPointed(noteId), POINT_MS);
  };
  return [pointed, point] as const;
}

/** What disagrees, if anything does. That much is left to check is no news. */
function trouble({ wrong, conflict }: ReturnType<typeof overviewOf>["counts"]) {
  if (wrong > 0) return plural(wrong, "value looks wrong", "values look wrong");
  if (conflict > 0) return `${plural(conflict, "note disagrees", "notes disagree")} with another`;
  return undefined;
}

/** A page one step in from Home, with the way back above its name. */
function Inside({
  title,
  about,
  peek = false,
  wide = false,
  children,
}: {
  readonly title: string;
  readonly about?: string | undefined;
  readonly peek?: boolean;
  /** The years need all the width there is. */
  readonly wide?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <section className="overview" data-peek={peek || undefined} data-wide={wide || undefined}>
      <Link to="/" className="back" data-back>
        <ArrowLeft size={16} weight="bold" aria-hidden />
        Home
      </Link>
      <header className="record-head">
        <h1>{title}</h1>
        {about && <p>{about}</p>}
      </header>
      {children}
    </section>
  );
}

/** Every item of one kind, with the page that proves the one pointed at beside it. */
function Kind({
  kinds,
  type,
  items,
  pointed,
  reading,
  notes,
  now,
}: {
  readonly kinds: Kinds;
  readonly type: string;
  readonly items: ReadonlyArray<Item>;
  readonly pointed: string | undefined;
  readonly reading: Reading;
  readonly notes: ReturnType<typeof parsedNotes>;
  readonly now: number;
}) {
  const { client, manifest, files } = useRecord();
  const wide = useMedia(WIDE);
  const byId = new Map(notes.map((note) => [note.id, note]));
  const shown =
    items.find((item) => item.noteId === pointed) ??
    (client &&
      items.find((item) => proofOf(client, files, item.noteId, byId.get(item.noteId)?.data ?? {}))) ??
    items[0];
  return (
    <Inside title={groupLabel(type)} about={trustOf(items)} peek={wide && shown !== undefined}>
      {kinds.length > 1 && <KindTabs kinds={kinds} here={type} />}
      {type === "Profile" && (
        <span className="group-action">
          <CheckProfiles />
        </span>
      )}
      <div className="record-list">
        <div className="group">
          <Rows items={items} reading={reading} />
        </div>
      </div>
      {wide && client && shown && reading.open === undefined && (
        <aside className="peek" aria-hidden inert>
          <Peek
            key={shown.noteId}
            client={client}
            manifest={manifest}
            files={files}
            notes={notes}
            item={shown}
            now={now}
          />
        </aside>
      )}
    </Inside>
  );
}

export function Overview() {
  const { client, manifest, status, schemaLoaded, proposals, files } = useRecord();
  const [now] = useState(Date.now);
  const [cameFrom] = useState(titleLeft);
  const [pointed, point] = usePointed();
  const { note: openNote, view } = useSearch({ strict: false });
  const phone = useMedia(PHONE);
  // Asked once, for the two parts of the page that go by it.
  const ai = useAi();
  // While a note is on its way the address is already the note's. This page stays the one it was until it goes.
  const asked = useLocation({ select: ({ pathname, hash: at }) => (pathname === "/" ? at : undefined) });
  const [hash, setHash] = useState(asked ?? "");
  if (asked !== undefined && asked !== hash) setHash(asked);
  const shownHash = useRef(hash);
  useEffect(() => {
    if (hash === shownHash.current) return;
    shownHash.current = hash;
    // A list opened from halfway down the page starts at its own top.
    scrollTo({ top: 0 });
  }, [hash]);
  if (!client)
    return status === "loading" ? (
      <PageLoading label="Loading your record" />
    ) : (
      <p className="empty">No record yet.</p>
    );
  const { items, counts } = overviewOf(client, manifest, now, proposals);
  // Not `items`: a record whose only note is being deleted has none, and is no less here.
  if (client.state.remote.size === 0 && status !== "live") return <PageLoading label="Loading your record" />;
  const notes = parsedNotes(client);
  const byId = new Map(notes.map((note) => [note.id, note]));
  const reading: Reading = {
    asks: Map.groupBy(questionsOf(client, manifest, now), (q) => q.about ?? q.noteId),
    fileFor: (noteId) => fileOfNote(client, files, noteId),
    scoreFor: (noteId) => scoreOf(byId.get(noteId)?.data),
    aboutFor: (noteId) => aboutOf(byId.get(noteId)?.data),
    cameFrom,
    beside: !phone,
    open: openNote,
    onPoint: point,
  };
  const shelf = shelvesOf(items).find(({ kinds }) => kinds.some(([type]) => type === hash));
  const kind = shelf?.kinds.find(([type]) => type === hash);
  const beside = (
    <Beside noteId={openNote} label={items.find(({ noteId }) => noteId === openNote)?.headline} />
  );
  if (shelf && kind)
    return (
      <>
        <Kind
          key={kind[0]}
          kinds={shelf.kinds}
          type={kind[0]}
          items={kind[1]}
          pointed={pointed}
          reading={reading}
          notes={notes}
          now={now}
        />
        {beside}
      </>
    );
  if (view === "folders")
    return (
      <Inside title="Folders">
        <Tree notes={notesOf(client)} files={files} />
        <Files files={files} />
      </Inside>
    );
  const years = yearsOf(items, (noteId) => byId.get(noteId)?.data, now);
  if (view === "timeline" && years)
    return (
      <>
        <Inside title="Timeline" wide>
          {phone ? <YearPages years={years} /> : <Timeline years={years} open={openNote} onPoint={point} />}
        </Inside>
        {beside}
      </>
    );
  // With the line down, a record whose only note is on its way out hasn't gone back to being new.
  if (items.length === 0 && status === "live")
    return (
      <>
        <section className="overview home">
          <FirstNeed />
          <Welcome />
        </section>
        {beside}
      </>
    );
  const off = status === "live" && schemaLoaded ? trouble(counts) : undefined;
  return (
    <>
      <section className="overview home">
        <h1 className="sr-only">Home</h1>
        {phone && <Brief items={items} notes={notes} now={now} ai={ai} />}
        <Ask />
        <Slips hands={atHand(items, notes, now)} />
        <FirstNeed />
        {off && (
          <p>
            <Link to="/today" className="warn">
              {off}
            </Link>
          </p>
        )}
        <MissingFromSearch online={status === "live"} />
        <Slots items={items} />
        <Shelves items={items} notes={notes} now={now} reading={{ ...reading, beside: false }} />
        <ConnectOffer ai={ai} />
        <OtherWays dated={years !== undefined} />
        {phone && <ToDiary />}
      </section>
      {beside}
    </>
  );
}
