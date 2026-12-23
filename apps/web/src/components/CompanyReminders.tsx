import { useCallback, useEffect, useId, useRef, useState } from "react";

import { companyReminders } from "../companies.ts";
import type { CompanyView } from "../companies.ts";
import { Switch } from "./Switch.tsx";

const NAMED = 3;
const names = new Intl.ListFormat("en");

/** Who gets the email, by name while they are few. */
function ownersOf({ members }: CompanyView): string {
  const owners = members.filter((member) => member.role === "owner");
  return owners.length > NAMED
    ? `all ${owners.length} owners`
    : names.format(owners.map((owner) => (owner.you ? "you" : (owner.name ?? owner.account ?? "an owner"))));
}

/** The one switch for a company's expiry emails, under its documents. Only an owner has it. */
export function CompanyReminders({ view }: { readonly view: CompanyView }) {
  const id = useId();
  const [on, setOn] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // Only the answer to the newest request counts: the page may ask again while a change is on its way.
  const newest = useRef(0);
  const show = useCallback((asked: number, done: Awaited<ReturnType<typeof companyReminders>>) => {
    if (asked !== newest.current) return;
    setError("error" in done ? done.error : undefined);
    if ("value" in done) setOn(done.value.on);
  }, []);
  // `view` is new each time the page reloads the company, when another owner may have changed this.
  useEffect(() => {
    const asked = ++newest.current;
    void companyReminders(view.id).then((done) => show(asked, done));
  }, [view, show]);

  const toggle = async (next: boolean) => {
    setBusy(true);
    const done = await companyReminders(view.id, next);
    // Newer than anything asked while it was on its way, which may have been answered before it was saved.
    show(++newest.current, done);
    setBusy(false);
  };

  return (
    <>
      {on !== undefined && (
        <div className="company-reminders">
          <label htmlFor={id}>
            <strong>Email owners before one expires</strong>
            <span className="small">
              60, 30 and 7 days before, and on the day. Goes to {ownersOf(view)}. Owners-only documents are
              counted, not named.
            </span>
          </label>
          <Switch id={id} checked={on} disabled={busy} onCheckedChange={(next) => void toggle(next)} />
        </div>
      )}
      {error && (
        <p className="small" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
