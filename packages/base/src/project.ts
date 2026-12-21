import { pathKey } from "@kipi/core";
import type { Selection } from "@kipi/core";
import type { NoteRow } from "./notes.ts";

export interface Principal {
  readonly selection?: Selection;
  readonly sensitive: boolean;
  readonly types?: ReadonlyArray<string>;
}

export const PERSON: Principal = { sensitive: true };

export function project<N extends Pick<NoteRow, "class" | "type"> & Partial<Pick<NoteRow, "id" | "path">>>(
  note: N | undefined,
  principal: Principal,
): N | undefined {
  if (!note) return undefined;
  if (note.class !== "normal" && !principal.sensitive) return undefined;
  if (principal.types && !principal.types.includes(note.type ?? "")) return undefined;
  const selection = principal.selection;
  if (
    selection &&
    !(note.id && selection.notes.includes(note.id)) &&
    !(note.type && selection.types.includes(note.type)) &&
    !(
      note.path &&
      selection.folders.some((folder) => pathKey(note.path ?? "").startsWith(pathKey(folder) + "/"))
    )
  )
    return undefined;
  return note;
}
