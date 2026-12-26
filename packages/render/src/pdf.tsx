// Adapted from T3 Code (apps/web/src/components/files/pdfDocument.ts and PdfViewer.tsx), MIT License,
// Copyright (c) 2026 T3 Tools Inc. See packages/render/NOTICE.md.
//
// A PDF is untrusted input. pdf.js parses it in a worker and paints pages to canvas; nothing in it runs: PDF
// JavaScript only runs through pdf.js' viewer scripting manager, which this never loads, XFA forms stay off, and
// pdf.js 6 dropped its `eval` font path (the `isEvalSupported` option is gone).
import { getDocument, GlobalWorkerOptions, PasswordResponses, PDFWorker, TextLayer } from "pdfjs-dist";
import type { PDFDocumentProxy } from "pdfjs-dist";
// oxlint-disable-next-line import/default -- Vite's ?url import has a default export the resolver can't see.
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import fallbackUrl from "pdfjs-dist/wasm/openjpeg_nowasm_fallback.js?url";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { Find } from "./find.ts";
import { goToPage, scrollerOf, useFind } from "./use-find.ts";
import type { Paged } from "./use-find.ts";

import "./pdf.css";

GlobalWorkerOptions.workerSrc = workerUrl;

const standardFonts = import.meta.glob<string>("../node_modules/pdfjs-dist/standard_fonts/*", {
  query: "?url",
  import: "default",
  eager: true,
});
const cMaps = import.meta.glob<string>("../node_modules/pdfjs-dist/cmaps/*.bcmap", {
  query: "?url",
  import: "default",
  eager: true,
});
const wasm = import.meta.glob<string>("../node_modules/pdfjs-dist/wasm/*.{wasm,js}", {
  query: "?url",
  import: "default",
  eager: true,
});

class BinaryDataFactory {
  async fetch({ kind, filename }: { kind: string; filename: string }) {
    const assets = kind === "cMapUrl" ? cMaps : kind === "wasmUrl" ? wasm : standardFonts;
    const directory = kind === "cMapUrl" ? "cmaps" : kind === "wasmUrl" ? "wasm" : "standard_fonts";
    const url = assets[`../node_modules/pdfjs-dist/${directory}/${filename}`];
    if (!url) throw new Error(`Unsupported PDF ${directory} asset.`);
    const response = await fetch(url);
    if (!response.ok || response.headers.get("content-type")?.startsWith("text/html"))
      throw new Error(`PDF ${directory} asset unavailable.`);
    return new Uint8Array(await response.arrayBuffer());
  }
}

// Without a shared worker, pdf.js starts a worker and recompiles its 1.3 MB script for every document.
let worker: PDFWorker | undefined;

function openPdf(bytes: Uint8Array) {
  worker ??= new PDFWorker();
  return getDocument({
    worker,
    data: bytes,
    enableXfa: false,
    useSystemFonts: true,
    useWorkerFetch: false,
    BinaryDataFactory,
    // pdf.js imports its JavaScript decoders directly, bypassing BinaryDataFactory.
    wasmUrl: new URL(".", new URL(fallbackUrl, window.location.href)).href,
    canvasMaxAreaInBytes: 32 * 1024 * 1024,
    useWasm: true,
  });
}

const MAX_PAGES = 2000;

/** A PDF's first page as a small picture. */
export async function firstPage(bytes: Uint8Array, width: number): Promise<Blob> {
  const task = openPdf(bytes);
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvas, viewport, background: "white" }).promise;
    return await new Promise((resolve, reject) => {
      const drawn = (blob: Blob | null) => (blob ? resolve(blob) : reject(new Error("Nothing was drawn.")));
      canvas.toBlob(drawn, "image/webp", 0.82);
    });
  } finally {
    void task.destroy();
  }
}

type Loaded = Awaited<ReturnType<PDFDocumentProxy["getPage"]>>;

interface Linked {
  /** Its left and top edge, width and height, as shares of the page's. */
  readonly box: readonly [number, number, number, number];
  readonly to: { readonly url: string } | { readonly page: number };
}

