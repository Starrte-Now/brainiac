import { ArrowsOutSimple, X } from "@phosphor-icons/react";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { useEffect, useRef } from "react";
import type { ComponentProps } from "react";

import { PANEL } from "../motion.ts";
import { NotePane } from "./NotePane.tsx";

/**
 * A note on the record, which opens beside the list, or as its own page on a phone, where there is no beside.
 * The address is the note's own either way, so a copied link, a new tab and the docs' `/n/<id>` all still hold.
 */
export function NoteLink({
  noteId,
  beside,
  open,
  ...rest
}: Omit<ComponentProps<"a">, "href" | "target"> & {
  readonly noteId: string;
  readonly beside: boolean;
  /** The note open there now. */
  readonly open: string | undefined;
}) {
  if (!beside) return <Link to="/n/$noteId" params={{ noteId }} {...rest} />;
  return (
    <Link
      to="/"
      search={({ view }) => ({ note: noteId, ...(view && { view }) })}
      // The router reads a masked address's hash back without its first character, taking it for the "#".
      hash={(kind) => (kind ? `#${kind}` : "")}
      mask={{ to: "/n/$noteId", params: { noteId } }}
      // Back closes it, however many were looked at.
      replace={open !== undefined}
      resetScroll={false}
      // The list under it is one place, so it keeps one scroll position (router.tsx).
      state={({ under, __TSR_key: key }) => {
        const list = open === undefined ? key : under;
        return list === undefined ? {} : { under: list };
      }}
      {...rest}
    />
  );
}

/** The line that opens a note, or its place in the years when no line does. */
const linkTo = (noteId: string) =>
  document.querySelector<HTMLElement>(`.record-list [data-line][href="/n/${noteId}"]`) ??
  document.querySelector<HTMLElement>(`.overview a[href="/n/${noteId}"]`);

/** The keys go to a note as it opens: the arrows scroll it, and Tab goes on to its fields. */
const takeFocus = (note: HTMLElement | null) => note?.focus({ preventScroll: true });

function Panel({ noteId, label }: { readonly noteId: string; readonly label: string | undefined }) {
  const router = useRouter();
  const navigate = useNavigate();
  const present = useIsPresent();
  const panel = useRef<HTMLElement>(null);
  const close = () => {
    if (!present) return;
    if (router.state.location.state.under !== undefined) router.history.back();
    else
      void navigate({
        to: "/",
        search: ({ view }) => (view ? { view } : {}),
        hash: true,
        replace: true,
        resetScroll: false,
      });
  };
  useEffect(() => {
    if (present) return;
    // Back to the line it came from, unless something else was pressed.
    const at = document.activeElement;
    if (at === null || at === document.body || panel.current?.contains(at))
      linkTo(noteId)?.focus({ preventScroll: true });
  }, [present, noteId]);
  return (
    <motion.aside
      ref={panel}
      className="beside"
      data-beside={present || undefined}
      aria-label={label ?? "Note"}
      inert={!present}
      initial={{ x: 40, opacity: 0 }}
      animate={{ x: 0, opacity: 1 }}
      exit={{ x: 40, opacity: 0 }}
      transition={PANEL}
    >
      <header className="beside-bar">
        <Link to="/n/$noteId" params={{ noteId }} className="beside-full">
          <ArrowsOutSimple size={17} aria-hidden />
          Open full page
        </Link>
        <button
          type="button"
          className="ghost"
          data-back
          aria-label="Close"
          title="Close (Esc)"
          onClick={close}
        >
          <X size={20} />
        </button>
      </header>
      <div className="beside-note" key={noteId} ref={takeFocus} tabIndex={-1}>
        <NotePane noteId={noteId} onDeleted={close} />
      </div>
    </motion.aside>
  );
}

/** A note, opened over the space beside the list. The list stays as it is, and pressing another line changes the note. */
export function Beside({
  noteId,
  label,
}: {
  readonly noteId: string | undefined;
  readonly label: string | undefined;
}) {
  return (
    <AnimatePresence initial={false}>
      {noteId !== undefined && <Panel key="beside" noteId={noteId} label={label} />}
    </AnimatePresence>
  );
}
