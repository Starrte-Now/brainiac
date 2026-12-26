import type { SyncClient } from "@kipi/sync";
import { Dialog, DialogBackdrop, DialogClose, DialogContent } from "@ui-sdk/react/dialog";
import { foldText, headline, placesIn, splitNote, str, ulidTime } from "@kipi/core";
import type { Fields } from "@kipi/core";
import { Copy, X } from "@phosphor-icons/react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "../toast.tsx";
import { motion } from "motion/react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
} from "@ui-sdk/react/command";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

import { ask, jsonPost } from "../ask.ts";
import { useCompanies } from "../companies.ts";
import { copy } from "../copy.ts";
import { foundOf } from "../decode.ts";
import type { FileHit } from "../decode.ts";
import { glance, scoreOf } from "../glance.ts";
import { useLoad } from "../load.ts";
import { SPRING } from "../motion.ts";
import { arriving, fieldsIn, fileOf, notesOf, useRecord } from "../record.ts";
import { groupLabel, groupRank, nameOf } from "../names.ts";
import { overviewOf, parsedNotes } from "../review.ts";
import { setTheme, useTheme } from "../theme.ts";
import { unlock, useUnlocked } from "../unlock.ts";
import { track } from "../usage.ts";
import { fileLabel } from "./Files.tsx";
import { pageOf, Proof, proofOf } from "./Proof.tsx";

const PAGES = [
  { to: "/", label: "Home" },
  { to: "/files", label: "Files" },
  { to: "/diary", label: "Diary" },
  { to: "/today", label: "Needs you" },
  { to: "/new", label: "Type something in" },
  { to: "/settings", label: "Settings" },
  { to: "/secrets", label: "Passwords and IDs" },
  { to: "/deleted", label: "Recently deleted" },
  { to: "/backup", label: "Backup" },
  { to: "/emails", label: "Emails" },
  { to: "/companies/new", label: "Start a company" },
] as const satisfies ReadonlyArray<{ to: string; label: string }>;

const THEME = "Switch background black cream white dark light theme";
const KEYS = "Keyboard shortcuts hotkeys";
const PAGE_ROWS = [...PAGES.map(({ label }) => label), KEYS, THEME, "Account"];

/** What it opens with, before anything is typed or picked: enough to go back to, not the whole record. */
const FIRST = 5;

const COMPANIES = "companies";
const PAGES_ONLY = "pages";
const kindKey = (type: string) => `kind ${type}`;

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
  glides,
  index,
  onSelect,
  always,
  children,
}: {
  /** Found by what is inside it, which its own name may not say. */
  readonly always?: boolean;
  readonly value: string;
  readonly selected: boolean;
  /** The pointer moved the highlight here. A key moves it at once. */
  readonly glides: boolean;
  readonly index: number;
  readonly onSelect: () => void;
  readonly children: ReactNode;
}) {
  return (
    <CommandItem
      value={value}
      label={always ? `${ALWAYS}${value}` : value}
      onSelect={onSelect}
      style={{ "--i": Math.min(index, 10) }}
    >
      {selected && (
        <motion.span
          layoutId="palette-hl"
          className="palette-hl"
          transition={glides ? SPRING : { duration: 0 }}
        />
      )}
      {children}
    </CommandItem>
  );
}

/** Begins the text of a row that is found by what is inside it, which its own name may not say. */
const ALWAYS = "\u0000";

const matches = (value: string, search: string) => {
  if (value.startsWith(ALWAYS)) return 1;
  const row = value.toLowerCase();
  return search
    .toLowerCase()
    .split(/\s+/)
    .every((word) => row.includes(word))
    ? 1
    : 0;
};

/** For a pointer. The keyboard has ⌘C, so Tab passes this by. */
const CopyValue = ({
  value,
  onCopy,
}: {
  readonly value: string;
  readonly onCopy: (value: string) => void;
}) => (
  <button
    type="button"
    className="copy-value"
    tabIndex={-1}
    aria-label={`Copy ${value}`}
    // The cursor stays in the search, and the row under it isn't opened.
    onMouseDown={(event) => event.preventDefault()}
    onClick={(event) => {
      event.stopPropagation();
      onCopy(value);
    }}
  >
    <Copy size={16} aria-hidden />
    Copy
  </button>
);

/** What a note's row is found by, and what tells the rows apart. */
const rowOf = ({ title, path, name }: { title: string; path: string; name?: string | null | undefined }) =>
  `${title} ${path} ${name ?? ""}`.trim();

