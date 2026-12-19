import { AlertDialog } from "@base-ui/react/alert-dialog";
import type { SyncClient } from "@brainiac/sync";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { toast } from "@yusufceng1z/ding-react";
import { useRef, useState } from "react";

import { setLive } from "../onboarding.ts";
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
}: {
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

  return (
    <AlertDialog.Root
      open={confirmation !== undefined}
      onOpenChange={(open) =>
        setConfirmation(open && remote ? { rev: remote.rev, title, ...details } : undefined)
      }
    >
      <AlertDialog.Trigger disabled={disabled}>{label}</AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="palette-backdrop" />
        <AlertDialog.Popup className="palette delete-dialog" initialFocus={cancel}>
          <AlertDialog.Title>Delete {confirmation?.title ?? title}?</AlertDialog.Title>
          <AlertDialog.Description>
            {confirmation?.alsoDeletes && <span>This also deletes {confirmation.alsoDeletes}. </span>}
            {confirmation?.linkedFile && (
              <span>{confirmation.linkedFile} is deleted when its last linked note is deleted. </span>
            )}
            You can restore it from Recently deleted for 30 days.
          </AlertDialog.Description>
          <div className="delete-dialog-actions">
            <AlertDialog.Close ref={cancel}>Cancel</AlertDialog.Close>
            <button
              type="button"
              className="danger"
              disabled={disabled}
              onClick={() => {
                if (!confirmation) return;
                const origin = router.state.location;
                client.delete(noteId, confirmation.rev);
                setConfirmation(undefined);
                afterNoteChange(client, noteId, "delete", () => {
                  if (router.state.location !== origin) return;
                  // The outgoing note is gone. A transition would capture the missing-note screen.
                  // Keep the first-visit tour from trapping focus away from Recently deleted.
                  setLive({ offered: true });
                  void navigate({ to: "/", viewTransition: false });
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
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

export function DeletedLink() {
  return <Link to="/deleted">Recently deleted</Link>;
}