/** The page a link in the file goes to, or undefined for one that goes nowhere. */
async function pageAt(pdf: PDFDocumentProxy, dest: unknown): Promise<number | undefined> {
  const at: unknown = typeof dest === "string" ? await pdf.getDestination(dest) : dest;
  const ref: unknown = Array.isArray(at) ? at[0] : undefined;
  if (typeof ref === "number") return ref;
  if (typeof ref !== "object" || ref === null || !("num" in ref) || !("gen" in ref)) return undefined;
  const { num, gen } = ref;
  return typeof num === "number" && typeof gen === "number" ? pdf.getPageIndex({ num, gen }) : undefined;
}

const isLink = (
  annotation: unknown,
): annotation is { readonly rect: ReadonlyArray<number>; readonly url?: unknown; readonly dest?: unknown } =>
  typeof annotation === "object" &&
  annotation !== null &&
  "subtype" in annotation &&
  annotation.subtype === "Link" &&
  "rect" in annotation &&
  Array.isArray(annotation.rect) &&
  annotation.rect.length === 4 &&
  annotation.rect.every((edge) => typeof edge === "number");

async function linksOn(pdf: PDFDocumentProxy, page: Loaded): Promise<Array<Linked>> {
  const viewport = page.getViewport({ scale: 1 });
  const annotations: ReadonlyArray<unknown> = await page.getAnnotations({ intent: "display" });
  const found = await Promise.all(
    annotations.filter(isLink).map(async ({ rect: [x1 = 0, y1 = 0, x2 = 0, y2 = 0], url, dest }) => {
      const [left = 0, top = 0] = viewport.convertToViewportPoint(x1, y1).map(Number);
      const [right = 0, bottom = 0] = viewport.convertToViewportPoint(x2, y2).map(Number);
      const box = [
        Math.min(left, right) / viewport.width,
        Math.min(top, bottom) / viewport.height,
        Math.abs(right - left) / viewport.width,
        Math.abs(bottom - top) / viewport.height,
      ] as const;
      if (typeof url === "string") return /^https?:\/\//i.test(url) ? [{ box, to: { url } }] : [];
      const to = await pageAt(pdf, dest).catch(() => undefined);
      return to === undefined ? [] : [{ box, to: { page: to } }];
    }),
  );
  return found.flat();
}

