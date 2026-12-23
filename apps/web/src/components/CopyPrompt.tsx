import { toast } from "@yusufceng1z/ding-react";
import { useState } from "react";

const CLAUDE = "https://claude.ai/new";

/** The words to give an agent, and the two ways to give them. */
export function CopyPrompt({
  prompt,
  ready,
  onSent,
  onClose,
}: {
  readonly prompt: string;
  readonly ready: boolean;
  /** Called as the words leave, before anything can fail. */
  readonly onSent?: () => void;
  readonly onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const send = async (open: boolean) => {
    setBusy(true);
    onSent?.();
    const copied = await navigator.clipboard.writeText(prompt).then(
      () => true,
      () => false,
    );
    if (open) window.open(`${CLAUDE}?${new URLSearchParams({ q: prompt })}`, "_blank", "noopener");
    else if (copied) toast.success("Copied. Paste it to your agent.");
    // The words stay on the page to be copied by hand.
    else
      return setProblem("This browser didn't let Kipi copy it. Select the text above and copy it yourself.");
    onClose();
  };
  return (
    <>
      <p className="hand-prompt">{prompt}</p>
      {problem && <p role="alert">{problem}</p>}
      <div className="row">
        <button type="button" className="primary" disabled={!ready || busy} onClick={() => void send(true)}>
          Copy and open Claude
        </button>
        <button type="button" disabled={!ready || busy} onClick={() => void send(false)}>
          Just copy
        </button>
        <button type="button" className="ghost" onClick={onClose}>
          {problem ? "Close" : "Not now"}
        </button>
      </div>
    </>
  );
}
