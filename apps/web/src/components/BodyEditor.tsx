import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import type { SyncClient } from "@kipi/sync";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { BodyDraft, fromRecord, recordChange } from "../editing.ts";
import { bodyOf } from "../fields.ts";
import type { Approval } from "../fields.ts";
import { saveOnline } from "../record.ts";
import { HeldEdit } from "./Approval.tsx";
import { NoteText } from "./NoteText.tsx";

const TYPING_MS = 150;

/** While it's written, a note's text looks as it does when it's read, with its marks kept faint. */
const LOOK = HighlightStyle.define([
  { tag: tags.heading1, fontSize: "1.5em", fontWeight: "600" },
  { tag: [tags.heading2, tags.heading3, tags.heading4], fontSize: "1.2em", fontWeight: "600" },
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.link, textDecoration: "underline" },
  { tag: tags.processingInstruction, color: "var(--fg-faint)", fontWeight: "400" },
]);

export function BodyEditor({
  client,
  noteId,
  readOnly,
}: {
  readonly client: SyncClient;
  readonly noteId: string;
  readonly readOnly: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const actions = useRef<{
    flush: () => void;
    retry: () => void;
    takeRecord: () => void;
    approved: (approvalId: string) => Promise<void>;
  }>(undefined);
  const [conflict, setConflict] = useState<string>();
  const [approval, setApproval] = useState<Approval>();
  const [editing, setEditing] = useState(false);
  const editor = useRef<EditorView>(undefined);
  const [preview, setPreview] = useState(() => bodyOf(client.working(noteId) ?? ""));
  useEffect(() => {
    const node = host.current;
    if (!node) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const draft = new BodyDraft(
      client,
      noteId,
      (id, base, raw) => saveOnline(id, () => raw, base),
      (body) => show(body),
    );
    const flush = () => {
      clearTimeout(timer);
      timer = undefined;
      draft.flush();
    };
    const show = (body: string | undefined) => {
      const spec = body === undefined ? undefined : recordChange(view.state, body);
      if (spec) view.dispatch(spec);
      setConflict(draft.conflict);
      setApproval(draft.approval);
    };
    const view = new EditorView({
      parent: node,
      state: EditorState.create({
        doc: draft.body,
        extensions: [
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          markdown(),
          syntaxHighlighting(LOOK),
          EditorView.lineWrapping,
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
          EditorView.contentAttributes.of({ "aria-label": "Note body (markdown)" }),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return;
            setPreview(update.state.doc.toString());
            if (update.transactions.some((tr) => tr.annotation(fromRecord))) return;
            draft.type(update.state.doc.toString());
            clearTimeout(timer);
            timer = setTimeout(flush, TYPING_MS);
          }),
        ],
      }),
    });
    editor.current = view;
    actions.current = {
      flush,
      retry: () => draft.retry(),
      takeRecord: () => show(draft.takeRecord()),
      approved: (approvalId) => draft.approved(approvalId),
    };
    const unsubscribe = client.subscribe((ids) => {
      if (!ids.has(noteId)) return;
      clearTimeout(timer);
      timer = undefined;
      show(draft.fromRecord());
    });
    // Closing or reloading the page unmounts nothing, so what was typed last goes from here.
    addEventListener("pagehide", flush);
    return () => {
      removeEventListener("pagehide", flush);
      flush();
      unsubscribe();
      view.destroy();
    };
  }, [client, noteId, readOnly]);
  const edit = () => {
    // The editor can take focus only once it's on the page.
    flushSync(() => setEditing(true));
    editor.current?.focus();
  };
  return (
    <div className="body" data-editing={editing || undefined}>
      {!readOnly && (
        <button
          type="button"
          className="ghost"
          data-key="e"
          aria-pressed={editing}
          onClick={() => {
            if (!editing) return edit();
            actions.current?.flush();
            setEditing(false);
          }}
        >
          {editing ? "Done" : preview.trim() === "" ? "Write something" : "Edit the text"}
        </button>
      )}
      <div className="editor" hidden={!editing && !approval && !conflict}>
        <div ref={host} className="editor-host" />
        {approval && (
          <HeldEdit
            approval={approval}
            send={async (approvalId) => {
              await actions.current?.approved(approvalId);
              return undefined;
            }}
            keep={() => actions.current?.takeRecord()}
          />
        )}
        {conflict && !approval && (
          <p role="alert">
            {conflict} Your text is still here.{" "}
            <button type="button" onClick={() => actions.current?.retry()}>
              Try again
            </button>{" "}
            <button type="button" onClick={() => actions.current?.takeRecord()}>
              Use the record's version
            </button>
          </p>
        )}
      </div>
      {/* Pressing the text is a shortcut for the button above it, which a keyboard uses. */}
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- see above. */}
      <div
        className="preview"
        aria-label="Preview"
        hidden={editing}
        onClick={(event) => {
          const pressed =
            event.target instanceof Element && event.target.closest("a, button, input, summary");
          if (!readOnly && !pressed && getSelection()?.isCollapsed !== false) edit();
        }}
      >
        <NoteText text={preview} from={client.state.remote.get(noteId)?.path} />
      </div>
    </div>
  );
}
