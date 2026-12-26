import { Link } from "@tanstack/react-router";
import { useEffect } from "react";

import { putOff, usePutOff } from "../offer.ts";
import type { Ai } from "../offer.ts";
import { track } from "../usage.ts";
import { AddFile } from "./AddFile.tsx";
import { Clear } from "./Clear.tsx";
import { Say } from "./Say.tsx";

/** A record with nothing in it yet: what Kipi is for, and the one thing to do. */
export function Welcome() {
  return (
    <Clear title="Keep what every form asks for.">
      <Say>
        Add a transcript, a score or a certificate. Kipi keeps each value beside the page that proves it,
        ready for the next form.
      </Say>
      <div className="welcome-acts">
        <AddFile />
        <Link to="/new" className="add-file quiet">
          Type one in
        </Link>
      </div>
      <p className="muted">
        Already use Claude? <a href="/account#connect-agent">Let it bring things in</a>.
      </p>
    </Clear>
  );
}

/** Offered once there is something to ask about, and gone once an AI has read it. Settings has it for good. */
export function ConnectOffer({ ai }: { readonly ai: Ai }) {
  const connected = ai?.connected;
  const later = usePutOff();
  // Where setup stands, each time it moves, so the team sees where people stop.
  useEffect(() => {
    if (connected !== undefined) track("steps", { done: connected ? "add,connect" : "add" });
  }, [connected]);
  if (connected !== false || later) return null;
  return (
    <section className="connect-offer" aria-labelledby="connect-offer">
      <h2 id="connect-offer">Let Claude use it.</h2>
      <p>
        Ask “What have I worked on?” in Claude and it answers from your record. It sees only what you choose.
      </p>
      <div className="welcome-acts">
        <a href="/account#with-claude" className="button">
          Connect Claude
        </a>
        <a href="/account#connect-agent" className="button quiet">
          Another AI
        </a>
        <button type="button" className="ghost" onClick={putOff}>
          Later
        </button>
      </div>
      <details>
        <summary>What will it see?</summary>
        <p>
          Nothing until you pick notes for it. Grades, scores and IDs stay hidden until you allow them with
          your passkey, and so do saved passwords.
        </p>
      </details>
    </section>
  );
}
