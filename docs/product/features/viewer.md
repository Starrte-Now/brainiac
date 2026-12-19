# Viewer

Every note and file opens in one pane with its metadata (type, issuer, expiry, what it proves) beside it. T3 Code
(MIT) already renders markdown, code, diffs, PDFs, Office files and tables well. Kipi uses the same public
libraries and copies T3's small glue files with the MIT notice.

| Kind                                  | Renderer (as in T3 Code)                                                                                                                                   | Safety                                                                                                          |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Markdown note                         | `unified` 11 pipeline (below)                                                                                                                              | Raw HTML stripped by the sanitizer allowlist (`packages/render/src/markdown.test.tsx`)                          |
| Code, JSON, YAML                      | Text files show as plain text. Not built yet: highlighting with `@pierre/diffs` and `@pierre/highlights` WASM lexers, and a viewer for JSON and YAML files | Not built yet: size cap, then streaming                                                                         |
| Diffs (proposals, history, approvals) | Each changed field before and after (`Plan` in `apps/web/src/components/Approval.tsx`). Not built yet: `@pierre/diffs`                                     | n/a                                                                                                             |
| Folder tree                           | `@pierre/trees` with search                                                                                                                                | n/a                                                                                                             |
| PDF                                   | `pdfjs-dist` with its text layer. Not built yet: citations opening the page with the value highlighted                                                     | From `usercontent.<domain>`, scripting off                                                                      |
| Word, Excel, PowerPoint               | T3's OpenXML viewer (`@betteroffice` engines), each format laid out and painted in its own web worker, all in the browser                                  | Macros never run: the VBA project never reaches an engine                                                       |
| CSV, large text                       | Virtualized table in a web worker, text as plain text                                                                                                      | n/a                                                                                                             |
| Images, audio, video                  | The browser decodes images. Native players play the bytes from memory (below)                                                                              | Served from `usercontent.<domain>`. Not built yet: re-encoded thumbnails and EXIF stripped from downloads       |
| HTML file                             | Sandboxed iframe on `usercontent.<domain>`                                                                                                                 | No scripts, strict CSP, no cookies on that domain (`apps/worker/src/usercontent.ts`)                            |
| Note editing                          | CodeMirror 6 markdown source with the unified preview beside it, and a schema form for fields (below)                                                      | Validated as you type                                                                                           |
| Secrets                               | Name, policy, last use. The value only after a passkey check                                                                                               | To an agent only with the sensitive scope and a separately approved direct-reads grant, identity numbers masked |

**Markdown** goes through `unified` 11 with `remark-parse`, `remark-gfm`, `remark-math` (KaTeX) and GitHub
alerts, then `rehype-sanitize`. It renders through `hast-util-to-jsx-runtime` with a parse cache. Front-matter
shows as a form above the body.

**Media** players play bytes fetched once into memory. A file link opens once, so a player can't range-request
it.

**Editing** keeps the body as markdown source, so your text is never re-serialized. The schema-driven form
patches only the YAML node it changes.

Navigation: the folder tree with search, and a command palette (`⌘K`: note titles and pages, offline). Not built
yet: a table per type with filters, a one-hop graph around the open note, a timeline, and search and `ask` in the
palette. Stored `Question` notes stay out of both (`notesOf` in `apps/web/src/record.ts`). They stay stored for
authorized agents and are answered on `/questions`. The PWA
uses the same viewer on phones.
