import { labelsOf } from "@kipi/core";
import { CheckCircle, Circle } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState } from "react";

import { sign } from "../approve.ts";
import { ready, SENSITIVE_EXAMPLES, showsConnections, stepsFor, unreachable } from "../handoff.ts";
import type { HandoffView, Step } from "../handoff.ts";
import { calm } from "../motion.ts";
import { ask, errorOf, jsonPost } from "../ask.ts";
import { handoffViewOf } from "../decode.ts";
import { useLoad } from "../load.ts";
import { useRecord } from "../record.ts";
import type { FileItem } from "../record.ts";
import { ApproveButton } from "./Approval.tsx";
import { Pick } from "./Pick.tsx";
import { TextMorph } from "torph/react";
import { WORDS } from "../motion.ts";

const DAY = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });

async function post(path: string, body: object) {
  const answer = await ask(path, jsonPost(body));
  return {
    ok: answer.kind === "ok",
    challenge:
      answer.kind === "refused" && answer.status === 409 && "challenge" in answer
        ? answer.challenge
        : undefined,
    error: answer.kind === "ok" ? undefined : errorOf(answer, "That didn't save."),
  };
}

function Section({ children }: { readonly children?: React.ReactNode }) {
  return (
    <section className="fields" aria-label="Your AI">
      <h2>Your AI</h2>
      {children}
    </section>
  );
}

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

/** What an AI can do with a file, once there is one. Until then, only that one could help. */
export function AgentAccess({
  noteId,
  file,
  children,
}: {
  readonly noteId: string;
  readonly file: FileItem;
  /** What else is about an AI alone, so it waits for one too. */
  readonly children?: React.ReactNode;
}) {
  const { files, status } = useRecord();
  const offline = status !== "live";
  const [picked, setPicked] = useState<string>();
  const [asked, setAsked] = useState<{ readonly id: string; readonly challenge: string }>();
  const grant = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!asked) return;
    grant.current?.scrollIntoView({ block: "nearest", behavior: calm() ? "auto" : "smooth" });
    grant.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [asked]);
  const [message, setMessage] = useState<string>();
  const [copied, setCopied] = useState(false);
  const [changes, setChanges] = useState(0);
  const key = useMemo(
    () => ({ noteId, sha256: file.sha256, files, changes }),
    [noteId, file.sha256, files, changes],
  );
  const view = useLoad<HandoffView | "offline" | "error">(
    offline ? undefined : key,
    async (signal) => {
      const answer = await ask(`/api/notes/${noteId}/handoff`, { signal }, handoffViewOf);
      if (answer.kind === "offline") return "offline";
      return answer.kind === "ok" ? answer.value : "error";
    },
    offline ? undefined : `${noteId}:${file.sha256}`,
  );
  if (offline && asked) setAsked(undefined);
  if (offline && message !== undefined) setMessage(undefined);

  if (offline || view === "offline" || view === "error")
    return (
      <Section>
        <p className="small muted">
          {offline || view === "offline"
            ? "What your AI can reach shows once you're online."
            : "What your AI can reach couldn't load. Reload the page to try again."}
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
  if (view.connections.length === 0)
    return unreachable(view.reach) ? null : (
      <Section>
        <p className="muted">
          Claude can fill this in from the page. <a href="/account#with-claude">Connect Claude</a>
        </p>
      </Section>
    );
  if (!showsConnections(view))
    return (
      <>
        {children}
        <Section>{checklist}</Section>
      </>
    );
  const picker = (
    <label htmlFor="agent-connection">
      <span>Which one</span>
      <Pick
        id="agent-connection"
        {...(connection && { value: connection.id })}
        options={view.connections.map((c) => ({ value: c.id, label: labels.get(c.id) ?? c.id }))}
        onPick={(id) => {
          setPicked(id);
          setAsked(undefined);
          setMessage(undefined);
          setCopied(false);
        }}
      />
    </label>
  );
  if (!connection)
    return (
      <>
        {children}
        <Section>
          {picker}
          <p className="small muted">
            {unreachable(view.reach)
              ? "Pick one to stop it seeing sensitive notes."
              : "Pick the AI to hand this file to."}
          </p>
          {checklist}
        </Section>
      </>
    );
  const prompt = ready(steps, view.prompt) ? view.prompt : undefined;
  const partial = view.reach.via === "text" && !view.reach.whole;
  return (
    <>
      {children}
      <Section>
        {picker}
        <p className="small muted">
          {connection.lastUsed === null
            ? "It hasn't used your record yet."
            : `Last used ${DAY.format(connection.lastUsed)}.`}
        </p>
        {checklist}
        {connection.selected === false && <a href="/account#connection-permissions">Choose notes</a>}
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
                <TextMorph {...WORDS}>{copied ? "Copied" : "Copy prompt"}</TextMorph>
              </button>
              <span className="small muted">
                {partial ? "Add what you need at the end. " : ""}Names the note, not your file's name.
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
    </>
  );
}
