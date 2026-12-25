import { headline } from "@kipi/core";
import type { Fields } from "@kipi/core";
import { Link, useLocation } from "@tanstack/react-router";
import { toast } from "../toast.tsx";
import { useId, useRef, useState } from "react";
import type { ReactNode, SubmitEvent } from "react";

import {
  addNote,
  approveWaiting,
  companyPath,
  decideProposal,
  declineWaiting,
  saveYou,
  useCompany,
} from "../companies.ts";
import type { CompanyNote, CompanyRecord, Done, Landed, YouChange } from "../companies.ts";
import { decodeResponse, errorOf, uploadedOf } from "../decode.ts";
import type { ProposalItem, Waiting } from "../decode.ts";
import { typeLabel, typeSpec } from "../fields.ts";
import { api, useRecord } from "../record.ts";
import { ApproveButton, Plan } from "./Approval.tsx";
import { CompanyField, filled, textOf, typedFields } from "./CompanyFields.tsx";
import { CompanyReminders } from "./CompanyReminders.tsx";
import { PageLoading } from "./Loading.tsx";
import { Say } from "./Say.tsx";
import { useAutoAnimate } from "@formkit/auto-animate/react";
import { LIST } from "../motion.ts";
import { useGlide } from "../tabrow.ts";
import { Unfold } from "./Unfold.tsx";

export const saidOf = (landed: Landed) => (landed === "waits" ? "Sent. An owner decides this one." : "Saved");

/** The order a company reads best in, and what each group is for while it is still empty. */
const GROUPS: ReadonlyArray<{ readonly type: string; readonly title: string; readonly empty: string }> = [
  { type: "Goal", title: "Goals", empty: "What the company is trying to reach. An owner accepts each one." },
  { type: "Project", title: "Projects", empty: "What each one is for and who leads it." },
  {
    type: "Contact",
    title: "Emails for forms",
    empty: "The company's shared addresses and what each is for, so an agent picks the right one.",
  },
  { type: "Company", title: "Profile", empty: "" },
  { type: "TeamMember", title: "Team", empty: "" },
  { type: "Metric", title: "Numbers", empty: "Customers, revenue or usage, each with its date." },
  { type: "Funding", title: "Funding", empty: "Rounds and grants. Only owners see these." },
  { type: "FormAnswer", title: "Answers to use again", empty: "What you do, why now, who the team is." },
  { type: "Application", title: "Applications", empty: "Accelerators, grants and other forms in progress." },
  { type: "Document", title: "Documents", empty: "Registration papers, contracts, decks." },
];
const LISTED = new Set(GROUPS.map(({ type }) => type));
/** Theirs to add elsewhere: a member's note by joining, a document by its file. The profile is already there. */
const NOT_ADDED = new Set(["Company", "TeamMember", "Document"]);

export function CompanyFrame({
  companyId,
  children,
}: {
  readonly companyId: string;
  readonly children: (company: CompanyRecord, reload: () => void) => ReactNode;
}) {
  const { status } = useRecord();
  const { company, reload } = useCompany(companyId, status === "live");
  if (company === undefined)
    return status === "offline" ? (
      <div className="clear">
        <Say>A company opens when you're online.</Say>
      </div>
    ) : (
      <PageLoading label="Opening the company" />
    );
  if (company === "gone")
    return (
      <div className="clear">
        <Say>No such company, or you aren't in it any more.</Say>
        <Link to="/">Back to your record</Link>
      </div>
    );
  if (company === "error")
    return (
      <div className="clear">
        <Say>This company couldn't load.</Say>
        <button type="button" onClick={reload}>
          Try again
        </button>
      </div>
    );
  return children(company, reload);
}

export function CompanyHead({
  company: { view },
  children,
}: {
  readonly company: CompanyRecord;
  readonly children?: ReactNode;
}) {
  const row = useRef<HTMLElement>(null);
  const pathname = useLocation({ select: (location) => location.pathname });
  useGlide(row, `company ${view.id}`, pathname);
  return (
    <header className="pane-head company-head">
      <h1>{view.name}</h1>
      <nav ref={row} data-tabs aria-label={view.name}>
        <Link to="/c/$companyId" params={{ companyId: view.id }} activeOptions={{ exact: true }}>
          Overview
        </Link>
        <Link to="/c/$companyId/people" params={{ companyId: view.id }}>
          People <span className="count">{view.members.length}</span>
        </Link>
      </nav>
      {children}
    </header>
  );
}