/** A page's picture, and its words over it to select, search and follow. */
function Drawn({
  pdf,
  index,
  width,
  onRatio,
  onPage,
}: {
  readonly pdf: PDFDocumentProxy;
  readonly index: number;
  readonly width: number;
  readonly onRatio: (ratio: number) => void;
  readonly onPage: ((page: number) => void) | undefined;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const [links, setLinks] = useState<ReadonlyArray<Linked>>([]);
  const [error, setError] = useState<string>();
  const sized = useEffectEvent(onRatio);
  useEffect(() => {
    const over = new AbortController();
    let paint: ReturnType<Loaded["render"]> | undefined;
    let layer: TextLayer | undefined;
    let loaded: Loaded | undefined;
    void (async () => {
      const page = await pdf.getPage(index + 1);
      loaded = page;
      if (over.signal.aborted || !text.current) return;
      const natural = page.getViewport({ scale: 1 });
      sized(natural.width / natural.height);
      const viewport = page.getViewport({ scale: width / natural.width });
      const ratio = Math.min(
        2,
        window.devicePixelRatio || 1,
        Math.sqrt((8 * 1024 * 1024) / (viewport.width * viewport.height)),
      );
      // Sizing a canvas empties it, so a page that changes size is painted aside and put in its place whole.
      const aside = document.createElement("canvas");
      aside.width = Math.ceil(viewport.width * ratio);
      aside.height = Math.ceil(viewport.height * ratio);
      paint = page.render({
        canvas: aside,
        viewport,
        transform: [ratio, 0, 0, ratio, 0, 0],
        background: "white",
      });
      text.current.replaceChildren();
      text.current.style.setProperty("--total-scale-factor", String(viewport.scale));
      layer = new TextLayer({
        container: text.current,
        viewport,
        textContentSource: page.streamTextContent(),
      });
      const painted = paint.promise.then(() => {
        if (over.signal.aborted || !canvas.current) return;
        canvas.current.width = aside.width;
        canvas.current.height = aside.height;
        canvas.current.getContext("2d", { alpha: false })?.drawImage(aside, 0, 0);
        aside.width = 0;
      });
      // A page whose links can't be read is still shown.
      const linked = linksOn(pdf, page).then(
        (found) => over.signal.aborted || setLinks(found),
        () => undefined,
      );
      await Promise.all([painted, layer.render(), linked]);
    })().catch((cause: unknown) => {
      if (!over.signal.aborted)
        setError(cause instanceof Error ? cause.message : "This page could not render.");
    });
    return () => {
      over.abort();
      paint?.cancel();
      layer?.cancel();
      void Promise.allSettled([paint?.promise]).then(() => loaded?.cleanup());
    };
  }, [pdf, index, width]);
  return (
    <>
      <canvas ref={canvas} />
      <div ref={text} data-pdf-text-layer data-layer />
      {links.map(({ box: [left, top, wide, high], to }) => {
        const style = {
          left: `${left * 100}%`,
          top: `${top * 100}%`,
          width: `${wide * 100}%`,
          height: `${high * 100}%`,
        };
        const key = `${left} ${top} ${wide}`;
        if ("url" in to)
          return (
            <a
              key={key}
              className="pdf-link"
              style={style}
              href={to.url}
              target="_blank"
              rel="noopener noreferrer nofollow"
              aria-label={to.url}
            />
          );
        return (
          onPage && (
            <button
              key={key}
              type="button"
              className="pdf-link"
              style={style}
              aria-label={`Go to page ${to.page + 1}`}
              onClick={() => onPage(to.page)}
            />
          )
        );
      })}
      {error && <p role="alert">{error}</p>}
    </>
  );
}

/** Holds a page's place, and draws it only while it's near the part of the file that shows. */
function PdfPage({
  shape,
  ...page
}: {
  readonly pdf: PDFDocumentProxy;
  readonly index: number;
  readonly width: number;
  /** The first page's width over its height, which most files' other pages share. */
  readonly shape: number;
  readonly onPage: ((page: number) => void) | undefined;
}) {
  const sheet = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [ratio, setRatio] = useState(shape);
  useEffect(() => {
    if (!sheet.current) return;
    // Its own scroller, as a margin around the window doesn't reach into a scroller inside it.
    const observer = new IntersectionObserver(([entry]) => setNear(entry?.isIntersecting ?? false), {
      root: scrollerOf(sheet.current),
      rootMargin: "100% 0px 200%",
    });
    observer.observe(sheet.current);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={sheet}
      className="pdf-page"
      role="group"
      aria-label={`Page ${page.index + 1}`}
      data-page={page.index}
      style={{ aspectRatio: String(ratio) }}
    >
      {near && <Drawn {...page} onRatio={setRatio} />}
    </div>
  );
}

const textOn = async (pdf: PDFDocumentProxy, index: number) => {
  const { items } = await (await pdf.getPage(index + 1)).getTextContent();
  return items.map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : "")).join("");
};

/** What each page prints, for a file that is in hand. A scan with no text in it gives empty pages. */
export async function printedText(bytes: Uint8Array, most = 12): Promise<ReadonlyArray<string>> {
  const task = openPdf(bytes);
  try {
    const pdf = await task.promise;
    return await Promise.all(
      Array.from({ length: Math.min(pdf.numPages, most) }, (_, index) => textOn(pdf, index)),
    );
  } finally {
    await task.destroy();
  }
}

interface Opened {
  readonly pdf: PDFDocumentProxy;
  readonly shape: number;
  readonly paged: Paged;
}

