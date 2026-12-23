import { isRole, ROLES } from "@kipi/core";
import type { Role } from "@kipi/core";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "@yusufceng1z/ding-react";
import { useId, useState } from "react";
import type { SubmitEvent } from "react";

import { leaveCompany, removeMember, ROLE_NAMES, sendInvite, setRole, withdrawInvite } from "../companies.ts";
import type { CompanyMember, CompanyRecord, Done } from "../companies.ts";
import { CompanyFrame, CompanyHead } from "./Company.tsx";

const day = (at: number) => new Date(at).toLocaleDateString(undefined, { dateStyle: "medium" });

function RoleSelect({
  id,
  name,
  value,
  disabled,
  onChange,
}: {
  readonly id?: string;
  readonly name?: string;
  readonly value: Role;
  readonly disabled?: boolean;
  readonly onChange: (role: Role) => void;
}) {
  return (
    <select
      id={id}
      name={name}
      value={value}
      disabled={disabled}
      aria-label={id ? undefined : "Role"}
      onChange={(event) => {
        const role = event.currentTarget.value;
        if (isRole(role)) onChange(role);
      }}
    >
      {ROLES.map((role) => (
        <option key={role} value={role}>
          {ROLE_NAMES[role].label}
        </option>
      ))}
    </select>
  );
}

function MemberRow({
  member,
  company,
  reload,
}: {
  readonly member: CompanyMember;
  readonly company: CompanyRecord;
  readonly reload: () => void;
}) {
  const navigate = useNavigate();
  const { view } = company;
  const owner = view.role === "owner";
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [going, setGoing] = useState(false);
  const run = async (work: () => Promise<Done<unknown>>, after: () => void) => {
    setBusy(true);
    const done = await work();
    setBusy(false);
    setError("error" in done ? done.error : undefined);
    if ("value" in done) after();
  };
  const name = member.name ?? member.account ?? "Someone";
  const contact = [member.position, member.email].filter(Boolean).join(" · ");
  return (
    <li className="member">
      <div>
        <strong>{name}</strong>
        {member.you && <span className="muted"> (you)</span>}
        <div className="muted small">{contact || "No work email yet"}</div>
        {member.account && member.account !== member.email && (
          <div className="muted small">Signs in as {member.account}</div>
        )}
      </div>
      {owner ? (
        <RoleSelect
          value={member.role}
          disabled={busy}
          onChange={(role) => void run(() => setRole(view.id, member.id, role), reload)}
        />
      ) : (
        <span>{ROLE_NAMES[member.role].label}</span>
      )}
      <div className="decide">
        {going ? (
          <>
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() =>
                void (member.you
                  ? run(
                      () => leaveCompany(view.id),
                      () => void navigate({ to: "/" }),
                    )
                  : run(() => removeMember(view.id, member.id), reload))
              }
            >
              {member.you ? "Leave" : "Remove"}
            </button>
            <button type="button" className="ghost" onClick={() => setGoing(false)}>
              Keep
            </button>
          </>
        ) : (
          (member.you || owner) && (
            <button type="button" className="ghost" onClick={() => setGoing(true)}>
              {member.you ? "Leave" : "Remove"}
            </button>
          )
        )}
      </div>
      {going && (
        <p className="small">
          {member.you ? "You lose" : `${name} loses`} access at once. What {member.you ? "you" : "they"} added
          stays in {view.name}.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </li>
  );
}

function InviteForm({ company, reload }: { readonly company: CompanyRecord; readonly reload: () => void }) {
  const id = useId();
  const [role, setRoleTo] = useState<Role>("editor");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [sent, setSent] = useState<{
    readonly link: string;
    readonly mailed: boolean;
    readonly to: string;
  }>();
  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const email = new FormData(form).get("email");
    if (typeof email !== "string") return;
    setBusy(true);
    setError(undefined);
    setSent(undefined);
    const done = await sendInvite(company.view.id, email.trim(), role);
    setBusy(false);
    if ("error" in done) return setError(done.error);
    setSent({ ...done.value, to: email.trim() });
    form.reset();
    reload();
  };
  return (
    <section className="group">
      <h2>Invite someone</h2>
      <form className="fields company-form" onSubmit={(event) => void submit(event)}>
        <label htmlFor={`${id}-email`}>
          <span className="field-name">their email</span>
          <input
            id={`${id}-email`}
            name="email"
            type="email"
            required
            autoComplete="off"
            placeholder="e.g. tomas@acme.example"
          />
        </label>
        <label htmlFor={`${id}-role`}>
          <span className="field-name">what they can do</span>
          <RoleSelect id={`${id}-role`} value={role} onChange={setRoleTo} />
        </label>
        <p className="muted small">{ROLE_NAMES[role].can}. They join with their own Kipi account.</p>
        <div className="decide">
          <button type="submit" className="primary" disabled={busy}>
            Invite with your passkey
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
      </form>
      {sent && (
        <div className="company-ask" role="status">
          <p>
            {sent.mailed
              ? `Emailed to ${sent.to}. The same link:`
              : `Not emailed. Send ${sent.to} this link:`}
          </p>
          <div className="decide">
            <code>{sent.link}</code>
            <button
              type="button"
              onClick={() =>
                void navigator.clipboard.writeText(sent.link).then(
                  () => toast.success("Copied"),
                  () => toast.error("Copying was blocked. Select the link instead."),
                )
              }
            >
              Copy
            </button>
          </div>
          <p className="muted small">It works once, for 7 days, and is shown only now.</p>
        </div>
      )}
    </section>
  );
}

export function CompanyPeople({ companyId }: { readonly companyId: string }) {
  return (
    <CompanyFrame companyId={companyId}>
      {(company, reload) => {
        const { view } = company;
        return (
          <section className="overview company">
            <CompanyHead company={company} />
            <section className="group">
              <h2>
                People <span className="count">{view.members.length}</span>
              </h2>
              <ul>
                {view.members.map((member) => (
                  <MemberRow key={member.id} member={member} company={company} reload={reload} />
                ))}
              </ul>
            </section>
            {view.invites.length > 0 && (
              <section className="group">
                <h2>
                  Invited <span className="count">{view.invites.length}</span>
                </h2>
                <ul>
                  {view.invites.map((invite) => (
                    <li key={invite.id} className="member">
                      <div>
                        <strong>{invite.email}</strong>
                        <div className="muted small">Runs out {day(invite.expiresAt)}</div>
                      </div>
                      <span>{ROLE_NAMES[invite.role].label}</span>
                      <div className="decide">
                        <button
                          type="button"
                          className="ghost"
                          onClick={() =>
                            void withdrawInvite(view.id, invite.id).then((done) => {
                              if ("error" in done) toast.error(done.error);
                              reload();
                            })
                          }
                        >
                          Withdraw
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {view.role === "owner" && <InviteForm company={company} reload={reload} />}
            <section className="group">
              <h2>What each role can do</h2>
              <dl className="company-roles">
                {ROLES.map((role) => (
                  <div key={role}>
                    <dt>{ROLE_NAMES[role].label}</dt>
                    <dd>{ROLE_NAMES[role].can}</dd>
                  </div>
                ))}
              </dl>
            </section>
          </section>
        );
      }}
    </CompanyFrame>
  );
}
