import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@ui-sdk/react/alert-dialog";
import { Link, useNavigate } from "@tanstack/react-router";
import { toast } from "../toast.tsx";
import NumberFlow from "@number-flow/react";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";

import { adding, hasLanded, justPicked, underway, useAdding, usePaused } from "../adding.ts";
import type { Adding } from "../adding.ts";
import { ask, errorOf, jsonPost } from "../ask.ts";
import { updateFile } from "../files.ts";
import {
  forgetHanded,
  handedFiles,
  handedKind,
  handOver,
  openedUnseen,
  readable,
  takeBack,
  useHanded,
} from "../handed.ts";
import { KIND_CHOICES, kindLabel, opensToAgents } from "../names.ts";
import type { GatherBy } from "../piles.ts";
import { afterNoteChange, arriving, notesOf, refresh, useRecord, useRecordVersion } from "../record.ts";
import { beginWalk, shelfOf } from "../shelf.ts";
import type { Shelved } from "../shelf.ts";
import { unlock, useUnlocked } from "../unlock.ts";
import { AddFile } from "./AddFile.tsx";
import { Bar } from "./Bar.tsx";
import { Clear } from "./Clear.tsx";
import { PageLoading } from "./Loading.tsx";
import { FileSheet } from "./FileSheet.tsx";
import type { Point } from "./FileSheet.tsx";
import { HandOver } from "./HandOver.tsx";
import { NeedsYou, useNeed } from "./NeedsYou.tsx";
import { Checklist } from "./Onboarding.tsx";
import { Piles } from "./Piles.tsx";
import { Say } from "./Say.tsx";
import { PickedThumb } from "./Thumb.tsx";
import { Pick } from "./Pick.tsx";
import { BASE, PANEL } from "../motion.ts";
import { Unfold } from "./Unfold.tsx";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Files on their way in: each its own sheet, so one that's slow or refused is seen for what it is. */
function Incoming({ list }: { readonly list: ReadonlyArray<Adding> }) {
  return list.map(({ id, file, state }) => {
    const part = state.kind === "sending" ? state.part : state.kind === "added" ? 1 : 0;
    return (
      <li key={id} className="shelved" data-state={state.kind}>
        <PickedThumb file={file} />
        <span className="shelved-name">{file.name}</span>
        <Bar value={part} max={1} label={file.name} />
      </li>
    );
  });
}

const NAMED = 4;
const listed = (names: ReadonlyArray<string>) =>
  names.length > NAMED + 1
    ? `${names.slice(0, NAMED).join(", ")} and ${names.length - NAMED} more`
    : names.join(", ");