export function PdfViewer({
  bytes,
  page,
  mark,
  find,
  zoom = 1,
}: {
  readonly bytes: Uint8Array;
  readonly page?: number | undefined;
  /** A value to light where the file prints it, in every way it could be printed. */
  readonly mark?: ReadonlyArray<string> | undefined;
  readonly find?: Find | undefined;
  /** How wide its pages are, beside the room there is for them. */
  readonly zoom?: number | undefined;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState<Opened>();
  const [error, setError] = useState<string>();
  const [locked, setLocked] = useState<{
    readonly again: boolean;
    readonly unlock: (password: string) => void;
  }>();
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const over = new AbortController();
    // pdf.js takes ownership of the buffer it's given, so it gets a copy.
    const task = openPdf(bytes.slice());
    task.onPassword = (unlock: (password: string) => void, reason: number) =>
      setLocked({ unlock, again: reason === PasswordResponses.INCORRECT_PASSWORD });
    void (async () => {
      const pdf = await task.promise;
      const { width: wide, height } = (await pdf.getPage(1)).getViewport({ scale: 1 });
      if (over.signal.aborted) return;
      setLocked(undefined);
      setOpened({
        pdf,
        shape: wide / height,
        paged: { pages: Math.min(pdf.numPages, MAX_PAGES), textOf: (index) => textOn(pdf, index) },
      });
    })().catch((cause: unknown) => {
      if (!over.signal.aborted) setError(cause instanceof Error ? cause.message : "This PDF could not open.");
    });
    return () => {
      over.abort();
      void task.destroy();
    };
  }, [bytes]);
  useEffect(() => {
    const node = box.current;
    if (!node) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const measure = () => setWidth(Math.floor(node.clientWidth));
    measure();
    // A drag changes the width on every frame. The pages drawn already stretch until it settles.
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(measure, 150);
    });
    observer.observe(node);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, []);
  const pages = opened?.pdf.numPages ?? 0;
  const cited = page !== undefined && Number.isSafeInteger(page) && page >= 1 && page <= pages;
  useFind({ root: box, paged: opened?.paged ?? null, only: cited ? page - 1 : undefined, find, mark });
  const goTo = (index: number) => box.current && goToPage(box.current, index);
  const shown = page === undefined ? Array.from({ length: Math.min(pages, MAX_PAGES) }, (_, i) => i) : [];
  return (
    <div className="pdf" ref={box} style={{ width: `${zoom * 100}%` }}>
      {error && <p role="alert">{error}</p>}
      {locked && !opened && !error && <Password key={String(locked.again)} {...locked} onDone={setLocked} />}
      {!opened && !locked && !error && <p className="muted">Opening the PDF…</p>}
      {opened && page !== undefined && !cited && (
        <p role="alert">
          Page {page} is missing. This PDF has {pages} pages.
        </p>
      )}
      {opened &&
        width > 0 &&
        (cited ? [page - 1] : shown).map((index) => (
          <PdfPage
            key={index}
            pdf={opened.pdf}
            shape={opened.shape}
            index={index}
            width={width}
            onPage={page === undefined ? goTo : undefined}
          />
        ))}
      {opened && page === undefined && pages > MAX_PAGES && (
        <p className="muted">
          Showing the first {MAX_PAGES} of {pages} pages.
        </p>
      )}
    </div>
  );
}

/** Kept only for as long as it takes to open the file: Kipi never stores or sends it. */
function Password({
  again,
  unlock,
  onDone,
}: {
  readonly again: boolean;
  readonly unlock: (password: string) => void;
  readonly onDone: (locked: undefined) => void;
}) {
  return (
    <form
      className="pdf-password"
      onSubmit={(event) => {
        event.preventDefault();
        const password = new FormData(event.currentTarget).get("password");
        if (typeof password !== "string" || password === "") return;
        onDone(undefined);
        unlock(password);
      }}
    >
      <label>
        <span>{again ? "That password didn't open it. Try again." : "This PDF needs its password."}</span>
        <input name="password" type="password" autoComplete="off" aria-invalid={again || undefined} />
      </label>
      <button type="submit" className="primary">
        Open
      </button>
    </form>
  );
}
