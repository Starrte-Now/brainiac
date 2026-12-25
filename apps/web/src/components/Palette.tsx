import type { SyncClient } from "@kipi/sync";
import { Dialog } from "@base-ui/react/dialog";
import { foldText, headline, placesIn, splitNote, str } from "@kipi/core";
import type { Fields } from "@kipi/core";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "@yusufceng1z/ding-react";
import { Command } from "cmdk";
import { motion } from "motion/react";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

import { ask, jsonPost } from "../ask.ts";
import { foundOf } from "../decode.ts";
import type { FileHit } from "../decode.ts";
import { glance, scoreOf } from "../glance.ts";
import { useLoad } from "../load.ts";
import { SPRING } from "../motion.ts";
import { reopenChecklist, setLive } from "../onboarding.ts";
import { arriving, fieldsIn, fileOf, notesOf, useRecord } from "../record.ts";
import { groupLabel, nameOf } from "../names.ts";
import { parsedNotes } from "../review.ts";
import { setTheme, useTheme } from "../theme.ts";
import { unlock, useUnlocked } from "../unlock.ts";
import { track } from "../usage.ts";
import { fileLabel } from "./Files.tsx";
import { pageOf, Proof, proofOf } from "./Proof.tsx";

const PAGES = [
  { to: "/", label: "Files" },
  { to: "/record", label: "Data" },
  { to: "/diary", label: "Diary" },
  { to: "/today", label: "Today" },
  { to: "/review", label: "Review" },
  { to: "/questions", label: "Questions" },
  { to: "/proposals", label: "Proposals" },
  { to: "/approvals", label: "Approvals" },
  { to: "/secrets", label: "Secrets" },
  { to: "/deleted", label: "Recently deleted" },
  { to: "/backup", label: "Backup" },
  { to: "/emails", label: "Emails" },
] as const satisfies ReadonlyArray<{ to: string; label: string }>;

const summaryOf = (data: Fields | undefined, path: string) => ({
  file: data?.["file"],
  title: str(data?.["title"]) ?? path,
  type: str(data?.["type"]) ?? "",
});

export function noteTitle(client: SyncClient | undefined, noteId: string, notePath: string) {
  const working = client?.working(noteId);
  return !client || working === undefined
    ? (notePath.split("/").at(-1) ?? notePath)
    : summaryOf(fieldsIn(client, noteId, working), notePath).title;
}

function Row({
  value,
  selected,
  index,
  onSelect,
  always,
  children,
}: {
  /** Found by what is inside it, which its own name may not say. */
  readonly always?: boolean;
  readonly value: string;
  readonly selected: boolean;
  readonly index: number;
  readonly onSelect: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Command.Item
      value={value}
      forceMount={always ?? false}
      onSelect={onSelect}
      style={{ "--i": Math.min(index, 10) }}
    >
      {selected && <motion.span layoutId="palette-hl" className="palette-hl" transition={SPRING} />}
      {children}
    </Command.Item>
  );
}

const matches = (value: string, search: string) => {
  const row = value.toLowerCase();
  return search
    .toLowerCase()
    .split(/\s+/)
    .every((word) => row.includes(word))
    ? 1
    : 0;
};

/** What a note's row is found by, and what tells the rows apart. */
const rowOf = ({ title, path, name }: { title: string; path: string; name?: string | null | undefined }) =>
  `${title} ${path} ${name ?? ""}`.trim();

const TYPING_MS = 180;
const SEARCHED_FROM = 2;
const NOTES_INSIDE = 8;

/** What someone has stopped typing: each letter on the way there isn't searched for. */
function useSettled(text: string): string {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), TYPING_MS);
    return () => clearTimeout(timer);
  }, [text]);
  return settled;
}

/** The line that says it, on the paper it's printed on. */
const Crop = ({ line }: { readonly line: Line }) => (
  <span className="crop">
    {line.before}
    <mark>{line.said}</mark>
    {line.after}
  </span>
);

type Line = FileHit["line"];

/** The line of a note's text that says something, or undefined where none does. */
function lineIn(body: string, asked: string): Line | undefined {
  const folded = foldText(body);
  const [place] = placesIn(folded, asked);
  if (place === undefined) return undefined;
  const [from = 0, to = 0] = [folded.from[place], folded.from[place + foldText(asked.trim()).text.length]];
  const end = body.indexOf("\n", to);
  return {
    before: body.slice(Math.max(body.lastIndexOf("\n", from - 1) + 1, from - 90), from).trimStart(),
    said: body.slice(from, to),
    after: body.slice(to, Math.min(end === -1 ? body.length : end, to + 90)).trimEnd(),
  };
}

