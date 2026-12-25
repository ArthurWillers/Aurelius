# Aurelius MCP Server — v1 Design

The Aurelius v1 MCP server exposes documentation to AI agents over **stdio JSON-RPC 2.0**, strictly **read-only**, reusing the same `core/` APIs that power the CLI and static build. No parallel index, no embedded LLM, no write surface, and no shell execution (configured `site.config.json` hooks never run via MCP).

## Transport and hygiene

- **Command:** `aurelius mcp --site <dir>` (implemented in Prompt 04).
- **Transport:** stdio JSON-RPC 2.0 (one JSON message per line or `Content-Length` framing).
- **Logging:** diagnostics and errors go exclusively to `stderr`; `stdout` carries only valid JSON-RPC responses.
- **No HTTP/SSE** in v1 (Streamable HTTP local is explicitly deferred to v1.1).

## Tools (exactly 5)

All 5 tools carry MCP annotations:
`readOnlyHint: true`, `idempotentHint: true`, `destructiveHint: false`, `openWorldHint: false`.

Common optional parameters where applicable:
- `response_format`: `"concise"` (default) | `"detailed"`
- `max_tokens`: integer cap (default `4000`). When output exceeds the cap, truncate deterministically and include a corrective hint (e.g., pass `section` or lower scope).
- `locale`: optional locale code (defaults to `i18n.defaultLocale` or site `language`).
- `version`: optional version ID for versioned catalogs.

| Tool | Purpose | Backing core API |
|------|---------|------------------|
| `aurelius_tree` | Return the documentation tree/map with estimated token cost per node. | Document index + `core/tokens.mjs` (extended by Prompt 05 tree map). |
| `aurelius_search` | Query the compact inverted index and return ranked document/section matches with heading path and estimated token cost. | `core/search-index.mjs` |
| `aurelius_read` | Read a full document or a single section (by `id` + optional `section`) in Markdown, including provenance header. | `core/content.mjs` + `markdownForCopy` |
| `aurelius_schema` | Return declared page types, frontmatter schema, and configured rules/views. | `core/schemas.mjs` + site config schema |
| `aurelius_check` | Run validation and parity diagnostics with hooks disabled (`beforeCheck`/`afterCheck` never run via MCP), returning structured issues (`code`, `severity`, `file`, `line`, `locale`, `suggestion`). | `core/validation.mjs` + `core/i18n.mjs` |

## Explicitly out of scope for v1

- Write tools (creating/editing/deleting docs via MCP) — single-author local repos edit files directly with Git + `aurelius check`.
- Embedded LLM (`askQuestion`) or feedback submission (`submit_feedback`).
- Legacy HTTP/SSE transports.
