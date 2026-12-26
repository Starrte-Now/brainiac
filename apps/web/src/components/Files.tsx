import { useAutoAnimate } from "@formkit/auto-animate/react";
import { Link } from "@tanstack/react-router";

import { fileIcon } from "../icons.ts";
import { LIST } from "../motion.ts";
import { kindLabel } from "../names.ts";
import type { FileItem } from "../record.ts";

export const fileLabel = (file: FileItem) =>
  file.name ??
  `${file.confirmed && file.kind ? kindLabel(file.kind) : "Unsorted"} ${file.mime.split("/")[1]?.toUpperCase() ?? "file"} ${file.sha256.slice(0, 6)}`;

export function Files({ files }: { readonly files: ReadonlyArray<FileItem> }) {
  const [list] = useAutoAnimate<HTMLUListElement>(LIST);
  const loose = files.filter((file) => file.path === null);
  if (loose.length === 0) return null;
  return (
    <section className="files">
      <h2>Files without a note</h2>
      <ul ref={list}>
        {loose.map((file) => {
          const FileGlyph = fileIcon(file.mime);
          return (
            <li key={file.sha256} data-class={file.class}>
              <Link to="/files/$fileId" params={{ fileId: file.sha256 }}>
                <FileGlyph size={15} weight="duotone" />
                <span>{fileLabel(file)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
