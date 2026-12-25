import { parseNote } from "@kipi/core";
import { FileTree, useFileTree } from "@pierre/trees/react";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";

import { nameOf } from "../names.ts";
import { fileOf } from "../record.ts";
import type { FileItem, NoteView } from "../record.ts";
import { namedPaths } from "../tree.ts";

/** The tree shortens a long name in its middle, as code editors do with files. These are titles, so the end goes. */
const NAMES = `
[data-item-type="file"] > [data-item-section="content"] { display: none; }
[data-item-type="file"] > [data-item-section="decoration"] { color: inherit; justify-content: flex-start; }
[data-item-type="file"] > [data-item-section="decoration"] > span { display: block; }
[data-item-type="folder"] { font-weight: 600; }
`;

const nameOfNote = ({ raw, path }: NoteView, files: ReadonlyArray<FileItem>) => {
  try {
    const { title, file } = parseNote(raw).data;
    if (typeof title === "string") return nameOf(title, fileOf(files, path, file));
  } catch {}
  return path.split("/").at(-1) ?? path;
};

const SHORT = 20;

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
  const navigate = useNavigate();
  const named = useMemo(
    () => namedPaths(notes.map((note) => ({ id: note.id, path: note.path, name: nameOfNote(note, files) }))),
    [notes, files],
  );
  const byPath = useRef(named);
  const open = useRef(selected);
  useLayoutEffect(() => {
    open.current = selected;
    byPath.current = named;
  }, [named, selected]);
  const { model } = useFileTree({
    paths: [...named.keys()],
    search: true,
    itemHeight: 40,
    unsafeCSS: NAMES,
    renderRowDecoration: ({ item }) =>
      item.kind === "file" ? { text: item.path.split("/").at(-1) ?? item.path } : null,
    icons: { set: "minimal", colored: false },
    // A short record is seen whole. In a long one, one full folder would hide all the others.
    initialExpansion: named.size > SHORT ? 1 : "open",
    flattenEmptyDirectories: false,
    onSelectionChange: (paths) => {
      const id = byPath.current.get(paths.at(-1) ?? "");
      if (!id || id === open.current) return;
      onOpen();
      void navigate({ to: "/n/$noteId", params: { noteId: id } });
    },
  });
  const paths = [...named.keys()].join("\n");
  useEffect(() => {
    model.resetPaths(paths ? paths.split("\n") : []);
  }, [model, paths]);
  const selectedPath = [...named].find(([, id]) => id === selected)?.[0];
  useEffect(() => {
    if (!selectedPath) return;
    for (let end = selectedPath.indexOf("/"); end > 0; end = selectedPath.indexOf("/", end + 1)) {
      const folder = model.getItem(selectedPath.slice(0, end + 1));
      if (folder && "expand" in folder) folder.expand();
    }
    model.scrollToPath(selectedPath, { focus: false });
    const item = model.getItem(selectedPath);
    if (item && !item.isSelected()) item.select();
  }, [model, selectedPath]);
  return <FileTree model={model} className="tree" aria-label="Your record" />;
}
