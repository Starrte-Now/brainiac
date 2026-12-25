import { Dialog, DialogBackdrop, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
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
        <DialogTitle>Sent. Thank you.</DialogTitle>
        <DialogDescription>The Kipi team reads every one.</DialogDescription>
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
      <DialogTitle>Something off?</DialogTitle>
      <DialogDescription>
        Say what you were trying to do and what got in the way. Leave out passwords and ID numbers.
      </DialogDescription>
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
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogBackdrop className="palette-backdrop" />
        <DialogContent className="dialog delete-dialog">
          <Message close={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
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
