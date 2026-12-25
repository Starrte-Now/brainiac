import { headline, parseNote } from "@kipi/core";
import type { Manifest } from "@kipi/core";
import type { SyncClient } from "@kipi/sync";
import { PencilSimple, SealCheck } from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";
import { Fragment, useEffect, useRef, useState } from "react";

import { commitField, editField, inputOf, isPartDate, partsOf, storedOf, wordsOf } from "../fields.ts";
import type { Approval, Field, SaveOnline } from "../fields.ts";
import { addressesIn, addressIn, ownRecord } from "../linked.ts";
import type { LinkedRecord } from "../linked.ts";
import { calm } from "../motion.ts";
import { notesOf, saveOnline, resolveNote, useRecord } from "../record.ts";
import type { NoteView } from "../record.ts";
import { fieldName, track } from "../usage.ts";
import { HeldEdit } from "./Approval.tsx";
import { glance, SCORES } from "../glance.ts";
import { choiceLabel, fieldLabel, plainly } from "../names.ts";
import { SiteLink, usePeeks } from "./Peeks.tsx";
import { Sources } from "./Sources.tsx";
import { Switch } from "./Switch.tsx";

const TYPING_MS = 400;

/** Drawn beside a field once its change is in the record, until it's touched again. */
const Kept = () => (
  <svg className="drawn-check kept" viewBox="0 0 16 16" aria-hidden>
    <path d="M3 8.5l3.2 3L13 4.5" />
  </svg>
);

const written = (value: string, digits: number) =>
  digits > 0 && /^-?\d+$/.test(value) ? Number(value).toFixed(digits) : value;

