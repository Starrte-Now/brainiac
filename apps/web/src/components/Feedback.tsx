import { Dialog } from "@base-ui/react/dialog";
import { ChatTeardropText, X } from "@phosphor-icons/react";
import { useState } from "react";

import { tourOpen } from "../onboarding.ts";
import { sendFeedback, useAsking } from "../usage.ts";

/** The message, while the dialog is open: it mounts fresh each time, so a sent one never comes back. */
function Message({ close }: { readonly close: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string>();
  if (sent)
    return (
      <>
        <Dialog.Title>Sent. Thank you.</Dialog.Title>
        <Dialog.Description>The Kipi team reads every one.</Dialog.Description>
        <div className="delete-dialog-actions">
          <button type="button" className="primary" onClick={close}>
            Done
          </button>
        </div>
      </>
    );
  return (
    <form
      className="feedback"
      onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        setError(undefined);
        void sendFeedback(text)
          .then((failed) => (failed === undefined ? setSent(true) : setError(failed)))
          .finally(() => setBusy(false));
      }}
    >
      <Dialog.Title>Something off?</Dialog.Title>
      <Dialog.Description>
        Say what you were trying to do and what got in the way. Leave out passwords and ID numbers.
      </Dialog.Description>
      <textarea
        aria-label="What got in the way"
        rows={5}
        maxLength={4000}
        value={text}
        onChange={(event) => setText(event.currentTarget.value)}
      />
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
      <p className="small muted">
        Kipi also shares how you use it with the team, never what your notes say.{" "}
        <a href="/account#usage-sharing">See or change that</a>
      </p>
      <div className="delete-dialog-actions">
        <button type="button" onClick={close}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={busy || text.trim() === ""}>
          Send
        </button>
      </div>
    </form>
  );
}

/**
 * The way to tell the team something is wrong, from the bar on every page, and the one-line offer to when a visit
 * looks like it went badly (usage.ts decides when, once a day at most).
 */
export function Feedback() {
  const [open, setOpen] = useState(false);
  const [asking, settle] = useAsking();
  return (
    <>
      <button
        type="button"
        className="ghost feedback-button"
        data-usage="feedback"
        aria-label="Something off?"
        title="Something off? Tell the team"
        onClick={() => setOpen(true)}
      >
        <ChatTeardropText size={18} />
      </button>
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Portal>
          <Dialog.Backdrop className="palette-backdrop" />
          <Dialog.Popup className="palette delete-dialog">
            <Message close={() => setOpen(false)} />
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
      {asking && !open && !tourOpen() && (
        <div className="feedback-ask" role="status">
          <span>Did something get in your way?</span>
          <button
            type="button"
            className="primary"
            data-usage="feedback-tell"
            onClick={() => {
              settle("opened");
              setOpen(true);
            }}
          >
            Tell us
          </button>
          <button
            type="button"
            className="ghost"
            data-usage="feedback-dismiss"
            aria-label="Dismiss"
            onClick={() => settle("dismissed")}
          >
            <X size={14} />
          </button>
        </div>
      )}
    </>
  );
}
