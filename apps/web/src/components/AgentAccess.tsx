// "Your Claude" in a file's rail (#231): for one of the person's connections at a time, what keeps it from the file
// and the step that moves it on, then the prompt that points their Claude at the note by id. The record decides all
// of it (packages/base handoff.ts), handoff.ts turns that into steps, and this only draws them and sends the person's
// choices back.
import { CheckCircle, Circle } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";

import { sign } from "../approve.ts";
import { ready, SENSITIVE_EXAMPLES, showsConnections, stepsFor, unreachable } from "../handoff.ts";
import type { Access, HandoffView, Step } from "../handoff.ts";
import { calm } from "../motion.ts";
import { api, useRecord } from "../record.ts";
import type { FileItem } from "../record.ts";
import { ApproveButton } from "./Approval.tsx";

const DAY = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
const MINUTE = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/** A connection by its name and the day it connected. */
const day = (c: Access) => `${c.name}, connected ${DAY.format(c.connectedAt)}`;

/**
 * Each connection as the person tells it from another of the same app: its name and the day it connected, or the
 * minute when two of one app connected the same day.
 */
function labelsOf(connections: ReadonlyArray<Access>): ReadonlyMap<string, string> {
  const counts = new Map<string, number>();
  for (const c of connections) counts.set(day(c), (counts.get(day(c)) ?? 0) + 1);
  return new Map(
    connections.map((c) => [
      c.id,
      (counts.get(day(c)) ?? 0) > 1 ? `${c.name}, connected ${MINUTE.format(c.connectedAt)}` : day(c),
    ]),
  );
}

/** Posts to a site route; a 409 names the challenge the person's passkey signs. */
async function post(path: string, body: object) {
  const res = await api(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => undefined);
  const answer: unknown = await res?.json().catch(() => ({}));
  const said = typeof answer === "object" && answer !== null ? answer : {};
  return {
    ok: res?.ok === true,
    challenge:
      res?.status === 409 && "challenge" in said && typeof said.challenge === "string"
        ? said.challenge
        : undefined,
    error: "error" in said && typeof said.error === "string" ? said.error : "That didn't save.",
  };
}

/** The section's frame, drawn while the record answers too, so its heading never jumps in. */
function Section({ children }: { readonly children?: React.ReactNode }) {
  return (
    <section className="fields" aria-label="Your Claude">
      <h2>Your Claude</h2>
      {children}
    </section>
  );
}

