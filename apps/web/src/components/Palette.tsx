import type { SyncClient } from "@kipi/sync";
import { Dialog } from "@base-ui/react/dialog";
import { parseNote } from "@kipi/core";
import {
  Compass,
  EnvelopeSimple,
  Fingerprint,
  House,
  ListChecks,
  Key,
  Question,
  SealCheck,
  Trash,
  Tray,
  UserCircle,
} from "@phosphor-icons/react";
import type { Icon } from "@phosphor-icons/react";
import { useNavigate } from "@tanstack/react-router";
import { Command } from "cmdk";
import { motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

import { typeIcon } from "../icons.ts";
import { SPRING } from "../motion.ts";
import { save, setLive } from "../onboarding.ts";
import { fileOf, notesOf, useRecord } from "../record.ts";
import { track } from "../usage.ts";

const PAGES = [
  { to: "/", label: "Overview", icon: House },
  { to: "/review", label: "Review", icon: SealCheck },
  { to: "/questions", label: "Questions", icon: Question },
  { to: "/proposals", label: "Proposals", icon: Tray },
  { to: "/approvals", label: "Approvals", icon: Fingerprint },
  { to: "/secrets", label: "Secrets", icon: Key },
  { to: "/deleted", label: "Recently deleted", icon: Trash },
  { to: "/emails", label: "Emails", icon: EnvelopeSimple },
] as const satisfies ReadonlyArray<{ to: string; label: string; icon: Icon }>;

/** A note's title and type, from its front-matter; the path stands in when it can't be read. */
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

/** A note's title as this tab holds it, for a link that names it; its filename until the note is here. */
export function noteTitle(client: SyncClient | undefined, noteId: string, notePath: string) {
  const working = client?.working(noteId);
  return working === undefined
    ? (notePath.split("/").at(-1) ?? notePath)
    : summaryOf(working, notePath).title;
}

/** One row; the highlight is a single shared shape that glides to whichever row is selected. */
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

/** A row matches when every word typed appears in it, so "ielts" lists the IELTS notes and nothing else. */
const matches = (value: string, search: string) => {
  const row = value.toLowerCase();
  return search
    .toLowerCase()
    .split(/\s+/)
    .every((word) => row.includes(word))
    ? 1
    : 0;
};

/** What ⌘K lists: every note this tab holds, by title, then the pages. Mounted only while the palette is open. */
function Results({ close: shut }: { readonly close: () => void }) {
  const { client, files } = useRecord();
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
  const notes = useMemo(
    () =>
      notesOf(client).map((note) => {
        const summary = summaryOf(note.raw, note.path);
        const name = fileOf(files, note.path, summary.file)?.name;
        return { ...note, ...summary, name };
      }),
    [client, files],
  );
  return (
    <Command label="Go to" loop value={value} onValueChange={setValue} filter={matches}>
      <Command.Input
        placeholder="Go to a note or page"
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- the palette opens on a key press to be typed into.
        autoFocus
        onValueChange={(search) => {
          const rows = [
            ...notes.map((n) => `${n.title} ${n.path} ${n.name ?? ""}`),
            ...PAGES.map((p) => p.label),
          ];
          const results = rows.filter((row) => matches(row, search)).length;
          tried.current = { chars: search.length, results, opened: false };
        }}
      />
      <Command.List>
        <Command.Empty>No note or page by that name.</Command.Empty>
        {/* Notes first: the bar already shows the main pages, and the palette is named for notes. */}
        <Command.Group heading="Notes">
          {notes.map((note, index) => {
            const NoteIcon = typeIcon(note.type);
            const rowValue = `${note.title} ${note.path} ${note.name ?? ""}`.trim();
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
                <NoteIcon size={15} weight="duotone" />
                <span>{note.title}</span>
                <span className="path" title={note.path}>
                  {note.name && note.name !== note.title ? note.name : note.path}
                </span>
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
              <page.icon size={15} />
              <span>{page.label}</span>
            </Row>
          ))}
          <Row
            value="Take the tour"
            index={notes.length + PAGES.length}
            selected={value === "Take the tour"}
            onSelect={() => {
              close();
              void navigate({ to: "/" }).then(() => setLive({ tour: "intro", offered: true }));
            }}
          >
            <Compass size={15} />
            <span>Take the tour</span>
          </Row>
          <Row
            value="Getting started"
            index={notes.length + PAGES.length + 1}
            selected={value === "Getting started"}
            onSelect={() => {
              close();
              // Settling the tour too keeps an established record's first-visit check from putting it away again.
              save((s) => ({ ...s, hidden: false, dismissed: false, tour: s.tour ?? "skipped" }));
              // On a long overview it comes back above the fold, so bring it into view.
              void navigate({ to: "/" }).then(() =>
                document.querySelector('[data-tour="checklist"]')?.scrollIntoView({ block: "nearest" }),
              );
            }}
          >
            <ListChecks size={15} />
            <span>Getting started</span>
          </Row>
          {/* The account page is the Worker's own, outside the app's router. */}
          <Row
            value="Account"
            index={notes.length + PAGES.length + 2}
            selected={value === "Account"}
            onSelect={() => {
              close();
              location.assign("/account");
            }}
          >
            <UserCircle size={15} />
            <span>Account</span>
          </Row>
        </Command.Group>
      </Command.List>
      <footer className="palette-keys">
        <span>
          <kbd>↑↓</kbd> move
        </span>
        <span>
          <kbd>↵</kbd> open
        </span>
        <span>
          <kbd>esc</kbd> close
        </span>
      </footer>
    </Command>
  );
}

/** ⌘K: jump to any note by title, or to a page. Titles come from this tab's copy, so it works offline. */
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
        <Dialog.Popup className="palette" aria-label="Go to">
          <Results close={() => onOpenChange(false)} />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
