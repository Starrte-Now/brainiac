import { useEffect, useId, useState } from "react";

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
  useEffect(() => {
    let here = true;
    void companyReminders(view.id).then((done) => {
      if (!here) return;
      if ("error" in done) setError(done.error);
      else setOn(done.value.on);
    });
    return () => {
      here = false;
    };
  }, [view.id]);

  const toggle = async (next: boolean) => {
    setBusy(true);
    const done = await companyReminders(view.id, next);
    setBusy(false);
    setError("error" in done ? done.error : undefined);
    if ("value" in done) setOn(done.value.on);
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
