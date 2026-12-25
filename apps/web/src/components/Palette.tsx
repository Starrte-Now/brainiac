import type { SyncClient } from "@kipi/sync";
import { Dialog } from "@base-ui/react/dialog";
import { headline, parseNote, ulidTime } from "@kipi/core";
import { X } from "@phosphor-icons/react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "@yusufceng1z/ding-react";
import { Command } from "cmdk";
import { motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

import { useCompanies } from "../companies.ts";
import { glance, scoreOf } from "../glance.ts";
import { SPRING } from "../motion.ts";
import { reopenChecklist, setLive } from "../onboarding.ts";
import { arriving, fileOf, notesOf, useRecord } from "../record.ts";
import { groupLabel, groupRank, nameOf } from "../names.ts";
import { parsedNotes } from "../review.ts";
import { setTheme, useTheme } from "../theme.ts";
import { track } from "../usage.ts";
import { Proof, proofOf } from "./Proof.tsx";

const PAGES = [
  { to: "/", label: "Data" },
  { to: "/files", label: "Files" },
  { to: "/diary", label: "Diary" },
  { to: "/today", label: "Needs you" },
  { to: "/review", label: "Review" },
  { to: "/values", label: "Values to check" },
  { to: "/questions", label: "Questions" },
  { to: "/proposals", label: "Proposals" },
  { to: "/approvals", label: "Approvals" },
  { to: "/secrets", label: "Secrets" },
  { to: "/deleted", label: "Recently deleted" },
  { to: "/backup", label: "Backup" },
  { to: "/emails", label: "Emails" },
  { to: "/companies/new", label: "Start a company" },
] as const satisfies ReadonlyArray<{ to: string; label: string }>;

const THEME = "Switch background black cream white dark light theme";
const KEYS = "Keyboard shortcuts hotkeys";
const PAGE_ROWS = [
  ...PAGES.map(({ label }) => label),
  "Take the tour",
  "Getting started",
  KEYS,
  THEME,
  "Account",
];

/** What it opens with, before anything is typed or picked: enough to go back to, not the whole record. */
const FIRST = 5;

const COMPANIES = "companies";
const PAGES_ONLY = "pages";
const kindKey = (type: string) => `kind ${type}`;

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

interface Chip {
  readonly key: string;
  readonly label: string;
  readonly count: number;
}

/** Narrows the list to one kind. Pressing the chosen one again goes back to everything. */
function Chips({
  chips,
  chosen,
  onChoose,
}: {
  readonly chips: ReadonlyArray<Chip>;
  readonly chosen: string | undefined;
  readonly onChoose: (key: string | undefined) => void;
}) {
  const chip = (key: string | undefined, label: string, count?: number) => (
    <button
      key={key ?? "all"}
      type="button"
      aria-pressed={chosen === key}
      // The cursor stays in the search, so typing goes on.
      onMouseDown={(event) => event.preventDefault()}
      // The list takes Enter for its own row.
      onKeyDown={(event) => {
        if (event.key === "Enter") event.stopPropagation();
      }}
      onClick={() => onChoose(chosen === key ? undefined : key)}
    >
      {label}
      {count !== undefined && <span className="count">{count}</span>}
    </button>
  );
  return (
    <div className="palette-chips" role="group" aria-label="Show only">
      {chip(undefined, "All")}
      {chips.map(({ key, label, count }) => chip(key, label, count))}
    </div>
  );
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

/** Two companies can share a name, so the id tells their rows apart. */
const companyRow = ({ id, name }: { id: string; name: string }) => `${name} company ${id}`;

/** What ⌘K lists: every note this tab holds, by title, then the pages. Mounted only while the palette is open. */
function Results({ close: shut, onKeys }: { readonly close: () => void; readonly onKeys: () => void }) {
  const { client, files, manifest, status } = useRecord();
  const companies = useCompanies(status === "live")?.companies ?? [];
  const theme = useTheme();
  const navigate = useNavigate();
  const [value, setValue] = useState("");
  const [search, setSearch] = useState("");
  const [only, setOnly] = useState<string>();
  const [every, setEvery] = useState(false);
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
  const found = (row: string) => matches(row, search) === 1;
  const chips: ReadonlyArray<Chip> = [
    ...[...Map.groupBy(notes, ({ type }) => type)]
      .filter(([type]) => type !== "")
      .toSorted(([a], [b]) => groupRank(a) - groupRank(b))
      .map(([type, group]) => ({
        key: kindKey(type),
        label: groupLabel(type),
        count: group.filter((note) => found(rowOf(note))).length,
      })),
    {
      key: COMPANIES,
      label: "Companies",
      count: companies.filter((company) => found(companyRow(company))).length,
    },
    { key: PAGES_ONLY, label: "Pages", count: PAGE_ROWS.filter(found).length },
  ].filter(({ key, count }) => count > 0 || key === only);
  const idle = search.trim() === "" && only === undefined;
  const short = idle && !every && notes.length > FIRST;
  const listed = short
    ? notes.toSorted((a, b) => ulidTime(b.id) - ulidTime(a.id)).slice(0, FIRST)
    : notes.filter(({ type }) => only === undefined || only === kindKey(type));
  const showCompanies = only === undefined || only === COMPANIES;
  // The bar and the drawer already lead to pages, so they wait to be asked for, unless there is nothing else.
  const showPages = only === PAGES_ONLY || (only === undefined && (!idle || notes.length === 0));
  const choose = (key: string | undefined) => {
    setOnly(key);
    setEvery(false);
    // Its first row, as when something is typed.
    setValue("");
  };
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
        value={search}
        onValueChange={(typed) => {
          setSearch(typed);
          const rows = [...notes.map(rowOf), ...companies.map(companyRow), ...PAGES.map((p) => p.label)];
          const results = rows.filter((row) => matches(row, typed)).length;
          tried.current = { chars: typed.length, results, opened: false };
        }}
      />
      {(notes.length > 0 || companies.length > 0) && <Chips chips={chips} chosen={only} onChoose={choose} />}
      <Command.List>
        <Command.Empty>
          {arriving(status) ? (
            "Your record is still opening…"
          ) : only !== undefined && chips.some(({ count }) => count > 0) ? (
            <>
              Nothing here by that name, but there is elsewhere.{" "}
              <button
                type="button"
                className="ghost"
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.stopPropagation();
                }}
                onClick={() => choose(undefined)}
              >
                Search everything
              </button>
            </>
          ) : (
            "No note or page by that name."
          )}
        </Command.Empty>
        {listed.length > 0 && (
          <Command.Group
            heading={short ? "Recently added" : (chips.find(({ key }) => key === only)?.label ?? "Notes")}
          >
            {listed.map((note, index) => {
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
            {short && (
              <Row
                value="Show all notes"
                index={FIRST}
                selected={value === "Show all notes"}
                onSelect={() => {
                  setEvery(true);
                  setValue("");
                }}
              >
                <span className="all">Show all {notes.length} notes</span>
              </Row>
            )}
          </Command.Group>
        )}
        {showCompanies && companies.length > 0 && (
          <Command.Group heading="Companies">
            {companies.map((company, index) => (
              <Row
                key={company.id}
                value={companyRow(company)}
                index={notes.length + index}
                selected={value === companyRow(company)}
                onSelect={() => {
                  close();
                  void navigate({ to: "/c/$companyId", params: { companyId: company.id } });
                }}
              >
                <span>{company.name}</span>
              </Row>
            ))}
          </Command.Group>
        )}
        {showPages && (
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
                void navigate({ to: "/" }).then(() => setLive({ tour: "intro", offered: true }));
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
                void navigate({ to: "/" }).then(() =>
                  document.querySelector('[data-tour="checklist"]')?.scrollIntoView({ block: "nearest" }),
                );
              }}
            >
              <span>Getting started</span>
            </Row>
            <Row
              value={KEYS}
              index={notes.length + PAGES.length + 2}
              selected={value === KEYS}
              onSelect={() => {
                close();
                onKeys();
              }}
            >
              <span>Keyboard shortcuts</span>
            </Row>
            <Row
              value={THEME}
              index={notes.length + PAGES.length + 2}
              selected={value === THEME}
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
        )}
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
  onKeys,
}: {
  readonly onKeys: () => void;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="palette-backdrop" />
        <Dialog.Popup className="palette" aria-label="Find anything">
          <Results close={() => onOpenChange(false)} onKeys={onKeys} />
          {/* It fills the screen, and a phone has no Esc. */}
          <Dialog.Close className="palette-close" aria-label="Close">
            <X size={22} />
          </Dialog.Close>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
