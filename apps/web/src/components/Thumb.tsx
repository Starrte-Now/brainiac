import { canThumb, thumb } from "@kipi/render";
import { Lock } from "@phosphor-icons/react";
import { useCallback, useEffect, useState } from "react";

import { justPicked, typeOf } from "../adding.ts";
import { ask } from "../ask.ts";
import { stringField } from "../decode.ts";
import { fileFormat } from "../names.ts";
import type { FileItem } from "../record.ts";
import { useUnlocked } from "../unlock.ts";

const WIDTH = 360;
/** Drawing a picture of a stored file means fetching the whole of it. Past this, its format says enough. */
const FETCH_MAX = 4 * 1024 * 1024;

const ofPicked = new WeakMap<File, Promise<string | undefined>>();
const ofStored = new Map<string, string>();
const address = (blob: Blob | undefined) => blob && URL.createObjectURL(blob);

function pickedThumb(file: File) {
  const made = ofPicked.get(file) ?? thumb(file, typeOf(file), WIDTH).then(address);
  ofPicked.set(file, made);
  return made;
}

async function storedThumb({ sha256, mime }: FileItem, signal: AbortSignal) {
  const kept = ofStored.get(sha256);
  if (kept) return kept;
  const opened = await ask(`/api/files/${sha256}/token`, { method: "POST", signal }, stringField("url"));
  if (opened.kind !== "ok") return undefined;
  const res = await fetch(opened.value, { mode: "cors", credentials: "omit", signal });
  const url = res.ok ? address(await thumb(await res.blob(), mime, WIDTH)) : undefined;
  if (url) ofStored.set(sha256, url);
  return url;
}

/** Pictures already drawn, so a page that moves to a pile arrives as itself, never as an empty sheet first. */
const drawn = new Map<string, string>();

/** Runs `load` once its place on the page comes into view, and never for one scrolled past. */
function usePicture(key: string, load: ((signal: AbortSignal) => Promise<string | undefined>) | undefined) {
  const [made, setMade] = useState<{ readonly key: string; readonly url: string | undefined }>();
  const [seen, setSeen] = useState(false);
  const place = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    const watch = new IntersectionObserver(([entry]) => setSeen(entry?.isIntersecting ?? false), {
      rootMargin: "300px",
    });
    watch.observe(element);
    return () => watch.disconnect();
  }, []);
  const ready = made?.key === key ? made.url : drawn.get(key);
  const wanted = seen && load !== undefined && made?.key !== key && ready === undefined;
  useEffect(() => {
    if (!wanted) return;
    const controller = new AbortController();
    load(controller.signal).then(
      (url) => {
        if (controller.signal.aborted) return;
        if (url) drawn.set(key, url);
        setMade({ key, url });
      },
      () => !controller.signal.aborted && setMade({ key, url: undefined }),
    );
    return () => controller.abort();
    // oxlint-disable-next-line react-hooks/exhaustive-deps, react/exhaustive-effect-dependencies -- `key` names what `load` reads.
  }, [wanted, key]);
  return [place, load && ready] as const;
}

function Sheet({
  place,
  url,
  format,
  locked = false,
}: {
  readonly place: (element: HTMLElement | null) => void;
  readonly url: string | undefined;
  readonly format: string;
  readonly locked?: boolean;
}) {
  return (
    <span className="sheet" ref={place}>
      {url ? (
        <img src={url} alt="" draggable={false} />
      ) : (
        <span className="sheet-blank">
          {locked && <Lock size={22} aria-hidden />}
          {format}
        </span>
      )}
    </span>
  );
}

/** A file someone just picked, drawn from their own device. */
export function PickedThumb({ file }: { readonly file: File }) {
  const [place, url] = usePicture(`${file.name} ${file.size} ${file.lastModified}`, () => pickedThumb(file));
  return <Sheet place={place} url={url} format={fileFormat({ name: file.name, mime: typeOf(file) })} />;
}

/** A file in the record. One only the person can open stays blank until their passkey opens it. */
export function Thumb({ file }: { readonly file: FileItem }) {
  const unlocked = useUnlocked();
  const picked = justPicked(file.sha256);
  const closed = (file.class === "vault" || file.class === "unclassified") && !unlocked;
  const [place, url] = usePicture(
    `${file.sha256} ${String(picked !== undefined)} ${String(closed)}`,
    picked
      ? () => pickedThumb(picked)
      : closed || !canThumb(file.mime) || file.bytes > FETCH_MAX
        ? undefined
        : (signal) => storedThumb(file, signal),
  );
  return <Sheet place={place} url={url} format={fileFormat(file)} locked={closed && !picked} />;
}
