import { useNavigate, useRouter } from "@tanstack/react-router";
import { toast } from "../toast.tsx";
import { Link } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useState } from "react";

import { adding, filesIn, underway, useAdding, usePaused } from "../adding.ts";
import type { Adding } from "../adding.ts";
import { refresh, useOnline } from "../record.ts";
import { AnimatePresence, motion } from "motion/react";
import { PANEL } from "../motion.ts";

export interface Progress {
  readonly at: number;
  readonly of: number;
  /** How much of a file added alone has gone. */
  readonly part: number;
}

const ended = ({ state }: Adding) => state.kind === "added" || state.kind === "failed";

/** What's being added now, or nothing. */
function useProgress(): Progress | undefined {
  const list = useAdding();
  if (!underway(list)) return undefined;
  const [only] = list;
  return {
    at: Math.min(list.filter(ended).length + 1, list.length),
    of: list.length,
    part: list.length === 1 && only?.state.kind === "sending" ? only.state.part : 0,
  };
}

/** One file opens where it lands. Several go to Files at once, where each shows how it's getting on. */
export function useUpload() {
  const navigate = useNavigate();
  const router = useRouter();
  return async (files: ReadonlyArray<File>) => {
    if (files.length === 0) return;
    // A new batch starts clean. What failed before stays until someone puts it away.
    adding.dismiss(
      adding
        .list()
        .filter(({ state }) => state.kind === "added")
        .map(({ id }) => id),
    );
    const from = router.state.location.pathname;
    const alone = files.length === 1 && adding.list().length === 0 && from !== "/files";
    if (!alone && from !== "/files") void navigate({ to: "/files" });
    const [first] = await adding.add(files);
    await refresh();
    if (!alone || !first) return;
    adding.dismiss([first.id]);
    const { state } = first;
    if (state.kind === "failed")
      return toast.error(`${first.file.name} wasn't added. ${state.why}`, { duration: 8000 });
    if (state.kind !== "added") return;
    if (state.again) toast.success("This file was already in your record.");
    // Someone who has moved on meanwhile stays where they are.
    if (router.state.location.pathname !== from) return;
    await (state.noteId
      ? navigate({ to: "/n/$noteId", params: { noteId: state.noteId } })
      : navigate({ to: "/files/$fileId", params: { fileId: state.sha256 } }));
  };
}

const said = ({ at, of, part }: Progress) =>
  of > 1 ? `Adding ${at} of ${of}` : part > 0 && part < 1 ? `Adding… ${Math.round(part * 100)}%` : "Adding…";

export function AddFile({ label = "Add files" }: { readonly label?: string }) {
  const upload = useUpload();
  const progress = useProgress();
  return (
    <label className="add-file" data-busy={progress !== undefined || undefined}>
      {progress ? said(progress) : label}
      <input
        type="file"
        multiple
        data-key="a"
        className="sr-only"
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

/** A file or a folder dropped anywhere in the app goes into the record. The screen says so while one is held over it. */
export function DropAnywhere() {
  const upload = useUpload();
  const [over, setOver] = useState(false);
  const online = useOnline();
  const drop = useEffectEvent((event: DragEvent) => {
    setOver(false);
    if (!online || !event.dataTransfer) return;
    void filesIn(event.dataTransfer).then(
      (files) => (files.length === 0 ? toast.error("There was no file in that.") : upload(files)),
      () => toast.error("This browser couldn't read that folder. Pick its files with Add files."),
    );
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
  return (
    <AnimatePresence>
      {over && (
        <motion.div
          className="drop-anywhere"
          role="status"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
        >
          <motion.p initial={{ scale: 0.94 }} animate={{ scale: 1 }} transition={PANEL}>
            {online ? "Drop them anywhere." : "Go online to add files."}
          </motion.p>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** How adding is going, on every page but the one that shows each file. */
export function AddingDock({ shown }: { readonly shown: boolean }) {
  const list = useAdding();
  const paused = usePaused();
  const progress = useProgress();
  const failed = list.filter(({ state }) => state.kind === "failed").length;
  const busy = progress !== undefined;
  useEffect(() => {
    const resume = () => adding.resume();
    addEventListener("online", resume);
    return () => removeEventListener("online", resume);
  }, []);
  useEffect(() => {
    if (!busy) return;
    // Files still in line live only in this tab.
    const stay = (event: BeforeUnloadEvent) => event.preventDefault();
    addEventListener("beforeunload", stay);
    return () => removeEventListener("beforeunload", stay);
  }, [busy]);
  if (!shown || (!busy && failed === 0) || (busy && list.length === 1)) return null;
  return (
    <Link to="/files" className="adding-dock" role="status">
      {busy
        ? paused
          ? "Waiting for your connection"
          : said(progress)
        : `${failed} ${failed === 1 ? "file wasn't" : "files weren't"} added`}
    </Link>
  );
}
