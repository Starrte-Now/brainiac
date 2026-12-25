import type { SyncClient } from "@kipi/sync";
import { Dialog } from "@base-ui/react/dialog";
import { headline, parseNote } from "@kipi/core";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "@yusufceng1z/ding-react";
import { Command } from "cmdk";
import { motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

import { glance, scoreOf } from "../glance.ts";
import { SPRING } from "../motion.ts";
import { reopenChecklist, setLive } from "../onboarding.ts";
import { arriving, fileOf, notesOf, useRecord } from "../record.ts";
import { groupLabel, nameOf } from "../names.ts";
import { parsedNotes } from "../review.ts";
import { setTheme, useTheme } from "../theme.ts";
import { track } from "../usage.ts";
import { Proof, proofOf } from "./Proof.tsx";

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

const summaryOf = (raw: string, path: string) => {
  try {
    const { title, type, file } = parseNote(raw).data;
    return {
      file,
      title: typeof title === "string" ? title : path,
      type: typeof type === "string" ? type : "",
    };
  } catch {
    return { title: path, type: "" };
  }
};

export function noteTitle(client: SyncClient | undefined, noteId: string, notePath: string) {
  const working = client?.working(noteId);
  return working === undefined
    ? (notePath.split("/").at(-1) ?? notePath)
    : summaryOf(working, notePath).title;
}

function Row({
  value,
  selected,
  index,
  onSelect,
  children,
}: {
  readonly value: string;
  readonly selected: boolean;
  readonly index: number;
  readonly onSelect: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Command.Item value={value} onSelect={onSelect} style={{ "--i": Math.min(index, 10) }}>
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

/** What ⌘K lists: every note this tab holds, by title, then the pages. Mounted only while the palette is open. */
function Results({ close: shut }: { readonly close: () => void }) {
  const { client, files, manifest, status } = useRecord();
  const theme = useTheme();
  const navigate = useNavigate();
  const [value, setValue] = useState("");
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
      const summary = summaryOf(note.raw, note.path);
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
  const chosen = notes.find((note) => rowOf(note) === value);
  const shown = client && chosen && parsedNotes(client).find((note) => note.id === chosen.id);
  const page = shown && proofOf(client, files, shown.id, shown.data);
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
          const rows = [...notes.map(rowOf), ...PAGES.map((p) => p.label)];
          const results = rows.filter((row) => matches(row, search)).length;
          tried.current = { chars: search.length, results, opened: false };
        }}
      />
      <Command.List>
        <Command.Empty>
          {arriving(status) ? "Your record is still opening…" : "No note or page by that name."}
        </Command.Empty>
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
          <Proof proof={page} value={chosen.value} />
        </div>
      )}
      <footer className="palette-keys">
        <span>
          <kbd>↵</kbd> copies the value
        </span>
        <span>
          <kbd>⌘↵</kbd> opens the note
        </span>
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
