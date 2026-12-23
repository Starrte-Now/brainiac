import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Check } from "@phosphor-icons/react";
import { Link, useNavigate } from "@tanstack/react-router";
import { toast } from "@yusufceng1z/ding-react";
import { useDeferredValue, useEffect, useMemo, useState } from "react";

import { adding, hasLanded, justPicked, underway, useAdding, usePaused } from "../adding.ts";
import type { Adding } from "../adding.ts";
import { ask, errorOf, jsonPost } from "../ask.ts";
import { updateFile } from "../files.ts";
import { KIND_CHOICES, kindLabel, opensToAgents } from "../names.ts";
import { afterNoteChange, arriving, refresh, useRecord, useRecordVersion } from "../record.ts";
import { beginWalk, shelfOf } from "../shelf.ts";
import type { Shelved } from "../shelf.ts";
import { unlock, useUnlocked } from "../unlock.ts";
import { AddFile } from "./AddFile.tsx";
import { Clear } from "./Clear.tsx";
import { Say } from "./Say.tsx";
import { PickedThumb, Thumb } from "./Thumb.tsx";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Files on their way in: each its own sheet, so one that's slow or refused is seen for what it is. */
function Incoming({ list }: { readonly list: ReadonlyArray<Adding> }) {
  if (list.length === 0) return null;
  return (
    <ul className="shelf" aria-label="Being added">
      {list.map(({ id, file, state }) => {
        const part = state.kind === "sending" ? state.part : state.kind === "added" ? 1 : 0;
        return (
          <li key={id} className="shelved" data-state={state.kind}>
            <PickedThumb file={file} />
            <span className="shelved-name">{file.name}</span>
            <progress value={part} max={1} aria-label={`${file.name}: ${Math.round(part * 100)}% sent`} />
          </li>
        );
      })}
    </ul>
  );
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

interface Choosing {
  readonly chosen: ReadonlySet<string>;
  readonly toggle: (sha256: string) => void;
}

function FileSheet({
  shelved: { file, name, likely },
  choosing,
  kind,
  online,
  onSay,
}: {
  readonly shelved: Shelved;
  readonly choosing: Choosing | undefined;
  /** What it is, once someone has said so. */
  readonly kind: string | null;
  readonly online: boolean;
  readonly onSay?: (kind: string) => void;
}) {
  const { sha256 } = file;
  const picked = choosing?.chosen.has(sha256) ?? false;
  const body = (
    <>
      <span className="sheet-box">
        <Thumb file={file} />
        {choosing && <i className="pick">{picked && <Check size={16} weight="bold" aria-hidden />}</i>}
      </span>
      <span className="shelved-name">{name}</span>
    </>
  );
  return (
    <li className="shelved" data-chosen={picked || undefined}>
      {choosing ? (
        <button
          type="button"
          className="shelved-open"
          aria-pressed={picked}
          onClick={() => choosing.toggle(sha256)}
        >
          {body}
        </button>
      ) : (
        <Link to="/files/$fileId" params={{ fileId: sha256 }} className="shelved-open" onClick={beginWalk}>
          {body}
        </Link>
      )}
      {!choosing &&
        onSay &&
        (kind !== null ? (
          <span className="said-kind">
            <Check size={16} weight="bold" aria-hidden /> {kindLabel(kind)}
          </span>
        ) : likely && file.text !== "waiting" ? (
          <button
            type="button"
            disabled={!online}
            aria-label={`${name} is: ${kindLabel(likely)}`}
            onClick={() => onSay(likely)}
          >
            {kindLabel(likely)}?
          </button>
        ) : (
          <Link
            to="/files/$fileId"
            params={{ fileId: sha256 }}
            className="ask-kind"
            onClick={beginWalk}
            aria-label={`Say what ${name} is`}
          >
            What is it?
          </Link>
        ))}
    </li>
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
    <AlertDialog.Root open={open} onOpenChange={setOpen}>
      <AlertDialog.Trigger disabled={doomed.length === 0}>Delete</AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="palette-backdrop" />
        <AlertDialog.Popup className="dialog delete-dialog">
          <AlertDialog.Title>Delete {plural(doomed.length, "file")}?</AlertDialog.Title>
          <AlertDialog.Description>
            Their notes go too. You can restore them from Recently deleted for 30 days.
          </AlertDialog.Description>
          <div className="delete-dialog-actions">
            <AlertDialog.Close>Cancel</AlertDialog.Close>
            <button type="button" className="danger" onClick={remove}>
              Delete
            </button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

export function FilesPage() {
  const { client, files, filesLoaded, status } = useRecord();
  const online = status === "live";
  const list = useAdding();
  const paused = usePaused();
  const unlocked = useUnlocked();
  const version = useDeferredValue(useRecordVersion());
  const shelf = useMemo(
    () => shelfOf(client, files, (id) => justPicked(id) !== undefined),
    // oxlint-disable-next-line react-hooks/exhaustive-deps, react/exhaustive-deps, react/memo-dependencies -- `version` stands for the client's own changing state.
    [client, files, version],
  );
  // What was said here stays where it is with its answer on it, so the next sheet never slides under a finger.
  const [answers, setAnswers] = useState<ReadonlyMap<string, string>>(new Map());
  const [chosen, setChosen] = useState<ReadonlySet<string>>();
  const [problem, setProblem] = useState<string>();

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
  const pile = shelf.byName.filter(({ file }) => !file.confirmed || answers.has(file.sha256));
  const groups = shelf.groups
    .map((group) => ({ ...group, files: group.files.filter(({ file }) => !answers.has(file.sha256)) }))
    .filter((group) => group.files.length > 0);
  const left = pile.filter(({ file }) => !file.confirmed && !answers.has(file.sha256));
  const locked = shelf.all.some(
    ({ file }) => (file.class === "vault" || file.class === "unclassified") && !justPicked(file.sha256),
  );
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
    answer(file.sha256, kind);
    const saved = await updateFile(`/api/files/${file.sha256}/kind`, { kind });
    if (saved.kind === "ok") return;
    answer(file.sha256, undefined);
    toast.error(`${name}: ${errorOf(saved, "That didn't save.")}`);
  };
  const sayAll = async (kind: string) => {
    const mine = shelf.all.filter(({ file }) => chosen?.has(file.sha256));
    setChosen(undefined);
    const outcomes = await Promise.all(
      mine.map(async ({ file }) => {
        answer(file.sha256, kind);
        const saved = await ask(`/api/files/${file.sha256}/kind`, { ...jsonPost({ kind }), keepalive: true });
        if (saved.kind === "ok") return "saved";
        answer(file.sha256, undefined);
        return saved.kind === "refused" && "challenge" in saved ? "passkey" : "failed";
      }),
    );
    void refresh();
    const count = (which: string) => outcomes.filter((outcome) => outcome === which).length;
    if (count("saved") > 0) toast.success(`${plural(count("saved"), "file")}: ${kindLabel(kind)}`);
    if (count("passkey") > 0)
      toast.error(
        `${plural(count("passkey"), "file needs", "files need")} your passkey. Open each to say what it is.`,
      );
    if (count("failed") > 0) toast.error(`${plural(count("failed"), "file")} didn't save. Try again.`);
  };

  if (!filesLoaded && list.length === 0)
    return status === "offline" ? (
      <Clear title="Your files are online.">
        <Say>Go online to see them. They aren't kept on this device.</Say>
      </Clear>
    ) : (
      <Clear title="Opening your files" />
    );
  if (files.length === 0 && list.length === 0 && !arriving(status))
    return (
      <Clear title="No files yet." art="empty">
        <Say>Add as many as you like at once, or drop a whole folder here.</Say>
        <AddFile />
      </Clear>
    );

  const summary = busy
    ? paused
      ? "Waiting for your connection. Keep this page open, and the rest go on by themselves."
      : `${added} of ${list.length} added. You can look through them while the rest arrive.`
    : [
        added > 0 && `${plural(added, "file")} added${again > 0 ? `, ${again} of them already here` : ""}.`,
        left.length > 0
          ? `${left.length === 1 ? "One isn't" : `${left.length} aren't`} sorted yet.`
          : files.length > 0 && "Everything is sorted.",
      ]
        .filter(Boolean)
        .join(" ");
  const first = left[0] ?? shelf.all[0];

  return (
    <section className="files-page">
      <header className="record-head">
        <h1>Your files</h1>
        <AddFile label="Add more" />
        <p role="status">{summary}</p>
      </header>
      <div className="files-tools">
        {first && (
          <Link
            to="/files/$fileId"
            params={{ fileId: first.file.sha256 }}
            className="button"
            onClick={beginWalk}
          >
            Go through them
          </Link>
        )}
        {files.length > 1 && (
          <button
            type="button"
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
      <Failed list={failed} />
      <Incoming list={incoming} />
      {pile.length > 0 && (
        <section className="group" aria-labelledby="unsorted">
          <h2 id="unsorted">What are these?</h2>
          {pile.some(({ file }) => opensToAgents(file)) && (
            <p className="muted small">
              Once you say what one is, agents you let see sensitive notes can read it, unless Kipi finds
              something secret in it. A passport, an ID, a visa or a bank statement stays locked.
            </p>
          )}
          <ul className="shelf">
            {pile.map((shelved) => (
              <FileSheet
                key={shelved.file.sha256}
                shelved={shelved}
                choosing={choosing}
                kind={answers.get(shelved.file.sha256) ?? null}
                online={online}
                onSay={(kind) => void say(shelved, kind)}
              />
            ))}
          </ul>
        </section>
      )}
      {groups.map((group) => (
        <section key={group.kind} className="group" aria-label={group.label}>
          <h2>{group.label}</h2>
          <ul className="shelf">
            {group.files.map((shelved) => (
              <FileSheet
                key={shelved.file.sha256}
                shelved={shelved}
                choosing={choosing}
                kind={shelved.file.kind}
                online={online}
              />
            ))}
          </ul>
        </section>
      ))}
      {chosen && (
        <div className="choosing" role="toolbar" aria-label="Chosen files">
          <strong>{chosen.size === 0 ? "Press the ones you mean" : `${chosen.size} chosen`}</strong>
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
          <select
            aria-label="Say what the chosen files are"
            disabled={chosen.size === 0 || !online}
            value=""
            onChange={(event) => void sayAll(event.currentTarget.value)}
          >
            <option value="">They are…</option>
            {KIND_CHOICES.map(([kind, label]) => (
              <option key={kind} value={kind}>
                {label}
              </option>
            ))}
          </select>
          {online && chosen.size > 0 && (
            <DeleteChosen
              files={shelf.all.filter(({ file }) => chosen.has(file.sha256))}
              onDone={() => setChosen(undefined)}
            />
          )}
        </div>
      )}
    </section>
  );
}
