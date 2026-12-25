import type { SyncClient } from "@kipi/sync";
import { FolderSimple, LockSimple } from "@phosphor-icons/react";
import { useId, useState } from "react";

import type { FileItem } from "../decode.ts";
import { notesOf } from "../record.ts";
import { DeleteNote } from "./DeleteNote.tsx";
import { fileLabel } from "./Files.tsx";
import { MoveForm } from "./MoveForm.tsx";
import { NotePrivacy } from "./NotePrivacy.tsx";

/** The buttons end the page, so what one opens would be under its edge. */
const intoView = (opened: HTMLElement | null) => opened?.scrollIntoView({ block: "nearest" });

/** What can be done to a note as a whole. Move and Privacy open under the buttons, one at a time. */
export function NoteActions({
  client,
  noteId,
  title,
  remote,
  file,
  online,
  onDeleted,
}: {
  readonly client: SyncClient;
  readonly noteId: string;
  readonly title: string;
  readonly remote: { readonly path: string; readonly rev: number; readonly class: "normal" | "sensitive" };
  readonly file: FileItem | undefined;
  readonly online: boolean;
  readonly onDeleted?: () => void;
}) {
  const [chosen, setChosen] = useState<"move" | "privacy">();
  const panel = useId();
  const choice = (which: "move" | "privacy") => ({
    "aria-expanded": chosen === which,
    "aria-controls": panel,
    onClick: () => setChosen(chosen === which ? undefined : which),
  });
  return (
    <section className="note-manage" aria-label="Manage this note">
      <div className="choices">
        <button type="button" {...choice("move")}>
          <FolderSimple size={18} aria-hidden />
          Move
        </button>
        <button type="button" {...choice("privacy")}>
          <LockSimple size={18} aria-hidden />
          Privacy
        </button>
        <DeleteNote
          client={client}
          noteId={noteId}
          title={title}
          details={file && { linkedFile: fileLabel(file) }}
          online={online}
          {...(onDeleted && { onDeleted })}
        />
      </div>
      <div id={panel} key={chosen} ref={chosen && intoView} className="chosen" hidden={!chosen}>
        {chosen === "move" && (
          <>
            <p className="path">Kept at {remote.path}</p>
            <MoveForm
              key={remote.path}
              noteId={noteId}
              path={remote.path}
              rev={remote.rev}
              paths={notesOf(client).map((note) => note.path)}
              online={online}
            />
          </>
        )}
        {chosen === "privacy" && (
          <NotePrivacy
            key={remote.class}
            noteId={noteId}
            noteClass={remote.class}
            rev={remote.rev}
            hasFile={file !== undefined}
            online={online}
          />
        )}
      </div>
    </section>
  );
}
