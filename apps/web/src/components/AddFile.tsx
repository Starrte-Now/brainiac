import { useNavigate } from "@tanstack/react-router";
import { toast } from "@yusufceng1z/ding-react";
import { useEffect, useEffectEvent, useState } from "react";

import { decodeResponse, errorOf, uploadedOf } from "../decode.ts";
import { api, refresh, useRecord } from "../record.ts";

function useUpload() {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const upload = async (file: File) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await api("/api/files", {
        method: "POST",
        headers: {
          "content-type": file.type || "application/octet-stream",
          "x-file-name": encodeURIComponent(file.name),
        },
        body: file,
      });
      const answer = await decodeResponse(res, uploadedOf);
      if (answer.kind !== "ok") throw new Error(errorOf(answer, "The upload failed."));
      const { sidecar, file: added } = answer.value;
      await refresh();
      await (sidecar
        ? navigate({ to: "/n/$noteId", params: { noteId: sidecar } })
        : navigate({ to: "/files/$fileId", params: { fileId: added.sha256 } }));
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "The upload failed.");
    } finally {
      setBusy(false);
    }
  };
  return { busy, upload };
}

export function AddFile() {
  const { busy, upload } = useUpload();
  return (
    <label className="add-file" data-busy={busy || undefined}>
      {busy ? "Adding…" : "Add a file"}
      <input
        type="file"
        className="sr-only"
        disabled={busy}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void upload(file);
        }}
      />
    </label>
  );
}

const holdsFile = (event: DragEvent) => event.dataTransfer?.types.includes("Files") ?? false;

/** A file dropped anywhere in the app goes into the record. The screen says so while one is held over it. */
export function DropAnywhere() {
  const { status } = useRecord();
  const { busy, upload } = useUpload();
  const [over, setOver] = useState(false);
  const online = status === "live";
  const drop = useEffectEvent((event: DragEvent) => {
    setOver(false);
    const file = event.dataTransfer?.files[0];
    if (file && online) void upload(file);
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
  if (!over && !busy) return null;
  return (
    <div className="drop-anywhere" role="status">
      <p>{busy ? "Adding it…" : online ? "Drop it anywhere." : "Go online to add a file."}</p>
    </div>
  );
}
