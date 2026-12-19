# Roadmap

Four phases, each usable on its own. M0 is private: the team dogfoods it on their own records. Outside users
arrive after M1, once the eval gates pass. Authorization, approvals, audit and the cross-tenant and canary suites
ship before the first remote MCP. Sizes are relative. Week estimates come after M0, once sync and the daemon have
been built.

| Phase                       | MCP tools                                                     | Size    |
| --------------------------- | ------------------------------------------------------------- | ------- |
| M0 Record and sync          | describe, query, get, add, create, update, undo, request_info | largest |
| M1 Retrieval, filing, trust | + search, related, ask                                        | large   |
| M2 Applications             | + draft                                                       | medium  |
| M3 Hands-off                | + organize, fill_form                                         | medium  |

**M0 ships**:

- `packages/core`, `base` and `sync`. Raw-markdown notes with node-level patching. The Base DO. The protocol with
  high-water marks. The daemon on macOS and Linux.
- Sign-in and MCP OAuth (Better Auth at first, Clerk since December 2026). Passkey approvals. Vault storage and
  the vault-document flag. Tokens and scopes. The authorization projection. Audit. The jobs outbox.
- Cross-tenant and canary suites.
- The site editor (form and CodeMirror) and viewer for markdown, PDF and images. Office, CSV and media come in M1.
- The Claude Code plugin, skill and hook.

**M1 ships**: ingest (`toMarkdown`, embeddings, chunk families). FTS5, vectors and graph. "File my inbox"
(headless Claude Code locally, the connector in the cloud). Imports of CVs, LinkedIn exports and existing OKF
vaults. The Windows daemon and its real-filesystem tests. Overview and review. Detectors. Questions. The evals
harness. Parity, chaos and security suites.

**M2 ships**: the tracker with requirement checks. Typst CVs and resumes. Documents and expiry. Packets. Letters
(status only). The GitHub App. ORCID and DOIs. Polar billing.

**M3 ships**: the extension's form fill using the vault. Structure growth and `organize`. Customization. Drift
checks through treg. Links.

**Later, when real use asks for it**: sealed letters, photos to spec, a public profile page, more connectors
(Kaggle, Hugging Face, app stores, Credly), agent-run commands with secrets, hosted form filling, opportunity
search, counselor views, the in-site Ask box and hosted filer for API-key users, Vectorize for very large
records, rerankers, Neon Realtime if it replaces the DO layer, and a native phone app.
