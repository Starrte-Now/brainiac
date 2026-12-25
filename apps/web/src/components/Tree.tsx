import { CaretRight, Note } from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";
import {
  Tree as Base,
  TreeGroup,
  TreeItem,
  TreeItemIndicator,
  TreeItemLabel,
  treeFromPaths,
} from "@ui-sdk/react/tree";
import type { TreeItemData } from "@ui-sdk/react/tree";
import { createElement, useLayoutEffect, useMemo, useRef, useState } from "react";

import { kindIcon } from "../icons.ts";
import { nameOf } from "../names.ts";
import { fileOf } from "../record.ts";
import type { FileItem, NoteView } from "../record.ts";
import { foldersOf, inOrder, matching, namedPaths, openFolders } from "../tree.ts";

const nameOfNote = ({ data, path }: NoteView, files: ReadonlyArray<FileItem>) =>
  typeof data?.["title"] === "string"
    ? nameOf(data["title"], fileOf(files, path, data["file"]))
    : (path.split("/").at(-1) ?? path);

/** The panel is gone from the page while it's closed. It opens again as it was left. */
const left: { folders: ReadonlyMap<string, boolean>; top: number } = { folders: new Map(), top: 0 };

/** A project's picture is a folder, which among folders would say the wrong thing. */
const iconOf = (kind = "") => (kind === "Project" ? Note : kindIcon(kind));

function Rows({
  items,
  ids,
  kinds,
  onOpen,
}: {
  readonly items: ReadonlyArray<TreeItemData>;
  readonly ids: ReadonlyMap<string, string>;
  readonly kinds: ReadonlyMap<string, string>;
  readonly onOpen: () => void;
}) {
  return items.map(({ value, label, children }) => {
    const id = ids.get(value);
    return (
      <TreeItem key={value} value={value} label={label}>
        {id === undefined ? (
          <TreeItemLabel className="tree-row">
            <TreeItemIndicator className="tree-caret">
              <CaretRight size={13} weight="bold" aria-hidden />
            </TreeItemIndicator>
            <span>{label}</span>
          </TreeItemLabel>
        ) : (
          <TreeItemLabel
            className="tree-row"
            title={label}
            render={<Link to="/n/$noteId" params={{ noteId: id }} onClick={onOpen} />}
          >
            {createElement(iconOf(kinds.get(id)), { size: 17, "aria-hidden": true })}
            <span>{label}</span>
          </TreeItemLabel>
        )}
        {children && (
          <TreeGroup className="tree-group">
            <Rows items={children} ids={ids} kinds={kinds} onOpen={onOpen} />
          </TreeGroup>
        )}
      </TreeItem>
    );
  });
}

export function Tree({
  notes,
  files,
  selected,
  onOpen,
}: {
  readonly notes: ReadonlyArray<NoteView>;
  readonly files: ReadonlyArray<FileItem>;
  readonly selected: string | undefined;
  readonly onOpen: () => void;
}) {
  const ids = useMemo(
    () => namedPaths(notes.map((note) => ({ id: note.id, path: note.path, name: nameOfNote(note, files) }))),
    [notes, files],
  );
  const kinds = useMemo(
    () => new Map(notes.map(({ id, data }) => [id, typeof data?.["type"] === "string" ? data["type"] : ""])),
    [notes],
  );
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState(left.folders);
  const current = [...ids].find(([, id]) => id === selected)?.[0];
  const paths = useMemo(() => matching([...ids.keys()], query), [ids, query]);
  const items = useMemo(() => treeFromPaths(inOrder(paths)), [paths]);
  const folders = foldersOf(paths);
  // What was looked for is shown wherever it is.
  const expanded = query.trim() ? folders : openFolders(folders, ids.size, chosen, current);
  const rows = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = rows.current;
    if (!list) return;
    // The panel is put in the page before it's shown, and only what is shown can be scrolled.
    const shown = new ResizeObserver(() => {
      if (list.clientHeight === 0) return;
      shown.disconnect();
      list.scrollTop = left.top;
      if (current)
        list
          .querySelector('[aria-current="page"] > .tree-row, .tree-row[aria-current="page"]')
          ?.scrollIntoView({ block: "nearest" });
    });
    shown.observe(list);
    return () => shown.disconnect();
  }, [current]);
  return (
    <div className="tree">
      <input
        type="search"
        placeholder="Search…"
        aria-label="Search folders"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div
        ref={rows}
        className="tree-rows"
        onScroll={(event) => {
          if (!query && event.currentTarget.clientHeight > 0) left.top = event.currentTarget.scrollTop;
        }}
      >
        <Base
          aria-label="Your record"
          mode="none"
          items={items}
          current={current ?? null}
          expanded={expanded}
          onExpandedChange={(next) => {
            if (query.trim()) return;
            const open = new Set(next);
            const now = new Map(chosen);
            for (const folder of folders)
              if (open.has(folder) !== expanded.includes(folder)) now.set(folder, open.has(folder));
            left.folders = now;
            setChosen(now);
          }}
        >
          <Rows items={items} ids={ids} kinds={kinds} onOpen={onOpen} />
        </Base>
        {query.trim() && paths.length === 0 && <p className="muted">Nothing by that name.</p>}
      </div>
    </div>
  );
}