const reviewNote = ({ id, path, class: cls, data }: CompanyNote) => ({
  id,
  path,
  class: cls,
  data,
  body: "",
});

function Row({ note, company }: { readonly note: CompanyNote; readonly company: CompanyRecord }) {
  const [first, ...rest] = headline(reviewNote(note), company.manifest).split(" · ");
  return (
    <li className="item">
      <Link
        to="/c/$companyId/n/$noteId"
        params={{ companyId: company.view.id, noteId: note.id }}
        className="headline"
        data-line
      >
        {first || note.title}
      </Link>
      <span className="aside muted">
        {rest.join(" · ")}
        {note.class === "sensitive" && <span className="badge sensitive ml-2">owners only</span>}
      </span>
    </li>
  );
}

function AddForm({
  type,
  company,
  onDone,
}: {
  readonly type: string;
  readonly company: CompanyRecord;
  readonly onDone: (saved: boolean) => void;
}) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const fields = typedFields({ type }, company.manifest);
  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const title = form.get("title");
    setBusy(true);
    setError(undefined);
    const done = await addNote(
      company.view.id,
      type,
      typeof title === "string" ? title.trim() : "",
      filled(fields, form),
    );
    setBusy(false);
    if ("error" in done) return setError(done.error);
    toast.success(saidOf(done.value));
    onDone(true);
  };
  return (
    <form className="fields company-form" onSubmit={(event) => void submit(event)}>
      <label htmlFor={id}>
        <span className="field-name">name *</span>
        {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- the person just pressed Add to type here. */}
        <input id={id} name="title" required maxLength={120} autoComplete="off" autoFocus />
      </label>
      {fields.map((field) => (
        <CompanyField key={field.name} field={field} />
      ))}
      <div className="decide">
        <button type="submit" className="primary" disabled={busy}>
          Add
        </button>
        <button type="button" className="ghost" onClick={() => onDone(false)}>
          Cancel
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

function Upload({ company, reload }: { readonly company: CompanyRecord; readonly reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const upload = async (file: File) => {
    setBusy(true);
    setError(undefined);
    const res = await api(companyPath(company.view.id, "/record/files"), {
      method: "POST",
      headers: {
        "content-type": file.type || "application/octet-stream",
        "x-file-name": encodeURIComponent(file.name),
      },
      body: file,
    }).catch(() => undefined);
    const answer = res && (await decodeResponse(res, uploadedOf));
    setBusy(false);
    if (answer?.kind !== "ok")
      return setError(
        answer ? errorOf(answer, "The upload failed.") : "You're offline, so nothing was added.",
      );
    toast.success(company.view.role === "owner" ? `Added to ${company.view.name}` : "Sent to the owners");
    reload();
  };
  return (
    <div className="company-drop">
      <label className="add-file" data-busy={busy || undefined}>
        {busy ? "Adding…" : "Add a file"}
        <input
          type="file"
          className="sr-only"
          disabled={busy}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void upload(file);
          }}
        />
      </label>
      {company.view.role !== "owner" && (
        <p className="muted small">Files you add go to the owners. Only they can open them.</p>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

function Group({
  type,
  title,
  empty,
  notes,
  company,
  reload,
}: {
  readonly type: string;
  readonly title: string;
  readonly empty: string;
  readonly notes: ReadonlyArray<CompanyNote>;
  readonly company: CompanyRecord;
  readonly reload: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [list] = useAutoAnimate<HTMLUListElement>(LIST);
  const { role } = company.view;
  const adds = role !== "viewer" && !NOT_ADDED.has(type) && typeSpec(company.manifest, type) !== undefined;
  if (notes.length === 0 && (type === "Funding" ? role !== "owner" : !adds && type !== "Document"))
    return null;
  return (
    <section className="group">
      <h2>
        {title}
        {notes.length > 0 && <span className="count">{notes.length}</span>}
        {adds && !adding && (
          <span className="group-action">
            <button type="button" aria-label={`Add to ${title}`} onClick={() => setAdding(true)}>
              Add
            </button>
          </span>
        )}
      </h2>
      <Unfold open={adding}>
        <AddForm
          type={type}
          company={company}
          onDone={(saved) => {
            setAdding(false);
            if (saved) reload();
          }}
        />
      </Unfold>
      {notes.length === 0 && !adding && <p className="muted small">{empty}</p>}
      <ul ref={list}>
        {notes.map((note) => (
          <Row key={note.id} note={note} company={company} />
        ))}
      </ul>
      {type === "Document" && role !== "viewer" && <Upload company={company} reload={reload} />}
      {type === "Document" && role === "owner" && <CompanyReminders view={company.view} />}
    </section>
  );
}

function useDeciding(reload: () => void) {
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<Done<unknown>>, said: string) => {
    setBusy(true);
    setError(undefined);
    const done = await work();
    setBusy(false);
    if ("error" in done) return setError(done.error);
    toast.success(said);
    reload();
  };
  return { error, busy, run };
}

const whatOf = (items: ProposalItem["items"]) => {
  const [first] = items;
  const more = items.length > 1 ? ` and ${items.length - 1} more` : "";
  if (!first) return "A change";
  if (first.baseRev === 0) {
    const { type, title } = first.patch.fields;
    return `New ${typeLabel(textOf(type?.after)).toLowerCase() || "note"}: ${textOf(title?.after) || first.path}${more}`;
  }
  return `${first.patch.live?.after === false ? "Delete" : "A change to"} ${first.path}${more}`;
};

function ProposalCard({
  proposal,
  company,
  reload,
}: {
  readonly proposal: ProposalItem;
  readonly company: CompanyRecord;
  readonly reload: () => void;
}) {
  const { error, busy, run } = useDeciding(reload);
  const owner = company.view.role === "owner";
  return (
    <li className="proposal" data-card>
      <p className="who">{proposal.by}</p>
      <p className="what">{whatOf(proposal.items)}</p>
      <div className="approval">
        <Plan items={proposal.items} />
      </div>
      {owner ? (
        <div className="decide">
          <button
            type="button"
            className="primary"
            data-key="y"
            disabled={busy}
            onClick={() => void run(() => decideProposal(company.view, proposal.id, "accept"), "Accepted")}
          >
            Accept
          </button>
          <button
            type="button"
            data-key="x"
            disabled={busy}
            onClick={() =>
              void run(
                () => decideProposal(company.view, proposal.id, "reject"),
                "Rejected. Nothing changed.",
              )
            }
          >
            Reject
          </button>
        </div>
      ) : (
        <p className="muted small">Waits for an owner.</p>
      )}
      {error && <p role="alert">{error}</p>}
    </li>
  );
}

function ApprovalCard({
  plan,
  company,
  reload,
}: {
  readonly plan: Waiting;
  readonly company: CompanyRecord;
  readonly reload: () => void;
}) {
  const { error, busy, run } = useDeciding(reload);
  return (
    <li className="proposal" data-card>
      <p className="who">{plan.from}</p>
      <p className="what">{whatOf(plan.items)}</p>
      <div className="approval">
        <Plan items={plan.items} />
      </div>
      <div className="decide">
        {plan.stale ? (
          <p className="warn small">A note here changed since, so this can't land as shown. Reject it.</p>
        ) : (
          <ApproveButton
            primary
            hotkey
            approve={async () => {
              const approved = await approveWaiting(company.view.id, plan);
              if ("error" in approved) return approved;
              toast.success("Approved. Whoever asked sends it again.");
              reload();
              return undefined;
            }}
          />
        )}
        <button
          type="button"
          data-key="x"
          disabled={busy}
          onClick={() =>
            void run(() => declineWaiting(company.view.id, plan.approvalId), "Rejected. Nothing changed.")
          }
        >
          Reject
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </li>
  );
}

function YouForm({
  company,
  onSaved,
  onCancel,
}: {
  readonly company: CompanyRecord;
  readonly onSaved: () => void;
  readonly onCancel?: () => void;
}) {
  // As they were when the form opened: the page behind it reloads by itself.
  const [opened] = useState(() => company.view.members.find((member) => member.you));
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    const now = youOf(form);
    const changed: YouChange = {
      ...(now.name !== (opened?.name ?? "") && { name: now.name }),
      ...(now.email !== opened?.email && { email: now.email ?? null }),
      ...(now.position !== opened?.position && { position: now.position ?? null }),
    };
    const done = await saveYou(company.view.id, changed);
    setBusy(false);
    if ("error" in done) return setError(done.error);
    toast.success("Saved");
    onSaved();
  };
  return (
    <form className="fields company-form" onSubmit={(event) => void submit(event)}>
      <YouFields {...opened} />
      <div className="decide">
        <button type="submit" className="primary" disabled={busy}>
          Save
        </button>
        {onCancel && (
          <button type="button" className="ghost" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

const typed = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
};
export const youOf = (form: FormData) => {
  const [email, position] = [typed(form, "you-email"), typed(form, "you-position")];
  return { name: typed(form, "you-name"), ...(email && { email }), ...(position && { position }) };
};

export function YouFields({
  name = "",
  email = "",
  position = "",
}: {
  readonly name?: string;
  readonly email?: string;
  readonly position?: string;
}) {
  const id = useId();
  return (
    <>
      <label htmlFor={`${id}-name`}>
        <span className="field-name">your name *</span>
        <input id={`${id}-name`} name="you-name" defaultValue={name} required maxLength={120} />
      </label>
      <label htmlFor={`${id}-email`}>
        <span className="field-name">work email, for forms about you</span>
        <input
          id={`${id}-email`}
          name="you-email"
          type="email"
          defaultValue={email}
          placeholder="e.g. nadia@acme.example"
        />
      </label>
      <label htmlFor={`${id}-position`}>
        <span className="field-name">what you do there</span>
        <input id={`${id}-position`} name="you-position" defaultValue={position} maxLength={120} />
      </label>
    </>
  );
}

function FillAForm({ company }: { readonly company: CompanyRecord }) {
  const you = company.view.members.find((member) => member.you);
  const say = `Fill in this form for ${company.view.name} from Kipi: `;
  return (
    <section className="company-ask">
      <p>
        <strong>Fill in a form.</strong> Paste this to your agent with the form's link. Fields about you get{" "}
        {you?.email ? <strong>{you.email}</strong> : "your work email, once you add one"}. The rest get the
        company's.
      </p>
      <div className="decide">
        <code>{say}</code>
        <button
          type="button"
          onClick={() =>
            void navigator.clipboard.writeText(say).then(
              () => toast.success("Copied"),
              () => toast.error("Copying was blocked. Select the text instead."),
            )
          }
        >
          Copy
        </button>
      </div>
      <p className="muted small">
        An agent works here once you allow it on{" "}
        <a href="/account#connection-permissions">your account page</a>.
      </p>
    </section>
  );
}

export function CompanyHome({ companyId }: { readonly companyId: string }) {
  const [editing, setEditing] = useState(false);
  return (
    <CompanyFrame companyId={companyId}>
      {(company, reload) => {
        const { view, notes, proposals, approvals } = company;
        const you = view.members.find((member) => member.you);
        const profile = notes.find((note) => note.type === "Company");
        const line = textOf((profile?.data ?? ({} satisfies Fields))["one_liner"]);
        const shown = notes.filter((note) => note.type !== "Settings");
        const others = shown.filter((note) => !LISTED.has(note.type));
        return (
          <section className="overview company">
            <CompanyHead company={company}>
              {line && <p>{line}</p>}
              <p className="muted small">
                You're {you?.name ?? "in"}
                {you?.email && <>, {you.email}</>}.{" "}
                {!editing && (
                  <button type="button" className="ghost" onClick={() => setEditing(true)}>
                    {you?.email ? "Change" : "Add your work email"}
                  </button>
                )}
                {view.role === "owner" && view.members.length === 1 && (
                  <Link to="/c/$companyId/people" params={{ companyId }} className="ml-2">
                    Invite someone
                  </Link>
                )}
              </p>
              <Unfold open={editing}>
                <YouForm
                  company={company}
                  onSaved={() => {
                    setEditing(false);
                    reload();
                  }}
                  onCancel={() => setEditing(false)}
                />
              </Unfold>
            </CompanyHead>
            {proposals.length + approvals.length > 0 && (
              <section className="group">
                <h2>
                  {view.role === "owner" ? "Waiting for you" : "Waiting for an owner"}
                  <span className="count">{proposals.length + approvals.length}</span>
                </h2>
                <ul>
                  {approvals.map((plan) => (
                    <ApprovalCard key={plan.approvalId} plan={plan} company={company} reload={reload} />
                  ))}
                  {proposals.map((proposal) => (
                    <ProposalCard key={proposal.id} proposal={proposal} company={company} reload={reload} />
                  ))}
                </ul>
              </section>
            )}
            <FillAForm company={company} />
            {GROUPS.map(({ type, title, empty }) => (
              <Group
                key={type}
                type={type}
                title={title}
                empty={empty}
                notes={shown.filter((note) => note.type === type)}
                company={company}
                reload={reload}
              />
            ))}
            {[...Map.groupBy(others, (note) => note.type)].map(([type, own]) => (
              <Group
                key={type}
                type={type}
                title={typeLabel(type) || "Other notes"}
                empty=""
                notes={own}
                company={company}
                reload={reload}
              />
            ))}
          </section>
        );
      }}
    </CompanyFrame>
  );
}
