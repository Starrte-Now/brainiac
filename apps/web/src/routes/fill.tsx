import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState, useSyncExternalStore } from "react";

import { sign } from "../approve.ts";
import { ApproveButton, FIRST_APPROVAL } from "../components/Approval.tsx";
import { api } from "../record.ts";

interface Fill {
  readonly id: string;
  readonly fields: ReadonlyArray<{ readonly field: string } & ({ value: string } | { secret: string })>;
  readonly challenge?: string;
}

const text = (value: unknown) => (typeof value === "string" ? value : "");

export const Route = createFileRoute("/fill")({
  validateSearch: (search) => ({
    id: text(search["id"]),
    host: text(search["host"]),
  }),
  component: FillPasskey,
});

function subscribeOnline(changed: () => void) {
  window.addEventListener("online", changed);
  window.addEventListener("offline", changed);
  return () => {
    window.removeEventListener("online", changed);
    window.removeEventListener("offline", changed);
  };
}

function FillPasskey() {
  const online = useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => false,
  );
  const { id, host } = Route.useSearch();
  const [fill, setFill] = useState<Fill | "error" | "gone" | "signed-out" | "offline">();
  const [signed, setSigned] = useState(false);
  useEffect(() => {
    if (!id || !host) return setFill("gone");
    if (signed) return;
    if (!online) return setFill("offline");
    const request = new AbortController();
    setFill(undefined);
    void api(`/api/fills?${new URLSearchParams({ url: `https://${host}/` })}`, { signal: request.signal })
      .then(async (res) => {
        if (request.signal.aborted) return;
        if (res.status === 401) return setFill("signed-out");
        const body: unknown = res.ok ? await res.json().catch(() => undefined) : undefined;
        if (request.signal.aborted) return;
        const fills: Array<unknown> | undefined =
          typeof body === "object" && body !== null && "fills" in body && Array.isArray(body.fills)
            ? body.fills
            : undefined;
        if (!fills) return setFill("error");
        const found = fills.find(
          (f): f is Fill => typeof f === "object" && f !== null && "id" in f && f.id === id && "fields" in f,
        );
        if (!request.signal.aborted) setFill(found ?? "gone");
      })
      .catch(() => {
        if (!request.signal.aborted) setFill("offline");
      });
    return () => request.abort();
  }, [id, host, online, signed]);

  const approve = async () => {
    if (typeof fill !== "object" || fill.challenge === undefined)
      return { error: "This fill doesn't need your passkey. Press Fill in the extension again." };
    const answer = await sign(fill.challenge);
    if ("error" in answer) return answer;
    postMessage({ type: "kipi:fill-signed", fill: id, challenge: answer.challenge }, location.origin);
    setSigned(true);
    return undefined;
  };

  return (
    <main className="fill-passkey">
      <h1>{host ? `Fill on ${host}` : "Fill a form"}</h1>
      {fill === undefined ? (
        <p className="muted">Loading…</p>
      ) : fill === "signed-out" ? (
        <p>
          <a href={`/sign-in?next=${encodeURIComponent(location.pathname + location.search)}`}>Sign in</a> to
          approve this fill.
        </p>
      ) : fill === "offline" || fill === "error" ? (
        <>
          <p className="error">
            {fill === "error" ? "This fill couldn't load." : "Kipi can't be reached. Check you're online."}
          </p>
          {online && (
            <button type="button" onClick={() => location.reload()}>
              Try again
            </button>
          )}
        </>
      ) : fill === "gone" ? (
        <>
          <p className="muted">
            {id && host
              ? "This fill ran out or was used. Ask your agent to start it again."
              : "There's no fill here. Press Fill in the Kipi extension on the form's page."}
          </p>
          <p>
            <a href="/">Back to your record</a>
          </p>
        </>
      ) : signed ? (
        <p className="ok">
          Approved. The extension is filling the page now; check it, then submit it yourself.
        </p>
      ) : (
        <>
          <p className="muted">
            Your agent asked to fill this form. Your secrets go only into the page on {host}, and only this
            once.
          </p>
          <ul className="plan">
            {fill.fields.map((field) => (
              <li key={field.field}>
                <span>{field.field}</span>
                <span className="muted">
                  {"secret" in field ? `from your vault: ${field.secret}` : field.value}
                </span>
              </li>
            ))}
          </ul>
          <ApproveButton approve={approve} online={online} />
          <p className="muted small">{FIRST_APPROVAL}</p>
        </>
      )}
    </main>
  );
}
