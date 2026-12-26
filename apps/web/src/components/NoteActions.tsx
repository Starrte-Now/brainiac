import type { SyncClient } from "@kipi/sync";
import { DotsThree, FolderSimple, LockSimple, Trash, X } from "@phosphor-icons/react";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
import { useState } from "react";

import type { FileItem } from "../decode.ts";
import { notesOf } from "../record.ts";
import { DeleteNote } from "./DeleteNote.tsx";
import { fileLabel } from "./Files.tsx";
import { MoveForm } from "./MoveForm.tsx";
import { NotePrivacy } from "./NotePrivacy.tsx";

type Chosen = "move" | "privacy";

/**
 * What can be done to a note as a whole, beside its name: the same place however long the note is. Move and Privacy
 * open under the head, one at a time.
 */
export function useNoteActions({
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
  readonly remote:
    | { readonly path: string; readonly rev: number; readonly class: "normal" | "sensitive" }
    | undefined;
  readonly file: FileItem | undefined;
  readonly online: boolean;
  readonly onDeleted?: (() => void) | undefined;
}) {
  const [chosen, setChosen] = useState<Chosen>();
  const [deleting, setDeleting] = useState(false);
  if (!remote) return undefined;
  const menu = (
    <>
      <Menu presentation="auto">
        <MenuTrigger className="note-more" aria-label="More">
          <DotsThree size={26} weight="bold" aria-hidden />
        </MenuTrigger>
        <MenuContent className="accounts" align="end" sideOffset={6}>
          <MenuItem onSelect={() => setChosen("move")}>
            <FolderSimple size={20} aria-hidden />
            Move
          </MenuItem>
          <MenuItem onSelect={() => setChosen("privacy")}>
            <LockSimple size={20} aria-hidden />
            Privacy
          </MenuItem>
          <MenuItem onSelect={() => setDeleting(true)}>
            <Trash size={20} aria-hidden />
            Delete
          </MenuItem>
        </MenuContent>
      </Menu>
      <DeleteNote
        client={client}
        noteId={noteId}
        title={title}
        details={file && { linkedFile: fileLabel(file) }}
        online={online}
        asked={{ open: deleting, onClose: () => setDeleting(false) }}
        {...(onDeleted && { onDeleted })}
      />
    </>
  );
  const panel = chosen && (
    <section className="note-manage" aria-label={chosen === "move" ? "Move" : "Privacy"}>
      <button type="button" className="ghost" aria-label="Close" onClick={() => setChosen(undefined)}>
        <X size={18} />
      </button>
      {chosen === "move" ? (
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
      ) : (
        <NotePrivacy
          key={remote.class}
          noteId={noteId}
          noteClass={remote.class}
          rev={remote.rev}
          hasFile={file !== undefined}
          online={online}
        />
      )}
    </section>
  );
  return { menu, panel, choose: setChosen };
}