/** What wasn't added, each reason said once however many files it stopped. */
function Failed({ list }: { readonly list: ReadonlyArray<Adding> }) {
  const failures = list.flatMap(({ id, file, state }) =>
    state.kind === "failed" ? [{ id, name: file.name, why: state.why, retry: state.retry }] : [],
  );
  if (failures.length === 0) return null;
  const reasons = Map.groupBy(failures, ({ why }) => why);
  return (
    <section className="not-added" aria-labelledby="not-added">
      <h2 id="not-added">
        {failures.length === 1 ? "One wasn't added" : `${failures.length} weren't added`}
      </h2>
      <ul>
        {[...reasons].map(([why, group]) => {
          const names = listed(group.map(({ name }) => name));
          const ids = group.map(({ id }) => id);
          return (
            <li key={why}>
              <p>
                <strong>{names}</strong>
                <span>{why}</span>
              </p>
              <div>
                {group.some(({ retry }) => retry) && (
                  <button type="button" aria-label={`Try again: ${names}`} onClick={() => adding.retry(ids)}>
                    Try again
                  </button>
                )}
                <button
                  type="button"
                  className="ghost"
                  aria-label={`Put away: ${names}`}
                  onClick={() => adding.dismiss(ids)}
                >
                  Put away
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function DeleteChosen({
  files,
  onDone,
}: {
  readonly files: ReadonlyArray<Shelved>;
  readonly onDone: () => void;
}) {
  const { client } = useRecord();
  const navigate = useNavigate();
  const doomed = files.flatMap(({ noteId }) => (noteId === undefined ? [] : [noteId]));
  const [open, setOpen] = useState(false);
  const remove = () => {
    setOpen(false);
    onDone();
    if (!client) return;
    let gone = 0;
    for (const id of doomed) {
      const rev = client.state.remote.get(id)?.rev;
      if (rev === undefined) continue;
      client.delete(id, rev);
      afterNoteChange(client, id, "delete", () => {
        if (++gone !== doomed.length) return;
        toast.success(`Deleted ${plural(gone, "file")}`, {
          duration: 6000,
          action: { label: "Recently deleted", onClick: () => void navigate({ to: "/deleted" }) },
        });
      });
    }
  };
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger disabled={doomed.length === 0}>Delete</AlertDialogTrigger>
      <AlertDialogBackdrop className="palette-backdrop" />
      <AlertDialogContent className="dialog delete-dialog">
        <AlertDialogTitle>Delete {plural(doomed.length, "file")}?</AlertDialogTitle>
        <AlertDialogDescription>
          Their notes go too. You can restore them from Recently deleted for 30 days.
        </AlertDialogDescription>
        <div className="delete-dialog-actions">
          <AlertDialogClose>Cancel</AlertDialogClose>
          <button type="button" className="danger" onClick={remove}>
            Delete
          </button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** One press takes the likely answer. The next sheet slides into its place, so a second press at once is ignored. */
const SETTLE_MS = 350;

function Guess({
  shelved: { file, name, likely },
  online,
  onSay,
}: {
  readonly shelved: Shelved;
  readonly online: boolean;
  readonly onSay: (kind: string) => void;
}) {
  if (likely && file.text !== "waiting")
    return (
      <button
        type="button"
        disabled={!online}
        aria-label={`${name} is: ${kindLabel(likely)}`}
        onClick={() => onSay(likely)}
      >
        {kindLabel(likely)}?
      </button>
    );
  return (
    <Link
      to="/files/$fileId"
      params={{ fileId: file.sha256 }}
      className="ask-kind"
      onClick={beginWalk}
      aria-label={`Say what ${name} is`}
    >
      What is it?
    </Link>
  );
}

/** The pile under a point, seen through the page being carried. "Everything else" is no answer to what a page is. */
const pileAt = ({ x, y }: Point) =>
  document
    .elementsFromPoint(x, y)
    .map((element) => element.closest<HTMLElement>("[data-pile]")?.dataset["pile"])
    .find((key) => key !== undefined && key !== "other");

/** What just arrived, then everything kept, in piles of its own pages. */
export function FilesPage() {
  const { client, files, filesLoaded, status } = useRecord();
  const online = status === "live";
  const list = useAdding();
  const paused = usePaused();
  const unlocked = useUnlocked();
  const handed = useHanded();
  const version = useDeferredValue(useRecordVersion());
  const shelf = useMemo(
    () => shelfOf(client, files, (id) => justPicked(id) !== undefined),
    // oxlint-disable-next-line react-hooks/exhaustive-deps, react/exhaustive-deps, react/memo-dependencies -- `version` stands for the client's own changing state.
    [client, files, version],
  );
  // What was just said counts at once, and goes back if it didn't save.
  const [answers, setAnswers] = useState<ReadonlyMap<string, string>>(new Map());
  const [chosen, setChosen] = useState<ReadonlySet<string>>();
  const [problem, setProblem] = useState<string>();
  // Held as they were when the panel opened: once handed over they no longer count as waiting.
  const [handing, setHanding] = useState<{ readonly files: ReadonlyArray<Shelved>; readonly kept: number }>();
  const [by, setBy] = useState<GatherBy>("kind");
  const [over, setOver] = useState<string>();
  const answered = useRef(0);

  useEffect(
    () => () => {
      // Once someone has seen what was added, coming back is about the files, not about the adding.
      if (underway(adding.list())) return;
      adding.dismiss(
        adding
          .list()
          .filter(({ state }) => state.kind === "added")
          .map(({ id }) => id),
      );
    },
    [],
  );

  const here = new Set(files.map(({ sha256 }) => sha256));
  const failed = list.filter(({ state }) => state.kind === "failed");
  const incoming = list.filter(
    ({ state }) =>
      state.kind !== "failed" &&
      !(state.kind === "added" && (here.has(state.sha256) || hasLanded(state.sha256))),
  );
  const busy = underway(list);
  const again = list.filter(({ state }) => state.kind === "added" && state.again).length;
  const added = list.filter(({ state }) => state.kind === "added").length;
  const withAgent = handedFiles(shelf.byName, handed);
  const waiting = new Set(withAgent.waiting.map(({ file }) => file.sha256));
  const left = shelf.byName.filter(
    (shelved) =>
      (!shelved.file.confirmed || openedUnseen(shelved)) &&
      !answers.has(shelved.file.sha256) &&
      !waiting.has(shelved.file.sha256),
  );
  const open = left.filter(openedUnseen).length;
  const asked = new Set(left.map(({ file }) => file.sha256));
  const sorted = shelf.byName
    .filter(({ file }) => !asked.has(file.sha256) && !waiting.has(file.sha256))
    .map((shelved) =>
      shelved.file.confirmed
        ? shelved
        : { ...shelved, kind: answers.get(shelved.file.sha256) ?? shelved.kind },
    );
  const legible = left.filter(readable);
  const locked = shelf.all.some(
    ({ file }) => (file.class === "vault" || file.class === "unclassified") && !justPicked(file.sha256),
  );
  const arrived = left.length + incoming.length + withAgent.waiting.length > 0;
  const need = useNeed(arrived);
  const choosing = chosen && {
    chosen,
    toggle: (sha256: string) => {
      const next = new Set(chosen);
      if (!next.delete(sha256)) next.add(sha256);
      setChosen(next);
    },
  };

  const answer = (sha256: string, kind: string | undefined) =>
    setAnswers((before) => {
      const next = new Map(before);
      if (kind === undefined) next.delete(sha256);
      else next.set(sha256, kind);
      return next;
    });
  const say = async ({ file, name }: Shelved, kind: string) => {
    if (Date.now() - answered.current < SETTLE_MS) return;
    answered.current = Date.now();
    answer(file.sha256, kind);
    const saved = await updateFile(`/api/files/${file.sha256}/kind`, { kind });
    if (saved.kind === "ok") return;
    answer(file.sha256, undefined);
    toast.error(`${name}: ${errorOf(saved, "That didn't save.")}`);
  };
  /** Says what several are, and gives back the ones that saved. */
  const sayAll = async (mine: ReadonlyArray<Shelved>, kindOf: (shelved: Shelved) => string) => {
    const outcomes = await Promise.all(
      mine.map(async (shelved) => {
        const { sha256 } = shelved.file;
        const kind = kindOf(shelved);
        answer(sha256, kind);
        const saved = await ask(`/api/files/${sha256}/kind`, { ...jsonPost({ kind }), keepalive: true });
        if (saved.kind === "ok") return { sha256, how: "saved" as const };
        answer(sha256, undefined);
        return {
          sha256,
          how: saved.kind === "refused" && "challenge" in saved ? ("passkey" as const) : ("failed" as const),
        };
      }),
    );
    void refresh();
    const count = (which: string) => outcomes.filter(({ how }) => how === which).length;
    if (count("passkey") > 0)
      toast.error(
        `${plural(count("passkey"), "file needs", "files need")} your passkey. Open each to say what it is.`,
      );
    if (count("failed") > 0) toast.error(`${plural(count("failed"), "file")} didn't save. Try again.`);
    return outcomes.filter(({ how }) => how === "saved").map(({ sha256 }) => sha256);
  };
  const sayChosen = async (kind: string) => {
    const mine = shelf.all.filter(({ file }) => chosen?.has(file.sha256));
    setChosen(undefined);
    const saved = await sayAll(mine, () => kind);
    if (saved.length > 0) toast.success(`${plural(saved.length, "file")}: ${kindLabel(kind)}`);
  };
  const hand = async (mine: ReadonlyArray<Shelved>) => {
    const all = mine.map(({ file }) => file.sha256);
    // At once, so no page passes through a pile on its way to the agent.
    handOver(all);
    const unsaid = mine.filter(({ file }) => !file.confirmed);
    const saved = new Set(await sayAll(unsaid, handedKind));
    takeBack(unsaid.flatMap(({ file: { sha256 } }) => (saved.has(sha256) ? [] : [sha256])));
  };

  if (!filesLoaded && list.length === 0)
    return status === "offline" ? (
      <Clear title="Your files are online.">
        <Say>Go online to see them. They aren't kept on this device.</Say>
      </Clear>
    ) : (
      <PageLoading label="Opening your files" />
    );
  if (files.length === 0 && list.length === 0 && !arriving(status))
    return notesOf(client).length === 0 ? (
      <section className="files-page">
        <NeedsYou need={need} here="files" />
        <Clear title="Start with your files.">
          <Say>
            Drop a folder here, or add as many as you like at once. Then your Claude can put them away.
          </Say>
          <AddFile />
          <Checklist items={[]} files={0} quiet />
        </Clear>
      </section>
    ) : (
      <section className="files-page">
        <NeedsYou need={need} here="files" />
        <Clear title="No files yet." art="empty">
          <Say>Add as many as you like at once, or drop a whole folder here.</Say>
          <AddFile />
        </Clear>
      </section>
    );

  const said = busy
    ? paused
      ? "Waiting for your connection. Keep this page open, and the rest go on by themselves."
      : `${added} of ${list.length} added. You can look through them while the rest arrive.`
    : added > 0
      ? `${plural(added, "file")} added${again > 0 ? `, ${again} of them already here` : ""}.`
      : "";
  const first = left[0] ?? shelf.all[0];
  const groups = [
    ...(left.length > 0 ? [{ kind: "unsorted", label: "Just arrived", files: left }] : []),
    ...shelf.groups,
  ];

  return (
    <LayoutGroup>
      <section className="files-page">
        <header className="record-head">
          <h1>Your files</h1>
          <AddFile label="Add files" />
          <p role="status">{said}</p>
        </header>
        <Failed list={failed} />
        <NeedsYou need={need} here="files" />
        {!chosen && arrived && (
          <section className="tray" aria-labelledby="arrived">
            <header>
              <h2 id="arrived" data-needed={(!need && left.length > 0) || undefined}>
                {left.length > 0 || incoming.length > 0 ? "Just arrived" : "With your agent"}
              </h2>
              {legible.length > 0 && !handing && !busy && online && (
                <button
                  type="button"
                  className="primary"
                  onClick={() => setHanding({ files: legible, kept: left.length - legible.length })}
                >
                  {legible.length === 1 ? "Give it to Claude" : "Give them to Claude"}
                </button>
              )}
            </header>
            {withAgent.waiting.length > 0 && (
              <p role="status">
                Your agent has {withAgent.waiting.length === 1 ? "one" : withAgent.waiting.length} of these.
                Each leaves here once it's put away.
              </p>
            )}
            {open > 0 && (
              <p>
                Your agents can already read {open === 1 ? "one" : open} of these, because you let them read
                what your laptop adds.
              </p>
            )}
            <Unfold open={handing !== undefined}>
              {handing && (
                <HandOver
                  files={handing.files}
                  kept={handing.kept}
                  onHand={(mine) => void hand(mine)}
                  onClose={() => setHanding(undefined)}
                />
              )}
            </Unfold>
            <ul className="shelf">
              <Incoming list={incoming} />
              {left.map((shelved) => (
                <FileSheet
                  key={shelved.file.sha256}
                  shelved={shelved}
                  {...(online &&
                    by === "kind" && {
                      onCarry: (at: Point, dropped: boolean) => {
                        const kind = pileAt(at);
                        setOver(dropped ? undefined : kind);
                        if (dropped && kind !== undefined) void say(shelved, kind);
                      },
                    })}
                >
                  {!shelved.file.confirmed && (
                    <Guess shelved={shelved} online={online} onSay={(kind) => void say(shelved, kind)} />
                  )}
                </FileSheet>
              ))}
              {withAgent.waiting.map((shelved) => (
                <FileSheet key={shelved.file.sha256} shelved={shelved} />
              ))}
            </ul>
            {left.some(({ file }) => opensToAgents(file)) && (
              <p className="muted small">
                Once you say what one is, agents you let see sensitive notes can read it, unless Kipi finds
                something secret in it. A passport, an ID, a visa or a bank statement stays locked.
              </p>
            )}
          </section>
        )}
        {withAgent.away.length > 0 && !chosen && (
          <p className="put-away" role="status">
            {plural(withAgent.away.length, "file")} put away.
            <button type="button" className="ghost" onClick={forgetHanded}>
              OK
            </button>
          </p>
        )}
        <div className="files-tools">
          {first && (
            <Link to="/files/$fileId" params={{ fileId: first.file.sha256 }} onClick={beginWalk}>
              Go through them
            </Link>
          )}
          {files.length > 1 && (
            <button
              type="button"
              className="ghost"
              aria-pressed={chosen !== undefined}
              onClick={() => setChosen(chosen ? undefined : new Set())}
            >
              {chosen ? "Stop choosing" : "Choose several"}
            </button>
          )}
          {locked && !unlocked && online && (
            <button
              type="button"
              className="ghost"
              onClick={() =>
                void unlock().then(
                  () => setProblem(undefined),
                  (cause: unknown) =>
                    setProblem(cause instanceof Error ? cause.message : "The passkey check failed."),
                )
              }
            >
              Show private ones
            </button>
          )}
          {problem && <p role="alert">{problem}</p>}
        </div>
        {chosen ? (
          groups.map((group) => (
            <section key={group.kind} className="group" aria-label={group.label}>
              <h2>{group.label}</h2>
              <ul className="shelf">
                {group.files.map((shelved) => (
                  <FileSheet
                    key={shelved.file.sha256}
                    shelved={shelved}
                    choosing={choosing}
                    travels={false}
                  />
                ))}
              </ul>
            </section>
          ))
        ) : (
          <Piles files={sorted} client={client} by={by} over={over} onGather={setBy} />
        )}
        <AnimatePresence initial={false}>
          {chosen && (
            <motion.div
              className="choosing"
              role="toolbar"
              aria-label="Chosen files"
              initial={{ opacity: 0, y: 24 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 24, transition: BASE }}
              transition={PANEL}
            >
              <strong>
                {chosen.size === 0 ? (
                  "Press the ones you mean"
                ) : (
                  <>
                    <NumberFlow value={chosen.size} /> chosen
                  </>
                )}
              </strong>
              <button
                type="button"
                className="ghost"
                onClick={() =>
                  setChosen(
                    chosen.size === shelf.all.length
                      ? new Set()
                      : new Set(shelf.all.map(({ file }) => file.sha256)),
                  )
                }
              >
                {chosen.size === shelf.all.length ? "None" : "All"}
              </button>
              <Pick
                label="Say what the chosen files are"
                disabled={chosen.size === 0 || !online}
                value=""
                empty="They are…"
                options={KIND_CHOICES.map(([value, label]) => ({ value, label }))}
                onPick={(kind) => void sayChosen(kind)}
              />
              {online && chosen.size > 0 && (
                <DeleteChosen
                  files={shelf.all.filter(({ file }) => chosen.has(file.sha256))}
                  onDone={() => setChosen(undefined)}
                />
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </section>
    </LayoutGroup>
  );
}
