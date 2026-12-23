import { useNavigate, useRouter } from "@tanstack/react-router";
import { toast } from "@yusufceng1z/ding-react";
import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";

import { decodeResponse, errorOf, uploadedOf } from "../decode.ts";
import { api, refresh, useOnline } from "../record.ts";

type Added = ReturnType<typeof uploadedOf>;

async function send(file: File): Promise<NonNullable<Added>> {
  const res = await api("/api/files", {
    method: "POST",
    headers: {
      "content-type":
        file.type || TYPES[file.name.split(".").at(-1)?.toLowerCase() ?? ""] || "application/octet-stream",
      "x-file-name": encodeURIComponent(file.name),
    },
    body: file,
  });
  const answer = await decodeResponse(res, uploadedOf);
  if (answer.kind !== "ok") throw new Error(errorOf(answer, "The upload failed."));
  return answer.value;
}

/** What browsers leave blank: most systems don't know these by name. */
const TYPES: Readonly<Record<string, string>> = {
  heic: "image/heic",
  heif: "image/heif",
  md: "text/markdown",
  yaml: "application/yaml",
  yml: "application/yaml",
};

interface Progress {
  readonly at: number;
  readonly of: number;
}

/** Kept outside the page that started it: the first file to arrive can already change what's on screen. */
let current: Progress | undefined;
const listeners = new Set<() => void>();
const setProgress = (next: Progress | undefined) => {
  current = next;
  for (const listener of listeners) listener();
};
export const useProgress = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => undefined,
  );

/** One file opens where it lands. Several go in one after another, then Today asks what each one is. */
function useUpload() {
  const navigate = useNavigate();
  const router = useRouter();
  const progress = useProgress();
  const upload = async (files: ReadonlyArray<File>) => {
    if (current || files.length === 0) return;
    const from = router.state.location.pathname;
    const failed: Array<string> = [];
    let last: Added;
    for (const [i, file] of files.entries()) {
      setProgress({ at: i + 1, of: files.length });
      try {
        last = await send(file);
      } catch (cause) {
        failed.push(`${file.name}: ${cause instanceof Error ? cause.message : "The upload failed."}`);
      }
    }
    await refresh();
    setProgress(undefined);
    for (const problem of failed) toast.error(problem);
    if (!last) return;
    if (files.length > 1) {
      const added = files.length - failed.length;
      toast.success(`${added} ${added === 1 ? "file" : "files"} added`);
    }
    // Someone who has moved on meanwhile stays where they are.
    if (router.state.location.pathname !== from) return;
    if (files.length > 1) return void navigate({ to: "/" });
    await (last.sidecar
      ? navigate({ to: "/n/$noteId", params: { noteId: last.sidecar } })
      : navigate({ to: "/files/$fileId", params: { fileId: last.file.sha256 } }));
  };
  return { progress, upload };
}

export const said = ({ at, of }: Progress) => (of === 1 ? "Adding…" : `Adding ${at} of ${of}`);

export function AddFile() {
  const { progress, upload } = useUpload();
  return (
    <label className="add-file" data-busy={progress !== undefined || undefined}>
      {progress ? said(progress) : "Add files"}
      <input
        type="file"
        multiple
        className="sr-only"
        disabled={progress !== undefined}
        onChange={(event) => {
          const files = [...(event.currentTarget.files ?? [])];
          event.currentTarget.value = "";
          void upload(files);
        }}
      />
    </label>
  );
}

const holdsFile = (event: DragEvent) => event.dataTransfer?.types.includes("Files") ?? false;

/** A file dropped anywhere in the app goes into the record. The screen says so while one is held over it. */
export function DropAnywhere() {
  const { upload } = useUpload();
  const [over, setOver] = useState(false);
  const online = useOnline();
  const drop = useEffectEvent((event: DragEvent) => {
    setOver(false);
    if (online) void upload([...(event.dataTransfer?.files ?? [])]);
  });
  useEffect(() => {
    const hold = (event: DragEvent) => {
      if (!holdsFile(event)) return;
      event.preventDefault();
      setOver(true);
    };
    const leave = (event: DragEvent) => {
      if (event.relatedTarget === null) setOver(false);
    };
    const release = (event: DragEvent) => {
      if (!holdsFile(event)) return;
      event.preventDefault();
      drop(event);
    };
    addEventListener("dragenter", hold);
    addEventListener("dragover", hold);
    addEventListener("dragleave", leave);
    addEventListener("drop", release);
    return () => {
      removeEventListener("dragenter", hold);
      removeEventListener("dragover", hold);
      removeEventListener("dragleave", leave);
      removeEventListener("drop", release);
    };
  }, []);
  if (!over) return null;
  return (
    <div className="drop-anywhere" role="status">
      <p>{online ? "Drop them anywhere." : "Go online to add files."}</p>
    </div>
  );
}
