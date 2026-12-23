import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";

import { sign } from "../approve.ts";
import { ApproveButton, FIRST_APPROVAL } from "../components/Approval.tsx";
import { ask } from "../ask.ts";
import type { Fill } from "../decode.ts";
import { fillsOf } from "../decode.ts";
import { useLoad } from "../load.ts";
import { useOnline } from "../record.ts";

const text = (value: unknown) => (typeof value === "string" ? value : "");

export const Route = createFileRoute("/fill")({
  validateSearch: (search) => ({
    id: text(search["id"]),
    host: text(search["host"]),
  }),
  component: FillPasskey,
});

function FillPasskey() {
  const online = useOnline();
  const { id, host } = Route.useSearch();
  const [signed, setSigned] = useState(false);
  const loaded = useLoad<Fill | "error" | "gone" | "signed-out" | "offline">(
    id && host && online && !signed ? JSON.stringify([id, host]) : undefined,
    async (signal) => {
      const url = new URLSearchParams({ url: `https://${host}/` });
      const answer = await ask(`/api/fills?${url}`, { signal }, fillsOf);
      if (answer.kind === "offline") return "offline";
      if (answer.kind === "refused") return answer.status === 401 ? "signed-out" : "error";
      return answer.value.find((item) => item.id === id) ?? "gone";
    },
  );
  const fill = !id || !host ? "gone" : !online ? "offline" : loaded;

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
      {signed && id && host ? (
        <p className="ok">
          Approved. The extension is filling the page now; check it, then submit it yourself.
        </p>
      ) : fill === undefined ? (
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
            <a href="/record">Back to your record</a>
          </p>
        </>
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
