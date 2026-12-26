import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@ui-sdk/react/alert-dialog";
import type { SyncClient } from "@kipi/sync";
import { Trash } from "@phosphor-icons/react";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { toast } from "../toast.tsx";
import { useRef, useState } from "react";

import { afterNoteChange } from "../record.ts";

interface DeleteDetails {
  readonly alsoDeletes?: string;
  readonly linkedFile?: string;
}

export function DeleteNote({
  client,
  noteId,
  title,
  details,
  label = "Delete",
  online,
  onDeleted,
  asked,
}: {
  /** Asked for by something else, such as a menu, so there is no button here. */
  readonly asked?: { readonly open: boolean; readonly onClose: () => void };
  /** Where to go once it's gone, instead of the record. */
  readonly onDeleted?: () => void;
  readonly client: SyncClient;
  readonly noteId: string;
  readonly title: string;
  readonly details?: DeleteDetails | undefined;
  readonly label?: string;
  readonly online: boolean;
}) {
  const [confirmation, setConfirmation] = useState<
    DeleteDetails & {
      rev: number;
      title: string;
    }
  >();
  const cancel = useRef<HTMLButtonElement>(null);
  const router = useRouter();
  const navigate = useNavigate();
  const remote = client.state.remote.get(noteId);
  const disabled =
    !remote ||
    (remote.class === "sensitive" && !online) ||
    client.state.pending.some((change) => change.noteId === noteId) ||
    client.state.blocked
      .get(noteId)
      ?.some((change) => change.change.kind === "delete" && change.needsApproval);

  const change = (open: boolean) => {
    setConfirmation(open && remote ? { rev: remote.rev, title, ...details } : undefined);
    if (!open) asked?.onClose();
  };
  if (asked?.open && !confirmation && !disabled) change(true);
  return (
    <AlertDialog open={confirmation !== undefined} onOpenChange={change}>
      {!asked && (
        <AlertDialogTrigger disabled={disabled ?? false}>
          <Trash size={18} aria-hidden />
          {label}
        </AlertDialogTrigger>
      )}
      <AlertDialogBackdrop className="palette-backdrop" />
      <AlertDialogContent className="dialog delete-dialog" initialFocus={() => cancel.current}>
        <AlertDialogTitle>Delete {confirmation?.title ?? title}?</AlertDialogTitle>
        <AlertDialogDescription>
          {confirmation?.alsoDeletes && <span>This also deletes {confirmation.alsoDeletes}. </span>}
          {confirmation?.linkedFile && (
            <span>{confirmation.linkedFile} is deleted when its last linked note is deleted. </span>
          )}
          You can restore it from Recently deleted for 30 days.
        </AlertDialogDescription>
        <div className="delete-dialog-actions">
          <AlertDialogClose ref={cancel}>Cancel</AlertDialogClose>
          <button
            type="button"
            className="danger"
            disabled={disabled}
            onClick={() => {
              if (!confirmation) return;
              const origin = router.state.location;
              client.delete(noteId, confirmation.rev);
              change(false);
              afterNoteChange(client, noteId, "delete", () => {
                if (router.state.location !== origin) return;
                if (onDeleted) onDeleted();
                else void navigate({ to: "/", viewTransition: false });
                toast.success(`Deleted ${confirmation.title}`, {
                  duration: 6000,
                  action: { label: "Recently deleted", onClick: () => void navigate({ to: "/deleted" }) },
                });
              });
            }}
          >
            {label}
          </button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function DeletedLink() {
  return <Link to="/deleted">Recently deleted</Link>;
}
