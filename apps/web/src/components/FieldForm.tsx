import { parseNote } from "@kipi/core";
import type { Manifest } from "@kipi/core";
import type { SyncClient } from "@kipi/sync";
import { SealCheck } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";

import { commitField, editField, inputOf, shownOf } from "../fields.ts";
import type { Approval, Field, SaveOnline } from "../fields.ts";
import { calm } from "../motion.ts";
import { notesOf, saveOnline } from "../record.ts";
import { fieldName, track } from "../usage.ts";
import { HeldEdit } from "./Approval.tsx";
import { Sources } from "./Sources.tsx";
import { Switch } from "./Switch.tsx";

/** How long typing pauses before a text field's edit is sent. */
const TYPING_MS = 400;

function FieldInput({
  field,
  client,
  noteId,
  manifest,
  disabled,
}: {
  /** A sensitive note while offline: shown, not editable. */
  readonly disabled: boolean;
  readonly field: Field;
  readonly client: SyncClient;
  readonly noteId: string;
  readonly manifest: Manifest | null;
}) {
  const stored = inputOf(field.value);
  const [text, setText] = useState(stored);
  const [reverted, setReverted] = useState(false);
  const [issue, setIssue] = useState<string>();
  /** The last edit, held by the record for the person's passkey, with its place in `queue`. Component state only. */
  const [held, setHeld] = useState<{
    readonly approval: Approval;
    readonly save?: { readonly value: string };
  }>();
  const editing = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const row = useRef<HTMLLabelElement>(null);
  const seen = useRef(stored);
  /**
   * The person's saves still on their way, in the order they were made, each with the value it will read back as
   * in stored form (a date, select or number can differ from what was typed). An arriving value that matches one is
   * their own change, and it retires that save and every earlier one (they were overtaken). Anything else is from
   * elsewhere. A save that fails, or turns out to change nothing, is taken out.
   */
  const queue = useRef<Array<{ readonly value: string }>>([]);
  const drop = (save: { readonly value: string }) => {
    queue.current = queue.current.filter((queued) => queued !== save);
  };
  // A change from elsewhere shows at once, unless the person is typing in this field, and rings the field once.
  useEffect(() => {
    // Bookkeeping runs even while the person types, so a later commit compares against what the record holds.
    const own = queue.current.findIndex((save) => save.value === stored);
    const elsewhere = stored !== seen.current && own === -1;
    if (own !== -1) queue.current = queue.current.slice(own + 1);
    seen.current = stored;
    if (editing.current) return;
    setText(stored);
    if (!elsewhere || calm()) return;
    row.current?.animate([{ opacity: 0 }, { opacity: 1, offset: 0.2 }, { opacity: 0 }], {
      duration: 1100,
      easing: "cubic-bezier(0.23, 1, 0.32, 1)",
      pseudoElement: "::after",
    });
  }, [stored]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const commit = (input: string | boolean) => {
    clearTimeout(timer.current);
    editing.current = false;
    const raw = client.working(noteId);
    const edited = raw === undefined ? undefined : editField(raw, manifest, field, input);
    const value = edited && "raw" in edited ? inputOf(parseNote(edited.raw).data[field.name]) : undefined;
    // Compared with the newest save still on its way, so A, then B, then back to A counts the last A.
    const save =
      value !== undefined && value !== (queue.current.at(-1)?.value ?? seen.current) ? { value } : undefined;
    if (save) queue.current = [...queue.current, save];
    // An online save that turns out to change nothing (the record already had it) resolves to undefined.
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
      // A held edit stays queued: approved, it arrives as the person's own value.
      if (save && (unchanged || (problem && !approval))) drop(save);
      if (problem && !approval) track("field", { field: fieldName(field.name), problem: "refused" });
      setIssue(approval ? undefined : problem);
      setHeld(approval && { approval, ...(save && { save }) });
    });
  };
  const typed = (input: string) => {
    editing.current = true;
    setText(input);
    const raw = client.working(noteId);
    const checked = raw === undefined ? undefined : editField(raw, manifest, field, input);
    const problem = checked && "issue" in checked ? checked.issue : undefined;
    setIssue(problem);
    clearTimeout(timer.current);
    // Invalid input is never sent; valid input goes once typing pauses.
    if (!problem) timer.current = setTimeout(() => commit(input), TYPING_MS);
  };

  // A date typed digit by digit passes through wrong years and blanks ("0002-09-30", then ""), so it saves only
  // when the person leaves the field or presses Enter, never while it's half typed.
  const dated = (input: string) => {
    setReverted(false);
    editing.current = true;
    setText(input);
    setIssue(undefined);
  };
  const settle = (input: HTMLInputElement) => {
    if (issue) return track("field", { field: fieldName(field.name), problem: "invalid" });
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

  const id = `field-${field.name}`;
  const { spec } = field;
  let control;
  if (!field.editable)
    control = (
      <div className="value" id={id}>
        {shownOf(field.value) || <span className="faint">none</span>}
      </div>
    );
  else if (field.reference) {
    // Save only the id. A source path can change or be private on a different device.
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
            {note.path}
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
        {!spec.required && <option value="">(none)</option>}
        {!spec.values.includes(text) && text !== "" && <option value={text}>{text}</option>}
        {spec.values.map((value) => (
          <option key={value}>{value}</option>
        ))}
      </select>
    );
  else if (spec.kind === "boolean")
    // A yes/no field saves the moment it flips, like a setting, so it's a switch.
    control = <Switch id={id} disabled={disabled} checked={field.value === true} onCheckedChange={commit} />;
  else
    control = (
      <input
        id={id}
        type={spec.kind === "date" ? "date" : "text"}
        readOnly={disabled}
        inputMode={spec.kind === "number" ? "decimal" : undefined}
        value={text}
        aria-invalid={issue ? true : undefined}
        aria-describedby={issue || reverted ? `${id}-issue` : undefined}
        placeholder={spec.example === undefined ? undefined : `e.g. ${String(spec.example)}`}
        onChange={(event) =>
          spec.kind === "date" ? dated(event.currentTarget.value) : typed(event.currentTarget.value)
        }
        onBlur={(event) =>
          (editing.current || event.currentTarget.validity.badInput) && settle(event.currentTarget)
        }
        onKeyDown={(event) => event.key === "Enter" && settle(event.currentTarget)}
      />
    );
  const release = () => {
    if (held?.save) drop(held.save);
    setHeld(undefined);
  };
  if (field.name === "sources" && Array.isArray(field.value) && field.value.length)
    return (
      <div>
        <span className="field-name">sources</span>
        <Sources client={client} noteId={noteId} sources={field.value} />
      </div>
    );
  const label = (
    <label htmlFor={id} ref={row}>
      <span className="field-name">
        {field.name}
        {spec.required ? " *" : ""}
        {field.checked && (
          <SealCheck className="field-checked" size={12} weight="fill" aria-label="checked" />
        )}
      </span>
      {control}
      {reverted && !issue && (
        <span className="muted small" id={`${id}-issue`} role="status">
          {stored ? "Incomplete date. The saved date is unchanged." : "Incomplete date. Nothing was saved."}
        </span>
      )}
      {issue && (
        <span className="error" id={`${id}-issue`} role="alert">
          {/* Invalid input is never sent, so the note's "Saved" is about the record's copy, not this field. */}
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
          // Landed, its value retires the queued save when the push brings it; unchanged, nothing will.
          if (!saved) release();
          else setHeld(undefined);
          return undefined;
        }}
        keep={() => {
          release();
          setText(seen.current);
        }}
      />
    </>
  );
}

/** The note's fields, from its type's schema in the manifest (or its own keys when the type has none). */
export function FieldForm({
  fields,
  client,
  noteId,
  manifest,
  schema,
  disabled,
}: {
  readonly disabled: boolean;
  /** The note's type has a schema, in the record's manifest or built in. */
  readonly schema: boolean;
  readonly fields: ReadonlyArray<Field>;
  readonly client: SyncClient;
  readonly noteId: string;
  readonly manifest: Manifest | null;
}) {
  return (
    <section className="fields" aria-label="Fields">
      <h2>{schema ? "Fields" : "Fields (no schema for this type yet)"}</h2>
      {fields.map((field) => (
        <FieldInput
          key={field.name}
          field={field}
          client={client}
          noteId={noteId}
          manifest={manifest}
          disabled={disabled}
        />
      ))}
    </section>
  );
}
