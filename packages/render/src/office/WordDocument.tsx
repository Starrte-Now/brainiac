// Adapted from T3 Code (apps/web/src/components/files/office/WordDocument.tsx), MIT License, Copyright (c) 2026 T3 Tools Inc. See packages/render/NOTICE.md.
/* oxlint-disable react/no-array-index-key -- Text spans retain their order within an immutable page. */
/* oxlint-disable react/no-unstable-nested-components -- These callbacks return overlays, and are invoked as render functions. */
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { Find } from "../find.ts";
import { useFind } from "../use-find.ts";
import { Loading } from "./chrome.tsx";
import { OfficePages, type PaintPage } from "./OfficePages.tsx";
import { rasterize } from "./vector-pictures.ts";
import { createWorkerClient } from "./worker-rpc.ts";
import {
  layerFont,
  lineHeight,
  type WordMethods,
  type WordPageSize,
  type WordSpan,
  type WordLink,
} from "./word-protocol.ts";

type Opened = {
  pages: readonly WordPageSize[];
  paint: PaintPage;
  engine: ReturnType<typeof createWorkerClient<WordMethods>>;
};

export default function WordDocument(props: {
  bytes: ArrayBuffer;
  onError: (cause: unknown) => void;
  find?: Find | undefined;
  mark?: ReadonlyArray<string> | undefined;
  zoom: number;
}) {
  const { onError, bytes, find, mark, zoom } = props;
  const box = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState<Opened>();
  const scroll = useRef<((index: number, y?: number) => void) | null>(null);
  // Own the document worker and cancel its layout and painting requests when the document changes or unmounts.
  useEffect(() => {
    const controller = new AbortController();
    const worker = new Worker(new URL("./document.worker.ts", import.meta.url), { type: "module" });
    const engine = createWorkerClient<WordMethods>(worker);
    const fail = (error: unknown) => {
      if (!controller.signal.aborted) onError(error);
    };
    worker.addEventListener("error", fail);
    worker.addEventListener("messageerror", fail);
    const buffer = bytes.slice(0);
    const paint = async (
      index: number,
      canvas: HTMLCanvasElement,
      scale: number,
      signal: AbortSignal,
      again = false,
    ): Promise<void> => {
      const painted = await engine.call(
        "paint",
        { index, scale, ratio: window.devicePixelRatio || 1 },
        { key: `paint:${index}`, signal },
      );
      void engine.call("build", { index: index + 1 }, { key: "build", signal }).catch(() => undefined);
      if (!painted) return;
      const context = canvas.getContext("bitmaprenderer");
      if (!context || signal.aborted) {
        painted.bitmap.close();
        return;
      }
      canvas.width = painted.bitmap.width;
      canvas.height = painted.bitmap.height;
      context.transferFromImageBitmap(painted.bitmap);
      if (again || !painted.vectors.length) return;
      const bitmaps = await Promise.all(painted.vectors.map(rasterize));
      if (signal.aborted) {
        bitmaps.forEach((value) => value.bitmap?.close());
        return;
      }
      await engine.call("vectors", bitmaps, {
        transfer: bitmaps.flatMap((value) => (value.bitmap ? [value.bitmap] : [])),
        signal,
      });
      if (!signal.aborted) await paint(index, canvas, scale, signal, true);
    };
    void engine
      .call("open", { bytes: buffer }, { transfer: [buffer], signal: controller.signal })
      .then(async (first) => {
        if (controller.signal.aborted) return;
        setOpened({ pages: first.pages, paint, engine });
        if (!first.loading) return;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        while (!controller.signal.aborted) {
          const step = await engine.call("layout", undefined, { signal: controller.signal });
          if (!step.done) continue;
          if (step.pages.length > 1000) throw new Error("Preview limited to 1,000 pages.");
          setOpened({ pages: step.pages, paint, engine });
          break;
        }
      })
      .catch(fail);
    return () => {
      controller.abort();
      engine.close();
    };
  }, [bytes, onError]);
  const paged = useMemo(
    () =>
      opened
        ? {
            pages: opened.pages.length,
            textOf: async (index: number) =>
              (await opened.engine.call("text", { index }))
                .map(({ text, after }) => text + (after === "br" ? "\n" : after === "tab" ? "\t" : ""))
                .join(""),
          }
        : null,
    [opened],
  );
  useFind({ root: box, paged, find, mark });
  if (!opened) return <Loading />;
  const follow = (link: WordLink) => {
    if (link.kind === "external") {
      window.open(link.url, "_blank", "noopener,noreferrer");
      return;
    }
    void opened.engine
      .call("bookmark", { name: link.bookmark })
      .then((target) => {
        if (target) scroll.current?.(target.index, target.y);
      })
      .catch(onError);
  };
  return (
    <div ref={box} className="office-flow">
      <OfficePages
        zoom={zoom}
        pages={opened.pages}
        paint={opened.paint}
        label="Page"
        scrollRef={scroll}
        onError={onError}
        overlay={(index) => (
          <WordTextLayer engine={opened.engine} index={index} page={opened.pages[index]} follow={follow} />
        )}
      />
    </div>
  );
}

function WordTextLayer(props: {
  engine: Opened["engine"];
  index: number;
  page: WordPageSize | undefined;
  follow: (link: WordLink) => void;
}) {
  const { engine, index, page, follow } = props;
  const [spans, setSpans] = useState<readonly WordSpan[]>([]);
  // Request selectable text from the document worker and cancel the request when its page leaves the viewport.
  useEffect(() => {
    if (!page) return;
    const controller = new AbortController();
    void engine
      .call("text", { index: index }, { signal: controller.signal })
      .then(setSpans)
      .catch(() => undefined);
    return () => controller.abort();
  }, [engine, index, page]);
  return (
    <div
      className="office-text-layer"
      data-layer
      style={{ containerType: "inline-size", fontFamily: layerFont, fontSize: 0, lineHeight }}
    >
      {spans.map((span, index) => {
        const text = (
          <span
            dir={span.dir}
            role={span.link ? "link" : undefined}
            tabIndex={span.link ? 0 : undefined}
            aria-label={span.title}
            title={span.title}
            style={{
              left: `${span.left * 100}%`,
              top: `${span.top * 100}%`,
              fontSize: `${span.size * 100}cqw`,
              transform: span.transform,
              cursor: span.link ? "pointer" : "text",
            }}
            onClick={(event) => {
              if (span.link && event.button === 0 && (getSelection()?.isCollapsed ?? true)) follow(span.link);
            }}
            onKeyDown={(event) => {
              if (span.link && event.key === "Enter") {
                event.preventDefault();
                follow(span.link);
              }
            }}
          >
            {span.text}
          </span>
        );
        return (
          <Fragment key={index}>
            {text}
            {span.after === "br" ? <br /> : span.after === "tab" ? "\t" : null}
          </Fragment>
        );
      })}
    </div>
  );
}
