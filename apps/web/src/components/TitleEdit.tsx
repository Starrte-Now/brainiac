import type { Manifest } from "@kipi/core";
import type { SyncClient } from "@kipi/sync";
import { PencilSimple } from "@phosphor-icons/react";
import { useState } from "react";

import { commitField } from "../fields.ts";
import type { Approval, Field, SaveOnline } from "../fields.ts";
import { UNNAMED } from "../names.ts";
import { saveOnline } from "../record.ts";
import { HeldEdit } from "./Approval.tsx";
import { titleTransition } from "./Overview.tsx";

/** A note's title, renamed where it stands: press it, type, then Enter or leave. Escape puts it back. */
export function TitleEdit({
  client,
  noteId,
  manifest,
  field,
  title,
  disabled,
}: {
  readonly client: SyncClient;
  readonly noteId: string;
  readonly manifest: Manifest | null;
  readonly field: Field;
  /** What the page calls the note, which for a file nobody has named is the file's own name. */
  readonly title: string;
  readonly disabled: boolean;
}) {
  const [typed, setTyped] = useState<string>();
  const [issue, setIssue] = useState<string>();
  const [approval, setApproval] = useState<Approval>();

  const save = async () => {
    const text = typed?.trim();
    setTyped(undefined);
    if (!text || text === title) return;
    let held: Approval | undefined;
    const online: SaveOnline = async (id, edit, base) => {
      const saved = await saveOnline(id, edit, base);
      held = saved && "approval" in saved ? saved.approval : undefined;
      return saved;
    };
    const problem = await commitField(client, noteId, manifest, field, text, online);
    setApproval(held);
    setIssue(held ? undefined : problem);
  };

  return (
    <>
      <h1 style={titleTransition(noteId)}>
        {typed === undefined ? (
          disabled ? (
            title
          ) : (
            <button
              type="button"
              className="title-edit"
              title="Rename"
              onClick={() => setTyped(field.value === UNNAMED ? "" : title)}
            >
              {title}
              <PencilSimple aria-hidden />
            </button>
          )
        ) : (
          <span className="grow" data-value={typed || title}>
            <textarea
              aria-label="Title"
              rows={1}
              value={typed}
              placeholder={title}
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- it appears because the person pressed the title to change it.
              autoFocus
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => setTyped(event.currentTarget.value.replaceAll(/\s*\n\s*/g, " "))}
              onBlur={() => void save()}
              onKeyDown={(event) => {
                if (event.key === "Escape") setTyped(undefined);
                if (event.key !== "Enter") return;
                event.preventDefault();
                event.currentTarget.blur();
              }}
            />
          </span>
        )}
      </h1>
      {issue && (
        <p className="error" role="alert">
          Not saved: {issue}
        </p>
      )}
      {approval && (
        <HeldEdit
          approval={approval}
          send={async (approvalId) => {
            const saved = await approval.resend(approvalId);
            if (saved && "error" in saved) return { error: saved.error };
            setApproval(undefined);
            return undefined;
          }}
          keep={() => setApproval(undefined)}
        />
      )}
    </>
  );
}