function FieldInput({
  field,
  client,
  noteId,
  manifest,
  disabled,
  digits,
  record,
  onPoint,
}: {
  readonly disabled: boolean;
  readonly onPoint: ((field: string, value: string) => void) | undefined;
  /** How many decimals the type writes this number with: a band of 7 is 7.0. */
  readonly digits: number;
  readonly record: LinkedRecord;
  readonly field: Field;
  readonly client: SyncClient;
  readonly noteId: string;
  readonly manifest: Manifest | null;
}) {
  const stored = inputOf(field.value);
  const [text, setText] = useState(written(stored, digits));
  const [reverted, setReverted] = useState(false);
  const [issue, setIssue] = useState<string>();
  const [kept, setKept] = useState(false);
  const [writing, setWriting] = useState(false);
  const [held, setHeld] = useState<{
    readonly approval: Approval;
    readonly save?: { readonly value: string };
  }>();
  const editing = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const row = useRef<HTMLLabelElement>(null);
  const seen = useRef(stored);
  const queue = useRef<Array<{ readonly value: string }>>([]);
  const drop = (save: { readonly value: string }) => {
    queue.current = queue.current.filter((queued) => queued !== save);
  };
  useEffect(() => {
    const own = queue.current.findIndex((save) => save.value === stored);
    const elsewhere = stored !== seen.current && own === -1;
    if (own !== -1) queue.current = queue.current.slice(own + 1);
    seen.current = stored;
    if (editing.current) return;
    setText(written(stored, digits));
    if (!elsewhere || calm()) return;
    row.current?.animate([{ opacity: 0 }, { opacity: 1, offset: 0.2 }, { opacity: 0 }], {
      duration: 1100,
      easing: "cubic-bezier(0.23, 1, 0.32, 1)",
      pseudoElement: "::after",
    });
  }, [stored, digits]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const commit = (input: string | boolean) => {
    clearTimeout(timer.current);
    editing.current = false;
    const raw = client.working(noteId);
    const edited = raw === undefined ? undefined : editField(raw, manifest, field, input);
    const value = edited && "raw" in edited ? storedOf(field, edited.raw) : undefined;
    const save =
      value !== undefined && value !== (queue.current.at(-1)?.value ?? seen.current) ? { value } : undefined;
    if (save) queue.current = [...queue.current, save];
    let unchanged = false;
    let approval: Approval | undefined;
    const online: SaveOnline = (id, edit, base) =>
      saveOnline(id, edit, base).then((saved) => {
        unchanged = saved === undefined;
        approval = saved && "approval" in saved ? saved.approval : undefined;
        return saved;
      });
    setHeld(undefined);
    void commitField(client, noteId, manifest, field, input, online).then((problem) => {
      if (save && (unchanged || (problem && !approval))) drop(save);
      if (problem && !approval) track("field", { field: fieldName(field.name), problem: "refused" });
      setIssue(approval ? undefined : problem);
      setKept(save !== undefined && !unchanged && !problem);
      setHeld(approval && { approval, ...(save && { save }) });
    });
  };
  const typed = (input: string) => {
    editing.current = true;
    setKept(false);
    setText(input);
    const raw = client.working(noteId);
    const checked = raw === undefined ? undefined : editField(raw, manifest, field, input);
    const problem = checked && "issue" in checked ? checked.issue : undefined;
    setIssue(problem);
    clearTimeout(timer.current);
    if (!problem) timer.current = setTimeout(() => commit(input), TYPING_MS);
  };

  // A date typed digit by digit passes through wrong years and blanks ("0002-09-30", then ""), so it saves only
  // when the person leaves the field or presses Enter, never while it's half typed.
  const dated = (input: string) => {
    setReverted(false);
    setKept(false);
    editing.current = true;
    setText(input);
    setIssue(undefined);
  };
  const settle = (input: HTMLInputElement | HTMLTextAreaElement) => {
    if (issue) return track("field", { field: fieldName(field.name), problem: "invalid" });
    if (input instanceof HTMLTextAreaElement) return commit(text);
    // Left mid-year ("2" over 2025 reads as year 0002), the date isn't what the person meant, so it isn't kept.
    const partial =
      input.validity.badInput || (input.type === "date" && text !== "" && Number(text.slice(0, 4)) < 1000);
    if (!partial) return commit(text);
    editing.current = false;
    // Chromium can hold individual date segments even when its value is already empty.
    input.value = seen.current;
    setText(seen.current);
    setReverted(true);
    track("field", { field: fieldName(field.name), problem: "incomplete" });
  };

  const id = `field-${field.name}${field.part === undefined ? "" : `-${field.part}`}`;
  const { spec } = field;
  const named = field.part ?? field.name;
  let control;
  // A field that points at other notes shows them by name, and each opens.
  const pointed = [field.value].flat().map((value) => {
    const to = typeof value === "string" ? resolveNote(client, noteId, value) : undefined;
    const note = to === undefined ? undefined : client.state.remote.get(to);
    return to !== undefined && note ? { to, name: titleOf(note) } : undefined;
  });
  const related = pointed.filter((to) => to !== undefined);
  const sites = addressesIn(field.value);
  const address = writing || issue ? undefined : addressIn(text);
  if (
    (spec.kind === "relation" || spec.kind === "list") &&
    related.length > 0 &&
    related.length === pointed.length
  )
    control = (
      <span className="value" id={id}>
        {related.map(({ to, name }, i) => (
          <Fragment key={to}>
            {i > 0 && ", "}
            <Link to="/n/$noteId" params={{ noteId: to }}>
              {name}
            </Link>
          </Fragment>
        ))}
      </span>
    );
  else if (!field.editable && sites.length > 0)
    control = (
      <span className="value site-links" id={id}>
        {sites.map(({ href, as }) => (
          <SiteLink key={`${as ?? ""} ${href}`} record={record} href={href} as={as} />
        ))}
      </span>
    );
  else if (!field.editable)
    control = (
      <div className="value" id={id}>
        {wordsOf(field.name, field.value, spec) || <span className="faint">none</span>}
      </div>
    );
  else if (field.reference) {
    const choices = notesOf(client, field.reference === "project" ? "Project" : undefined).filter(
      (note) => note.id !== noteId,
    );
    control = (
      <select
        id={id}
        value={text}
        disabled={disabled}
        onChange={(event) => commit(event.currentTarget.value)}
      >
        <option value="" disabled={spec.required}>
          {spec.required ? "Choose a project" : "No source"}
        </option>
        {text && !choices.some((note) => note.id === text) && <option value={text}>Unavailable</option>}
        {choices.map((note) => (
          <option key={note.id} value={note.id}>
            {titleOf(note)}
          </option>
        ))}
      </select>
    );
  } else if (spec.values)
    control = (
      <select
        id={id}
        value={text}
        disabled={disabled}
        onChange={(event) => commit(event.currentTarget.value)}
      >
        {!spec.required && <option value="">None</option>}
        {!spec.values.includes(text) && text !== "" && <option value={text}>{choiceLabel(text)}</option>}
        {spec.values.map((value) => (
          <option key={value} value={value}>
            {choiceLabel(value)}
          </option>
        ))}
      </select>
    );
  else if (spec.kind === "boolean")
    control = <Switch id={id} disabled={disabled} checked={field.value === true} onCheckedChange={commit} />;
  else {
    const shared = {
      id,
      // Asked for by the press on its pencil, so the typing starts there.
      autoFocus: writing,
      readOnly: disabled,
      onFocus: () => onPoint?.(field.name, text),
      value: text,
      "aria-labelledby": `${id}-name`,
      "aria-invalid": issue ? true : undefined,
      "aria-describedby": issue || reverted ? `${id}-issue` : undefined,
      placeholder: spec.example === undefined ? "Not set" : `e.g. ${String(spec.example)}`,
    } as const;
    if (address !== undefined)
      control = (
        <span className="value site-links">
          <SiteLink record={record} href={address} />
          {!disabled && (
            <button
              type="button"
              id={id}
              className="ghost"
              aria-label={`Edit ${fieldLabel(named)}`}
              onClick={() => setWriting(true)}
            >
              <PencilSimple size={16} aria-hidden />
            </button>
          )}
        </span>
      );
    else if (spec.kind === "date" && isPartDate(field.value))
      control = (
        <span className="date" data-said>
          <input
            {...shared}
            type="text"
            onChange={(event) => typed(event.currentTarget.value)}
            onBlur={(event) => editing.current && settle(event.currentTarget)}
            onKeyDown={(event) => event.key === "Enter" && settle(event.currentTarget)}
          />
          <span aria-hidden>{plainly(text)}</span>
        </span>
      );
    else if (spec.kind === "date")
      control = (
        // The browser writes a date in its own order. Until someone edits it, it's shown the way it's said.
        <span className="date" data-said={text !== "" || undefined}>
          <input
            {...shared}
            type="date"
            onChange={(event) => dated(event.currentTarget.value)}
            onBlur={(event) =>
              (editing.current || event.currentTarget.validity.badInput) && settle(event.currentTarget)
            }
            onKeyDown={(event) => event.key === "Enter" && settle(event.currentTarget)}
          />
          <span aria-hidden>{text === "" ? "Not set" : plainly(text)}</span>
        </span>
      );
    else if (spec.kind === "number" || field.part !== undefined)
      control = (
        <input
          {...shared}
          type="text"
          inputMode={spec.kind === "number" ? "decimal" : undefined}
          onChange={(event) => typed(event.currentTarget.value)}
          onBlur={(event) => {
            setWriting(false);
            if (editing.current) settle(event.currentTarget);
          }}
          onKeyDown={(event) => event.key === "Enter" && settle(event.currentTarget)}
        />
      );
    else
      control = (
        <span className="grow" data-value={text || shared.placeholder}>
          <textarea
            {...shared}
            rows={1}
            onChange={(event) => typed(event.currentTarget.value.replaceAll(/\s*\n\s*/g, " "))}
            onBlur={(event) => {
              setWriting(false);
              if (editing.current) settle(event.currentTarget);
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              settle(event.currentTarget);
            }}
          />
        </span>
      );
  }
  const release = () => {
    if (held?.save) drop(held.save);
    setHeld(undefined);
  };
  if (field.name === "sources" && Array.isArray(field.value) && field.value.length)
    return (
      <div className="from">
        <span className="field-name">From</span>
        <Sources client={client} noteId={noteId} sources={field.value} />
      </div>
    );
  const label = (
    <label
      htmlFor={id}
      ref={row}
      data-lead={(field.part === undefined && SCORES.includes(field.name)) || undefined}
    >
      <span className="field-name" id={`${id}-name`}>
        {fieldLabel(named)}
        {spec.required && text === "" ? " (needed)" : ""}
        {field.checked && (
          <SealCheck className="field-checked" size={12} weight="fill" aria-label="checked" />
        )}
      </span>
      {control}
      {kept && <Kept />}
      {reverted && !issue && (
        <span className="muted small" id={`${id}-issue`} role="status">
          {stored ? "Incomplete date. The saved date is unchanged." : "Incomplete date. Nothing was saved."}
        </span>
      )}
      {issue && (
        <span className="error" id={`${id}-issue`} role="alert">
          Not saved: {issue}
        </span>
      )}
    </label>
  );
  if (!held) return label;
  return (
    <>
      {label}
      <HeldEdit
        approval={held.approval}
        send={async (approvalId) => {
          const saved = await held.approval.resend(approvalId);
          if (saved && "error" in saved) return { error: saved.error };
          if (!saved) release();
          else setHeld(undefined);
          return undefined;
        }}
        keep={() => {
          release();
          setText(written(seen.current, digits));
        }}
      />
    </>
  );
}

const titleOf = (note: Pick<NoteView, "raw" | "path">) => {
  try {
    const { title } = parseNote(note.raw).data;
    return typeof title === "string" ? title : note.path;
  } catch {
    return note.path;
  }
};

/** What any document is asked for, wherever it came from. The rest waits under "Add a detail". */
export const DOCUMENT_DETAILS: ReadonlySet<string> = new Set(["issuer", "issued", "expires"]);

/** The number people come for leads, whatever order the type lists its fields in. */
const leadFirst = (a: Field, b: Field) => Number(SCORES.includes(b.name)) - Number(SCORES.includes(a.name));

export function FieldForm({
  fields,
  client,
  noteId,
  manifest,
  schema,
  disabled,
  always,
  onPoint,
}: {
  readonly disabled: boolean;
  /** Told which value someone is on, to show where its page prints it. */
  readonly onPoint?: ((field: string, value: string) => void) | undefined;
  readonly schema: boolean;
  /** Fields shown even while they're empty: what this page is there to ask for. */
  readonly always?: ReadonlySet<string>;
  readonly fields: ReadonlyArray<Field>;
  readonly client: SyncClient;
  readonly noteId: string;
  readonly manifest: Manifest | null;
}) {
  const [all, setAll] = useState(false);
  const { files } = useRecord();
  // Fixed when the note opens, so a field never leaves while someone is clearing it to type again.
  const [filled] = useState(
    () => new Set(fields.filter((f) => f.value !== undefined || f.spec.required).map((f) => f.name)),
  );
  const shown = fields.filter((f) => {
    if (f.name === "file") return false;
    const said = inputOf(f.value) !== "";
    return f.editable ? all || always?.has(f.name) || filled.has(f.name) || f.value !== undefined : said;
  });
  const raw = client.working(noteId);
  const data = raw === undefined ? {} : parseNote(raw).data;
  const path = client.state.remote.get(noteId)?.path ?? "";
  const record = ownRecord(client, manifest, files);
  const { at, card } = usePeeks(record, path);
  const digits = glance(headline({ id: noteId, path, data }, manifest)).value?.split(".")[1]?.length ?? 0;
  const input = (field: Field) => (
    <FieldInput
      key={field.part ?? field.name}
      field={field}
      client={client}
      noteId={noteId}
      manifest={manifest}
      disabled={disabled}
      onPoint={onPoint}
      record={record}
      digits={field.part !== undefined || SCORES.includes(field.name) ? digits : 0}
    />
  );
  const more =
    fields.filter((f) => f.editable && f.name !== "file").length - shown.filter((f) => f.editable).length;
  return (
    <section className="fields" data-all={all || undefined} aria-label="Fields" {...at}>
      <h2>{schema ? "Fields" : "Fields (no schema for this type yet)"}</h2>
      {shown.toSorted(leadFirst).map((field) => {
        const parts = partsOf(field, data);
        if (parts.length === 0) return input(field);
        return (
          <div key={field.name} className="parts" role="group" aria-label={fieldLabel(field.name)}>
            {parts.map(input)}
          </div>
        );
      })}
      {more > 0 && !disabled && (
        <button type="button" className="ghost" onClick={() => setAll(true)}>
          Add a detail
        </button>
      )}
      {card}
    </section>
  );
}
