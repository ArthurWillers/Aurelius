# Aurelius MCP Server — Design

The Aurelius MCP server exposes documentation to AI agents over **stdio JSON-RPC 2.0 (NDJSON)**, strictly **read-only**, reusing the same `core/` APIs that power the CLI and static build. No parallel index, no embedded LLM, no write surface, and no shell execution (configured `site.config.json` hooks never run via MCP).

## Transport and hygiene

- **Command:** `aurelius mcp --site <dir>`.
- **Transport:** stdio JSON-RPC 2.0 over **NDJSON** (one JSON message per newline-delimited line). `Content-Length` framing and JSON-RPC batch arrays are not supported.
- **Dispatch:** requests run sequentially in FIFO order to avoid racing on `core/build.mjs` module state.
- **Logging:** diagnostics and errors go exclusively to `stderr`; `stdout` carries only valid JSON-RPC responses.
- **Version:** `serverInfo.version` is read from `package.json`.
- **Protocol negotiation:** supports `2025-06-18`, `2025-03-26`, and `2024-11-05`. Unsupported requested versions fall back to the latest supported version (`2025-06-18`).
- **Notifications and `ping`:** `ping` returns `{}`. Notifications (messages without `id`) never execute tools and never emit responses.
- **Errors:** invalid JSON returns `-32700` (`id: null`); malformed requests, batches, or invalid/`null` request IDs return `-32600` (`id: null` when ID is invalid); unknown methods return `-32601`; unknown tools and schema/range validation failures return `-32602` with the offending field name and expected constraint (no silent clamping). Runtime tool errors (`isError: true`) strip the absolute site root path so paths stay relative to the site.
- **No HTTP/SSE** in this version.

## Tools (exactly 5)

All 5 tools carry MCP annotations:
`readOnlyHint: true`, `idempotentHint: true`, `destructiveHint: false`, `openWorldHint: false`.

Content filtering: `aurelius_tree`, `aurelius_search`, and `aurelius_read` exclude dotfiles/dot-directories, pages with `draft: true`, and pages whose `visibility` is not `"public"` by default. `aurelius_check` still validates all non-dotfile pages in the site.

Common optional parameters where applicable:
- `response_format`: `"concise"` (default) | `"detailed"` (`aurelius_tree`, `aurelius_search`).
- `max_tokens`: integer between `1` and `200000` (`aurelius_tree` optional; `aurelius_read` default `4000`). When output exceeds the cap, truncate deterministically and include a corrective hint.
- `locale`: optional non-empty locale code (defaults to `i18n.defaultLocale` or site `language`).

| Tool | Arguments | Purpose | Backing core API |
|------|-----------|---------|------------------|
| `aurelius_tree` | `locale?`, `response_format?`, `max_tokens?` | Return the documentation tree/map with estimated token cost per node. | `core/tree-map.mjs` + `core/tokens.mjs` |
| `aurelius_search` | `query`, `locale?`, `limit?` (`1–50`, default `10`), `response_format?` | Query the compact inverted index and return ranked document/section matches with heading path and estimated token cost. | `core/search-index.mjs` |
| `aurelius_read` | `ids` (string or array of `1–8` non-empty strings), `section?`, `locale?`, `max_tokens?` (`1–200000`, default `4000`) | Read 1 to 8 documents or a specific section in clean agent Markdown with fallback metadata and truncation hint. | `core/content.mjs` (`stripAudienceBlocks`) + `core/tokens.mjs` |
| `aurelius_schema` | none | Return declared page types, fields, states, transitions, declarative rules, views, i18n config, and glossary. | `core/schema-types.mjs` + site config |
| `aurelius_check` | `strict?` (boolean, default `false`) | Run validation and parity diagnostics with hooks disabled (`beforeCheck`/`afterCheck` never run via MCP), returning structured issues (`code`, `severity`, `file`, `line`, `locale`, `suggestion`). | `core/versioning.mjs` + `core/build.mjs` (`checkOnly: true, runHooks: false`), `core/validation.mjs`, `core/i18n.mjs` |

## Explicitly out of scope

- Write tools (creating/editing/deleting docs via MCP) — single-author local repos edit files directly with Git + `aurelius check`.
- Embedded LLM (`askQuestion`) or feedback submission (`submit_feedback`).
- HTTP/SSE transports, vector search, and visual treemap output.
