import { ulid } from "@kipi/core";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useId, useState } from "react";
import type { SubmitEvent } from "react";

import { ask, errorOf, jsonPost } from "../ask.ts";
import { stringField } from "../decode.ts";
import { arrival, reachable, useRecord } from "../record.ts";
import { toast } from "../toast.tsx";
import { choicesOf, kindsToType, typedNote } from "../typing.ts";
import type { Asked } from "../typing.ts";
import { Pick } from "./Pick.tsx";

type Kind = ReturnType<typeof kindsToType>[number];

const INPUTS = { text: "text", number: "text", date: "date", month: "month" } as const;

function Answer({
  asked,
  type,
  problem,
  first,
}: {
  readonly asked: Asked;
  readonly type: string;
  readonly problem: string | undefined;
  readonly first: boolean;
}) {
  const { manifest } = useRecord();
  const id = useId();
  const { name, label, as, example, optional, hint } = asked;
  return (
    <div className="answer">
      <label htmlFor={id}>
        {label}
        {optional && <small> (optional)</small>}
      </label>
      {as === "choice" ? (
        <Pick id={id} name={name} label={label} options={choicesOf(manifest, type, name)} />
      ) : (
        <input
          id={id}
          name={name}
          type={INPUTS[as]}
          inputMode={as === "number" ? "decimal" : undefined}
          // A browser with no month picker shows a plain box, which has to say what goes in it.
          placeholder={as === "month" ? "2025-09" : example && `e.g. ${example}`}
          autoComplete="off"
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- the kind was just pressed to be typed into.
          autoFocus={first}
          aria-invalid={problem !== undefined || undefined}
          aria-describedby={problem ? `${id}-problem` : undefined}
        />
      )}
      {hint && <small>{hint}</small>}
      {problem && (
        <span className="error" id={`${id}-problem`} role="alert">
          {problem}
        </span>
      )}
    </div>
  );
}

function TypedForm({ kind }: { readonly kind: Kind }) {
  const { manifest, status } = useRecord();
  const navigate = useNavigate();
  // The same thing sent again after a lost answer is still one thing.
  const [id] = useState(() => ulid());
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState<{ readonly field: string; readonly problem: string }>();
  const online = reachable(status);
  const keep = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const given = Object.fromEntries(
      [...new FormData(event.currentTarget)].flatMap(([name, value]) =>
        typeof value === "string" ? [[name, value]] : [],
      ),
    );
    const typed = typedNote(manifest, kind, given, id);
    if ("problem" in typed) return setWrong(typed);
    setWrong(undefined);
    setBusy(true);
    const kept = await ask("/api/notes", jsonPost({ id, ...typed }), stringField("noteId"));
    if (kept.kind !== "ok") {
      setBusy(false);
      return setWrong({ field: "", problem: errorOf(kept, "That didn't save. It's still here.") });
    }
    await arrival(id);
    toast.success("Kept in your record");
    await navigate({ to: "/n/$noteId", params: { noteId: id } });
  };
  return (
    // What's missing is said in words of ours, beside the box it's about.
    <form noValidate onSubmit={(event) => void keep(event)}>
      {kind.asks.map((asked, index) => (
        <Answer
          key={asked.name}
          asked={asked}
          type={kind.type}
          first={index === 0}
          problem={wrong?.field === asked.name ? wrong.problem : undefined}
        />
      ))}
      <button type="submit" className="primary" disabled={busy || !online}>
        {busy ? "Keeping it…" : online ? "Keep it" : "Go online to keep it"}
      </button>
      {wrong?.field === "" && <p role="alert">{wrong.problem}</p>}
    </form>
  );
}

/** A fact typed in by hand: what kind of thing it is, then the few details it's no use without. */
export function TypeIn() {
  const { manifest } = useRecord();
  const { kind: picked } = useSearch({ strict: false });
  const kinds = kindsToType(manifest);
  const kind = kinds.find(({ type }) => type === picked);
  return (
    <section className="type-in">
      <h1>Type it in</h1>
      <p>What do you want to add?</p>
      <nav aria-label="Kinds" className="type-in-kinds">
        {kinds.map(({ type, label }) => (
          <Link
            key={type}
            to="/new"
            search={{ kind: type }}
            replace
            aria-current={type === kind?.type ? "page" : undefined}
          >
            {label}
          </Link>
        ))}
      </nav>
      {kind && <TypedForm key={kind.type} kind={kind} />}
    </section>
  );
}
