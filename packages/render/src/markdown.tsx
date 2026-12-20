// Adapted from T3 Code (packages/shared/src/markdownPipeline.ts and apps/web/src/components/chat/markdownRenderer.ts),
// MIT License, Copyright (c) 2026 T3 Tools Inc. See packages/render/NOTICE.md.
import type { Element, Root } from "hast";
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import type { ExtraProps } from "hast-util-to-jsx-runtime";
import { isValidElement } from "react";
import type { ComponentProps, ReactElement } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { VFile } from "vfile";

import { remarkGithubAlerts } from "./alerts.ts";
import { Formula } from "./math.tsx";

export const SANITIZE_SCHEMA = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    code: [["className", /^language-./, "math-inline", "math-display"]],
    blockquote: [...(defaultSchema.attributes?.["blockquote"] ?? []), "dataAlert"],
  },
} satisfies Parameters<typeof rehypeSanitize>[0];

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkMath, { singleDollarTextMath: true })
  .use(remarkGithubAlerts)
  // Without allowDangerousHtml, raw HTML in the markdown never becomes part of the tree.
  .use(remarkRehype)
  .use(rehypeSanitize, SANITIZE_SCHEMA)
  .freeze();

const classOf = (node: Element | undefined) => {
  const value = node?.properties["className"];
  return Array.isArray(value) ? value.map(String) : [];
};

const COMPONENTS = {
  code: ({ node, children, ...props }: ComponentProps<"code"> & ExtraProps) => {
    const classes = classOf(node);
    const display = classes.includes("math-display");
    if (display || classes.includes("math-inline")) {
      const tex = (node?.children ?? []).map((child) => ("value" in child ? child.value : "")).join("");
      return <Formula tex={tex} display={display} />;
    }
    return <code {...props}>{children}</code>;
  },
  a: ({ node: _node, children, ...props }: ComponentProps<"a"> & ExtraProps) => (
    <a {...props} target="_blank" rel="noopener noreferrer nofollow">
      {children}
    </a>
  ),
};

const MAX_CACHED_CHARS = 500_000;
const ENTRY_OVERHEAD_CHARS = 200;
const rendered = new Map<string, ReactElement>();
let cachedChars = 0;

const entrySize = (key: string) => key.length + ENTRY_OVERHEAD_CHARS;

function remember(key: string, element: ReactElement) {
  if (entrySize(key) > MAX_CACHED_CHARS / 4) return;
  rendered.set(key, element);
  cachedChars += entrySize(key);
  for (const oldest of rendered.keys()) {
    if (cachedChars <= MAX_CACHED_CHARS) break;
    rendered.delete(oldest);
    cachedChars -= entrySize(oldest);
  }
}

export function renderMarkdown(text: string): ReactElement {
  const cached = rendered.get(text);
  if (cached !== undefined) {
    rendered.delete(text);
    rendered.set(text, cached);
    return cached;
  }
  const file = new VFile(text);
  const tree: Root = processor.runSync(processor.parse(file), file);
  const element: unknown = toJsxRuntime(tree, {
    Fragment,
    components: COMPONENTS,
    ignoreInvalidStyle: true,
    jsx,
    jsxs,
    passKeys: true,
    passNode: true,
  });
  if (!isValidElement(element)) throw new Error("Expected a React element for the Markdown root.");
  remember(text, element);
  return element;
}

export function Markdown({ text, className }: { readonly text: string; readonly className?: string }) {
  return <div className={className ?? "markdown"}>{renderMarkdown(text)}</div>;
}