/** What ⌘K lists: every note this tab holds, by title, then the pages. Mounted only while the palette is open. */
function Results({ close: shut }: { readonly close: () => void }) {
  const { client, files, manifest, status } = useRecord();
  const theme = useTheme();
  const navigate = useNavigate();
  const [value, setValue] = useState("");
  const [typed, setTyped] = useState("");
  const asked = useSettled(typed.trim());
  const searched = asked.length >= SEARCHED_FROM && status === "live" ? asked : undefined;
  const unlocked = useUnlocked();
  // What these say is searched only once a passkey opens them. Until then the list offers to.
  const locked = unlocked
    ? 0
    : files.filter((file) => file.class === "unclassified" && file.text === "searched").length;
  const answer = useLoad(
    searched === undefined ? undefined : `${searched}:${String(unlocked)}`,
    (signal) => ask("/api/files/find", { ...jsonPost({ text: searched }), signal }, foundOf),
    // The last answer stays until the next one is here, so the list doesn't empty on every letter.
    searched === undefined ? undefined : "found",
  );
  // How the search went once it closes, for usage events: how much was typed and whether it led anywhere.
  const tried = useRef({ chars: 0, results: 0, opened: false });
  useEffect(
    () => () => {
      if (tried.current.chars > 0) track("find", tried.current);
    },
    [],
  );
  const close = () => {
    tried.current = { ...tried.current, opened: true };
    shut();
  };
  // Read once per opening: the palette is short-lived, and parsing every note on each key press is wasted work.
  const notes = useMemo(() => {
    const read = new Map(parsedNotes(client).map((note) => [note.id, note]));
    return notesOf(client).map((note) => {
      const summary = summaryOf(note.data, note.path);
      const file = fileOf(files, note.path, summary.file);
      const name = file?.name;
      const known = read.get(note.id);
      return {
        ...note,
        ...summary,
        title: nameOf(summary.title, file),
        name,
        value: known && (glance(headline(known, manifest)).value ?? scoreOf(known.data)),
      };
    });
  }, [client, files, manifest]);
  const looked = useDeferredValue(typed.trim());
  const inside = useMemo(
    () =>
      looked.length < SEARCHED_FROM
        ? []
        : notes
            .filter((note) => matches(rowOf(note), looked) === 0)
            .flatMap((note) => {
              const line = lineIn(splitNote(note.raw).body, looked);
              return line ? [{ note, line }] : [];
            })
            .slice(0, NOTES_INSIDE),
    [notes, looked],
  );
  const hits =
    searched !== undefined && answer?.kind === "ok"
      ? answer.value.found.flatMap((hit) => {
          const file = files.find(({ sha256 }) => sha256 === hit.sha256);
          return file ? [{ hit, file, row: `inside ${hit.sha256} ${hit.page}` }] : [];
        })
      : [];
  const picked = hits.find(({ row }) => row === value);
  const chosen = notes.find((note) => rowOf(note) === value);
  const shown = client && chosen && parsedNotes(client).find((note) => note.id === chosen.id);
  const cited = shown && proofOf(client, files, shown.id, shown.data);
  const page = picked ? pageOf(picked.file, picked.hit.page) : cited;
  return (
    <Command
      label="Find anything"
      data-page={page !== undefined || undefined}
      loop
      value={value}
      onValueChange={setValue}
      filter={matches}
      onKeyDown={(event) => {
        // Enter copies a value, ready to paste into a form. With ⌘ held, or on a row with no value, it opens.
        if (event.key !== "Enter" || event.metaKey || event.ctrlKey) return;
        const copied = notes.find((note) => rowOf(note) === value)?.value;
        if (copied === undefined) return;
        event.preventDefault();
        void navigator.clipboard.writeText(copied).then(
          () => toast.success(`Copied ${copied}`),
          () => toast.error("This browser didn't let Kipi copy it."),
        );
        close();
      }}
    >
      <Command.Input
        placeholder="Find anything"
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- the palette opens on a key press to be typed into.
        autoFocus
        onValueChange={(search) => {
          setTyped(search);
          const rows = [...notes.map(rowOf), ...PAGES.map((p) => p.label)];
          const results = rows.filter((row) => matches(row, search)).length;
          tried.current = { chars: search.length, results, opened: false };
        }}
      />
      <Command.List>
        {hits.length + inside.length === 0 && (
          <Command.Empty>
            {arriving(status) ? "Your record is still opening…" : "Nothing says that, by name or inside."}
          </Command.Empty>
        )}
        <Command.Group heading="Notes">
          {notes.map((note, index) => {
            const rowValue = rowOf(note);
            return (
              <Row
                key={note.id}
                value={rowValue}
                index={index}
                selected={value === rowValue}
                onSelect={() => {
                  close();
                  void navigate({ to: "/n/$noteId", params: { noteId: note.id } });
                }}
              >
                <span className="n">
                  {note.title}
                  <small>
                    {note.name && note.name !== note.title ? note.name : groupLabel(note.type) || note.path}
                  </small>
                </span>
                {note.value !== undefined && <span className="v">{note.value}</span>}
              </Row>
            );
          })}
        </Command.Group>
        {hits.length + inside.length > 0 && (
          <Command.Group heading="Inside your files and notes" forceMount>
            {hits.map(({ hit, file, row }, index) => (
              <Row
                key={row}
                value={row}
                always
                index={index}
                selected={value === row}
                onSelect={() => {
                  close();
                  void navigate({
                    to: "/files/$fileId",
                    params: { fileId: file.sha256 },
                    state: { asked: { text: asked, page: hit.page } },
                  });
                }}
              >
                <Crop line={hit.line} />
                <span className="n">
                  {fileLabel(file)}
                  <small>Page {hit.page}</small>
                </span>
              </Row>
            ))}
            {inside.map(({ note, line }, index) => (
              <Row
                key={note.id}
                value={`inside ${note.id}`}
                always
                index={hits.length + index}
                selected={value === `inside ${note.id}`}
                onSelect={() => {
                  close();
                  void navigate({ to: "/n/$noteId", params: { noteId: note.id } });
                }}
              >
                <Crop line={line} />
                <span className="n">
                  {note.title}
                  <small>{groupLabel(note.type) || note.path}</small>
                </span>
              </Row>
            ))}
          </Command.Group>
        )}
        {searched !== undefined && locked > 0 && (
          <Command.Group forceMount>
            <Row
              value="inside private"
              always
              index={hits.length + inside.length}
              selected={value === "inside private"}
              onSelect={() =>
                void unlock().catch((cause: unknown) =>
                  toast.error(cause instanceof Error ? cause.message : "The passkey check failed."),
                )
              }
            >
              <span className="n">
                {locked === 1 ? "Search 1 private file too" : `Search ${locked} private files too`}
                <small>With your passkey</small>
              </span>
            </Row>
          </Command.Group>
        )}
        <Command.Group heading="Pages">
          {PAGES.map((page, index) => (
            <Row
              key={page.to}
              value={page.label}
              index={notes.length + index}
              selected={value === page.label}
              onSelect={() => {
                close();
                void navigate({ to: page.to });
              }}
            >
              <span>{page.label}</span>
            </Row>
          ))}
          <Row
            value="Take the tour"
            index={notes.length + PAGES.length}
            selected={value === "Take the tour"}
            onSelect={() => {
              close();
              void navigate({ to: "/record" }).then(() => setLive({ tour: "intro", offered: true }));
            }}
          >
            <span>Take the tour</span>
          </Row>
          <Row
            value="Getting started"
            index={notes.length + PAGES.length + 1}
            selected={value === "Getting started"}
            onSelect={() => {
              close();
              reopenChecklist();
              void navigate({ to: "/record" }).then(() =>
                document.querySelector('[data-tour="checklist"]')?.scrollIntoView({ block: "nearest" }),
              );
            }}
          >
            <span>Getting started</span>
          </Row>
          <Row
            value="Switch background black cream white dark light theme"
            index={notes.length + PAGES.length + 2}
            selected={value === "Switch background black cream white dark light theme"}
            onSelect={() => setTheme(theme === "white" ? "black" : "white")}
          >
            <span>{theme === "white" ? "Use the black background" : "Use the cream background"}</span>
          </Row>
          <Row
            value="Account"
            index={notes.length + PAGES.length + 2}
            selected={value === "Account"}
            onSelect={() => {
              close();
              location.assign("/account");
            }}
          >
            <span>Account</span>
          </Row>
        </Command.Group>
      </Command.List>
      {page && (
        <div className="palette-page" aria-hidden>
          <Proof proof={page} value={picked?.hit.line.said ?? chosen?.value} />
        </div>
      )}
      <footer className="palette-keys">
        {value === "inside private" ? null : value.startsWith("inside ") ? (
          <span>
            <kbd>↵</kbd> opens it there
          </span>
        ) : (
          <>
            <span>
              <kbd>↵</kbd> copies the value
            </span>
            <span>
              <kbd>⌘↵</kbd> opens the note
            </span>
          </>
        )}
        <span>
          <kbd>esc</kbd> closes
        </span>
      </footer>
    </Command>
  );
}

export function Palette({
  open,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="palette-backdrop" />
        <Dialog.Popup className="palette" aria-label="Find anything">
          <Results close={() => onOpenChange(false)} />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
