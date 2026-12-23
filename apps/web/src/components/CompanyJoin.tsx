import { useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import type { SubmitEvent } from "react";

import { declineInvite, joinCompany, lookAtInvite, ROLE_NAMES, startCompany } from "../companies.ts";
import type { Claim, Invited } from "../companies.ts";
import { useLoad } from "../load.ts";
import { useRecord } from "../record.ts";
import { YouFields, youOf } from "./Company.tsx";
import { Say } from "./Say.tsx";

const KEPT = "kipi:invite";

/**
 * The invite a link carries. It sits after the #, so no server log holds it, and it leaves the address at once. Signing
 * in reloads the page, so this tab keeps it until it is answered.
 */
function linkHere(): Claim | undefined {
  const linked = location.hash.slice(1);
  try {
    if (linked) sessionStorage.setItem(KEPT, linked);
    const token = linked || sessionStorage.getItem(KEPT);
    if (linked) history.replaceState(history.state, "", location.pathname);
    return token ? { token } : undefined;
  } catch {
    return linked ? { token: linked } : undefined;
  }
}

const forget = () => {
  try {
    sessionStorage.removeItem(KEPT);
  } catch {}
};

/** The invite being answered: `undefined` until the page has looked. Read outside the shell, which asks someone signed
 * out to sign in before it shows a page, and by then the link's # would be gone. */
export function useInviteHere(invite: string | undefined): Claim | "none" | undefined {
  const [linked, setLinked] = useState<Claim | "none">();
  useEffect(() => {
    const timer = setTimeout(() => setLinked(linkHere() ?? "none"));
    return () => clearTimeout(timer);
  }, []);
  return invite === undefined ? linked : { invite };
}

export function JoinCompany({ claim: here }: { readonly claim: Claim | "none" | undefined }) {
  const { status } = useRecord();
  const claim = here === "none" ? undefined : here;
  const key = claim && ("token" in claim ? claim.token : claim.invite);
  const found = useLoad(status === "live" ? key : undefined, async () =>
    claim ? lookAtInvite(claim) : ("gone" as const),
  );
  if (here === "none")
    return (
      <div className="clear">
        <Say>Open the link in your invite again to join.</Say>
      </div>
    );
  if (!claim || found === undefined)
    return (
      <div className="clear">
        <Say>Opening your invite…</Say>
      </div>
    );
  if (found === "gone" || found === "error")
    return (
      <div className="clear">
        <Say>
          {found === "gone"
            ? "This invite was used, withdrawn or has run out. Ask for a new one."
            : "This invite couldn't load. Try again in a moment."}
        </Say>
      </div>
    );
  return <Invitation key={key} claim={claim} invited={found} />;
}

function Invitation({ claim, invited }: { readonly claim: Claim; readonly invited: Invited }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const join = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const you = youOf(new FormData(event.currentTarget));
    setBusy(true);
    const done = await joinCompany(claim, you);
    setBusy(false);
    if ("error" in done) return setError(done.error);
    forget();
    await navigate({ to: "/c/$companyId", params: { companyId: done.value.id } });
  };
  const decline = async () => {
    setBusy(true);
    const done = await declineInvite(claim);
    setBusy(false);
    if ("error" in done) return setError(done.error);
    forget();
    await navigate({ to: "/" });
  };
  const { label, can } = ROLE_NAMES[invited.role];
  return (
    <section className="company-join">
      <h1>Join {invited.company}</h1>
      <p>
        As {/^[aeio]/i.test(label) ? "an" : "a"} {label.toLowerCase()}. {can}.
      </p>
      <div className="company-sees">
        <div>
          <h2>{invited.company} sees</h2>
          <ul>
            <li>What you type below</li>
            <li>What you change there</li>
            <li>Its owners see the email you sign in with</li>
          </ul>
        </div>
        <div>
          <h2>It never sees</h2>
          <ul>
            <li>Your own record and files</li>
            <li>What you ask your agents</li>
          </ul>
        </div>
      </div>
      <form className="fields company-form" onSubmit={(event) => void join(event)}>
        <YouFields email={invited.email} />
        <div className="decide">
          <button type="submit" className="primary" disabled={busy}>
            Join {invited.company}
          </button>
          <button type="button" disabled={busy} onClick={() => void decline()}>
            Decline
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
      </form>
    </section>
  );
}

export function StartCompany() {
  const { status } = useRecord();
  const navigate = useNavigate();
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const start = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = form.get("company");
    setBusy(true);
    const done = await startCompany(typeof name === "string" ? name.trim() : "", youOf(form));
    setBusy(false);
    if ("error" in done) return setError(done.error);
    await navigate({ to: "/c/$companyId", params: { companyId: done.value.id } });
  };
  return (
    <section className="company-join">
      <h1>Start a company</h1>
      <p>It gets a record of its own, apart from yours. You decide who joins and what they can do.</p>
      <form className="fields company-form" onSubmit={(event) => void start(event)}>
        <label htmlFor={id}>
          <span className="field-name">company name *</span>
          <input id={id} name="company" required maxLength={120} autoComplete="organization" />
        </label>
        <YouFields />
        <div className="decide">
          <button type="submit" className="primary" disabled={busy || status !== "live"}>
            Start it
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
      </form>
    </section>
  );
}