/** Two companies can share a name, so the id tells their rows apart. */
const companyRow = ({ id, name }: { id: string; name: string }) => `${name} company ${id}`;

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
function Results({ close: shut, onKeys }: { readonly close: () => void; readonly onKeys: () => void }) {
  const { client, files, manifest, status } = useRecord();
  const companies = useCompanies(status === "live")?.companies ?? [];
  const theme = useTheme();
  const navigate = useNavigate();
  const [value, setValue] = useState("");
  const [glides, setGlides] = useState(false);
  const [only, setOnly] = useState<string>();
  const [every, setEvery] = useState(false);
  const [typed, setTyped] = useState("");
  const [now] = useState(Date.now);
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
    const old = new Set(
      overviewOf(client, manifest, now).items.flatMap(({ noteId, superseded }) =>
        superseded ? [noteId] : [],
      ),
    );
    const found = notesOf(client).map((note) => {
      const summary = summaryOf(note.data, note.path);
      const file = fileOf(files, note.path, summary.file);
      const name = file?.name;
      const known = read.get(note.id);
      return {
        ...note,
        ...summary,
        title: nameOf(summary.title, file),
        name,
        old: old.has(note.id),
        value: known && (glance(headline(known, manifest)).value ?? scoreOf(known.data)),
      };
    });
    // A form wants the number that counts, so that one is first, and one that was replaced is last.
    const rank = ({ old, value }: (typeof found)[number]) => (old ? 2 : value === undefined ? 1 : 0);
    return found.toSorted((a, b) => rank(a) - rank(b));
  }, [client, files, manifest, now]);
  const found = (row: string) => matches(row, typed) === 1;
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
  const idle = typed.trim() === "" && only === undefined;
  const short = idle && !every && notes.length > FIRST;
  const listed = short
    ? notes.toSorted((a, b) => ulidTime(b.id) - ulidTime(a.id)).slice(0, FIRST)
    : notes.filter(({ type }) => only === undefined || only === kindKey(type));
  const showCompanies = only === undefined || only === COMPANIES;
  // The bar already leads to pages, so they wait to be asked for, unless there is nothing else.
  const showPages = only === PAGES_ONLY || (only === undefined && (!idle || notes.length === 0));
  const choose = (key: string | undefined) => {
    setOnly(key);
    setEvery(false);
    // Its first row, as when something is typed.
    setValue("");
  };
  const looked = useDeferredValue(typed.trim());
  const inside = useMemo(
    () =>
      looked.length < SEARCHED_FROM
        ? []
        : notes
            .filter((note) => only === undefined || only === kindKey(note.type))
            .filter((note) => matches(rowOf(note), looked) === 0)
            .flatMap((note) => {
              const line = lineIn(splitNote(note.raw).body, looked);
              return line ? [{ note, line }] : [];
            })
            .slice(0, NOTES_INSIDE),
    [notes, looked, only],
  );
  const hits =
    // A file is no one kind of note, so its lines show only while everything does.
    only === undefined && searched !== undefined && answer?.kind === "ok"
      ? answer.value.found.flatMap((hit) => {
          const file = files.find(({ sha256 }) => sha256 === hit.sha256);
          return file ? [{ hit, file, row: `inside ${hit.sha256} ${hit.page}` }] : [];
        })
      : [];
  const picked = hits.find(({ row }) => row === value);
  const chosen = notes.find((note) => rowOf(note) === value);
  const shown = client && chosen && parsedNotes(client).find((note) => note.id === chosen.id);
  const cited = shown && proofOf(client, files, shown.id, shown.data);
  const copyValue = (text: string) => {
    tried.current = { ...tried.current, opened: true };
    copy(text);
  };
  const page = picked ? pageOf(picked.file, picked.hit.page) : cited;
  return (
    <Command
      aria-label="Find anything"
      data-page={page !== undefined || undefined}
      loop
      value={value}
      onValueChange={(next, { reason }) => {
        setGlides(reason === "item-hover");
        setValue(next ?? "");
      }}
      query={typed}
      onQueryChange={(search, details) => {
        // Esc would clear what was typed first. It says it closes, so it does, on the first press.
        if (details.reason === "escape-key") {
          details.cancel();
          return close();
        }
        setTyped(search);
        const rows = [...notes.map(rowOf), ...companies.map(companyRow), ...PAGES.map((p) => p.label)];
        const results = rows.filter((row) => matches(row, search)).length;
        tried.current = { chars: search.length, results, opened: false };
      }}
      autoHighlight
      filter={({ label }, search) => matches(label, search)}
    >
      <CommandInput
        aria-label="Find anything"
        onKeyDown={(event) => {
          const { selectionStart, selectionEnd } = event.currentTarget;
          if (event.key.toLowerCase() !== "c" || !(event.metaKey || event.ctrlKey)) return;
          // Letters picked out in the search are what ⌘C means there.
          if (chosen?.value === undefined || selectionStart !== selectionEnd) return;
          event.preventDefault();
          copyValue(chosen.value);
        }}
        placeholder="What do you need?"
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- the palette opens on a key press to be typed into.
        autoFocus
      />
      {/* Home has the record by kind. Here a kind narrows what was found, once that is of more than one. */}
      {!idle && (chips.length > 1 || only !== undefined) && (
        <Chips chips={chips} chosen={only} onChoose={choose} />
      )}
      <CommandList>
        {hits.length + inside.length === 0 && (
          <CommandEmpty>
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
              <>
                <p>Nothing in your notes or files says that. Passwords and ID numbers are kept apart.</p>
                <div className="palette-next" role="group" aria-label="What to do instead">
                  {(
                    [
                      ["/new", "Type it in"],
                      ["/secrets", "Look in Passwords and IDs"],
                    ] as const
                  ).map(([to, label]) => (
                    <button
                      key={to}
                      type="button"
                      onKeyDown={(event) => {
                        if (event.key === "Enter") event.stopPropagation();
                      }}
                      onClick={() => {
                        close();
                        void navigate({ to });
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </CommandEmpty>
        )}
        {listed.length > 0 && (
          <CommandGroup>
            {idle && <CommandGroupLabel>{short ? "Recently added" : "Everything"}</CommandGroupLabel>}
            {listed.map((note, index) => {
              const rowValue = rowOf(note);
              return (
                <Row
                  key={note.id}
                  value={rowValue}
                  index={index}
                  glides={glides}
                  selected={value === rowValue}
                  onSelect={() => {
                    close();
                    void navigate({ to: "/n/$noteId", params: { noteId: note.id } });
                  }}
                >
                  <span className="n" data-old={note.old || undefined}>
                    {note.title}
                    <small>
                      {note.name && note.name !== note.title ? note.name : groupLabel(note.type) || note.path}
                      {note.old && ", replaced"}
                    </small>
                  </span>
                  {note.value !== undefined && (
                    <>
                      <span className="v">{note.value}</span>
                      <CopyValue value={note.value} onCopy={copyValue} />
                    </>
                  )}
                </Row>
              );
            })}
            {short && (
              <Row
                value="Show all notes"
                index={FIRST}
                glides={glides}
                selected={value === "Show all notes"}
                onSelect={() => {
                  setEvery(true);
                  setValue("");
                }}
              >
                <span className="all">Show all {notes.length} notes</span>
              </Row>
            )}
          </CommandGroup>
        )}
        {showCompanies && companies.length > 0 && (
          <CommandGroup>
            <CommandGroupLabel>Companies</CommandGroupLabel>
            {companies.map((company, index) => (
              <Row
                key={company.id}
                value={companyRow(company)}
                index={notes.length + index}
                glides={glides}
                selected={value === companyRow(company)}
                onSelect={() => {
                  close();
                  void navigate({ to: "/c/$companyId", params: { companyId: company.id } });
                }}
              >
                <span>{company.name}</span>
              </Row>
            ))}
          </CommandGroup>
        )}
        {hits.length + inside.length > 0 && (
          <CommandGroup>
            <CommandGroupLabel>Inside your files and notes</CommandGroupLabel>
            {hits.map(({ hit, file, row }, index) => (
              <Row
                key={row}
                value={row}
                always
                index={index}
                glides={glides}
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
                glides={glides}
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
          </CommandGroup>
        )}
        {only === undefined && searched !== undefined && locked > 0 && (
          <CommandGroup>
            <Row
              value="inside private"
              always
              index={hits.length + inside.length}
              glides={glides}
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
          </CommandGroup>
        )}
        {showPages && (
          <CommandGroup>
            <CommandGroupLabel>Pages</CommandGroupLabel>
            {PAGES.map((page, index) => (
              <Row
                key={page.to}
                value={page.label}
                index={notes.length + index}
                glides={glides}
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
              value={KEYS}
              index={notes.length + PAGES.length}
              glides={glides}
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
              index={notes.length + PAGES.length}
              glides={glides}
              selected={value === THEME}
              onSelect={() => setTheme(theme === "white" ? "black" : "white")}
            >
              <span>{theme === "white" ? "Use the black background" : "Use the cream background"}</span>
            </Row>
            <Row
              value="Account"
              index={notes.length + PAGES.length}
              glides={glides}
              selected={value === "Account"}
              onSelect={() => {
                close();
                location.assign("/account");
              }}
            >
              <span>Account</span>
            </Row>
          </CommandGroup>
        )}
      </CommandList>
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
              <kbd>↵</kbd> opens
            </span>
            {chosen?.value !== undefined && (
              <span>
                <kbd>⌘C</kbd> copies {chosen.value}
              </span>
            )}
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
  onKeys,
}: {
  readonly onKeys: () => void;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogBackdrop className="palette-backdrop" />
      <DialogContent className="palette" aria-label="Find anything">
        <Results close={() => onOpenChange(false)} onKeys={onKeys} />
        {/* It fills the screen, and a phone has no Esc. */}
        <DialogClose className="palette-close" aria-label="Close">
          <X size={22} />
        </DialogClose>
      </DialogContent>
    </Dialog>
  );
}