/** The checklist: each step done or waiting, with the one control the person can use there. */
function Steps({
  steps,
  grant,
  retry,
}: {
  readonly steps: ReadonlyArray<Step>;
  readonly grant: () => void;
  readonly retry: () => void;
}) {
  return (
    <ol className="m-0 mt-1 grid list-none gap-2 p-0">
      {steps.map((step) => (
        <li key={step.title} className="grid grid-cols-[16px_minmax(0,1fr)] gap-1.5">
          {step.done ? (
            <CheckCircle size={15} weight="fill" className="mt-0.5 text-ok" aria-label="Done" />
          ) : (
            <Circle size={15} className="mt-0.5 text-warn" aria-label="Waiting" />
          )}
          <div className="min-w-0">
            <div className="font-medium">{step.title}</div>
            {step.detail && <div className="small muted">{step.detail}</div>}
            {step.action === "grant" && (
              <button type="button" className="primary mt-1" onClick={grant}>
                Let it see sensitive notes
              </button>
            )}
            {step.action === "retry" && (
              <button type="button" className="mt-1" onClick={retry}>
                Read it again
              </button>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

export function AgentAccess({ noteId, file }: { readonly noteId: string; readonly file: FileItem }) {
  const { files, status } = useRecord();
  const offline = status !== "live";
  const [view, setView] = useState<HandoffView | "offline" | "error">();
  const [picked, setPicked] = useState<string>();
  const [asked, setAsked] = useState<{ readonly id: string; readonly challenge: string }>();
  const grant = useRef<HTMLDivElement>(null);
  // The passkey step opens under the checklist, often below a phone's fold: bring it into view and onto its button.
  useEffect(() => {
    if (!asked) return;
    grant.current?.scrollIntoView({ block: "nearest", behavior: calm() ? "auto" : "smooth" });
    grant.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [asked]);
  const [message, setMessage] = useState<string>();
  const [copied, setCopied] = useState(false);
  // Bumped after the person changes something here; the file list moving says the record changed the file.
  const [changes, setChanges] = useState(0);
  useEffect(() => {
    if (offline) {
      setView(undefined);
      setAsked(undefined);
      setMessage(undefined);
      return;
    }
    let current = true;
    void api(`/api/notes/${noteId}/handoff`)
      .then(
        async (res): Promise<HandoffView | "error"> =>
          res.ok ? await res.json().catch(() => "error" as const) : "error",
        () => "offline" as const,
      )
      .then((answer) => current && setView(answer));
    return () => {
      current = false;
    };
  }, [noteId, file.sha256, files, changes, offline]);

  if (offline || view === "offline" || view === "error")
    return (
      <Section>
        <p className="small muted">
          {offline || view === "offline"
            ? "What your agents can reach shows once you're online."
            : "What your agents can reach couldn't load. Reload the page to try again."}
        </p>
      </Section>
    );

  if (view === undefined) return <Section />;
  const reload = () => setChanges((n) => n + 1);
  const allow = async (id: string, on: boolean) => {
    setAsked(undefined);
    setMessage(undefined);
    const sent = await post(`/api/connections/${id}/sensitive`, { on });
    if (sent.challenge) return setAsked({ id, challenge: sent.challenge });
    if (!sent.ok) setMessage(sent.error);
    reload();
  };
  const approve = async () => {
    if (!asked) return undefined;
    const signed = await sign(asked.challenge);
    if ("error" in signed) return signed;
    const sent = await post(`/api/connections/${asked.id}/sensitive`, {
      on: true,
      challenge: signed.challenge,
    });
    // A refused answer (the connection changed since the challenge) needs a fresh one, so start over.
    setAsked(undefined);
    setMessage(sent.ok ? undefined : sent.error);
    reload();
    return undefined;
  };
  const retry = async () => {
    const sent = await post(`/api/files/${file.sha256}/retry`, {});
    setMessage(sent.ok ? undefined : sent.error);
    reload();
  };

  // With more than one, the person picks: granting the wrong one would show another device their sensitive notes.
  const only = view.connections.length === 1 ? view.connections[0] : undefined;
  const connection = view.connections.find((c) => c.id === picked) ?? only;
  const labels = labelsOf(view.connections);
  const steps = stepsFor(view.reach, connection);
  const checklist = (
    <>
      <Steps
        steps={steps}
        grant={() => connection && void allow(connection.id, true)}
        retry={() => void retry()}
      />
      {message && <p role="alert">{message}</p>}
    </>
  );
  // A file no agent can get anything of says so, with no one to pick or connect for it, unless a connection sees
  // sensitive notes: then the picker stays, for the way to stop it.
  if (!showsConnections(view)) return <Section>{checklist}</Section>;
  if (view.connections.length === 0)
    return (
      <Section>
        <p className="small muted">
          No agent is connected. <a href="/account#connect-agent">Connect one</a> to hand it this file.
        </p>
        {checklist}
      </Section>
    );
  const picker = (
    <label>
      <span>Connection</span>
      <select
        value={connection?.id ?? ""}
        onChange={(event) => {
          setPicked(event.currentTarget.value);
          setAsked(undefined);
          setMessage(undefined);
          setCopied(false);
        }}
      >
        {!connection && (
          <option value="" disabled>
            Choose one
          </option>
        )}
        {view.connections.map((c) => (
          <option key={c.id} value={c.id}>
            {labels.get(c.id)}
          </option>
        ))}
      </select>
    </label>
  );
  if (!connection)
    return (
      <Section>
        {picker}
        <p className="small muted">
          {unreachable(view.reach)
            ? "Pick one to stop it seeing sensitive notes."
            : "Pick the agent to hand this file to."}
        </p>
        {checklist}
      </Section>
    );
  const prompt = ready(steps, view.prompt) ? view.prompt : undefined;
  // Text that is only in search: the person ends the prompt with what they need.
  const ask = view.reach.via === "text" && !view.reach.whole;
  return (
    <Section>
      {picker}
      <p className="small muted">
        {connection.lastUsed === null
          ? "It hasn't used your record yet."
          : `Last used ${DAY.format(connection.lastUsed)}.`}
      </p>
      {checklist}
      {connection.selected === false && <a href="/account#connection-permissions">Choose notes</a>}
      {/* Only while the grant is still the step to take: another tab may have granted it, or the file left reach. */}
      {asked?.id === connection.id && steps.some((step) => step.action === "grant") && (
        <div className="approval" role="status" ref={grant}>
          <p>
            This lets {labels.get(connection.id)} see{" "}
            {connection.selected
              ? "sensitive notes and eligible file text within its selection. Saved secrets stay private."
              : `every sensitive note, ${SENSITIVE_EXAMPLES}, eligible file text and saved secret names. Direct reads of secret values stay off. A fill by name still requires you to press Fill on the saved domain.`}
          </p>
          <ApproveButton approve={approve} />
        </div>
      )}
      {prompt && (
        <div className="mt-2 grid gap-1.5">
          <p className="m-0 rounded-md border border-line bg-raised p-2 font-mono text-xs break-words">
            {prompt}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                void navigator.clipboard.writeText(prompt).then(
                  () => setCopied(true),
                  () => setCopied(false),
                )
              }
            >
              {copied ? "Copied" : "Copy prompt"}
            </button>
            <span className="small muted">
              {ask ? "Add what you need at the end. " : ""}Names the note, not your file's name.
            </span>
          </div>
        </div>
      )}
      {connection.sensitive && (
        <button
          type="button"
          className="mt-2 justify-self-start"
          onClick={() => void allow(connection.id, false)}
        >
          Stop it seeing sensitive notes
        </button>
      )}
    </Section>
  );
}
