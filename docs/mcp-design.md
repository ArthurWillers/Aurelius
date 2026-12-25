# Aurelius MCP Server — Design

The Aurelius MCP server exposes documentation to AI agents over **stdio JSON-RPC 2.0 (NDJSON)**, strictly **read-only**, reusing the same `core/` APIs that power the CLI and static build. No parallel index, no embedded LLM, no write surface, and no shell execution (configured `site.config.json` hooks never run via MCP).

## Transport and framing

- **Command:** `aurelius mcp --site <dir>`.
- **Transport:** stdio JSON-RPC 2.0 over **NDJSON** (one JSON message per newline-delimited line). `Content-Length` framing and JSON-RPC batch arrays are not supported.
- **Line limits and EOF:** maximum line size is **1 MiB** (`1048576` bytes). Oversized lines are discarded without buffering the rest of the line and return `-32600` (`id: null`), keeping the session usable for subsequent lines. Input ending at EOF without a trailing `\n` is still processed.
- **Dispatch:** requests run sequentially in FIFO order to avoid racing on `core/build.mjs` module state.
- **Logging:** diagnostics and errors go exclusively to `stderr`; `stdout` carries only valid JSON-RPC responses.
- **Version:** `serverInfo.version` is read from `package.json`.
- **No HTTP/SSE/Streamable HTTP** in this version.

## Dual-era protocol support

Era selection happens **per request**, not as a locked connection state. A single stdio stream can mix legacy and modern calls.

| Feature | Legacy (`2025-06-18`, `2025-03-26`, `2024-11-05`) | Modern stateless (`2026-07-28`) |
|---------|---------------------------------------------------|---------------------------------|
| Entry point | `initialize` handshake required before `tools/*` | No `initialize` required; call `server/discover` or pass `params._meta["io.modelcontextprotocol/protocolVersion"] = "2026-07-28"` |
| `initialize` | Supported (unsupported version returns `-32602` listing supported legacy versions; never echoed) | Rejected with `-32601` when sent with modern `_meta` |
| `server/discover` | Not part of legacy era | Supported without prior `initialize` |
| `ping` | Returns `{}` | Removed in `2026-07-28`; returns `-32601` without breaking the session |
| Response envelope | Classic MCP result (no `_meta`, no `resultType`, no cache hints) | `resultType: "complete"` and `_meta` (`io.modelcontextprotocol/protocolVersion`, `io.modelcontextprotocol/serverInfo`) |
| Cache hints | None | `ttlMs: 300000`, `cacheScope: "private"` on `server/discover` and `tools/list`; omitted on `tools/call` |
| Unsupported version | `-32602` with `data.supported` and `data.requested` | `-32022` with `data.supported` and `data.requested` |
| Uninitialized request | `-32002` explaining both `initialize` and `2026-07-28` `_meta` | Not applicable (stateless) |
| Notifications | Never execute tools and never emit responses | Never execute tools and never emit responses |
| `notifications/cancelled` | Accepted silently; queued request with matching `requestId` is skipped | Accepted silently on stdio; queued request with matching `requestId` is skipped |

## Error handling

- Invalid JSON returns `-32700` (`id: null`).
- Malformed requests, batch arrays, invalid/`null` request IDs, and lines over 1 MiB return `-32600` (`id: null` when ID is invalid).
- Unknown methods (including `ping` in `2026-07-28` and `initialize` with modern `_meta`) return `-32601`.
- Unknown tools, schema/range validation failures, invalid `_meta`, and unsupported legacy `initialize` versions return `-32602` with the offending field name and expected constraint (no silent clamping).
- Uninitialized legacy calls (`tools/list`, `tools/call`) return `-32002` with instructions for both legacy and modern paths.
- Unsupported modern protocol versions in `params._meta["io.modelcontextprotocol/protocolVersion"]` return `-32022` with `data: { supported: ["2026-07-28"], requested }`.
- Domain/runtime tool errors stay inside the tool result (`isError: true`), keeping protocol and domain error channels separate in both eras. Absolute site root paths are stripped from `isError: true` text so paths stay relative to the site.

## Tools (exactly 5)

All 5 tools carry identical MCP annotations across `server/discover`, legacy `tools/list`, and modern `tools/list`:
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

## Spec divergences (`2026-07-28`)

1. **`server/discover` includes `tools`:** Aurelius embeds the 5 static tool definitions directly inside `server/discover` alongside `supportedVersions`, `capabilities`, `serverInfo`, `_meta`, `ttlMs`, and `cacheScope`. The `2026-07-28` spec separates listing via `tools/list`; Aurelius supports both so modern clients can inspect everything in one round-trip or call `tools/list` as usual.
2. **`notifications/cancelled` kept on stdio:** In `2026-07-28`, `notifications/cancelled` was retired on Streamable HTTP in favor of closing the SSE stream, while remaining valid on `stdio` (`modelcontextprotocol.io`). Aurelius keeps it to skip queued requests before execution.
3. **No SEP-2243 HTTP headers:** Headers such as `MCP-Protocol-Version`, `Mcp-Method`, and `Mcp-Name` apply to HTTP transports and do not exist on stdio NDJSON.

## Explicitly out of scope

- Write tools (creating/editing/deleting docs via MCP) — single-author local repos edit files directly with Git + `aurelius check`.
- Resources and Prompts — documentation access is covered by the 5 read-only tools.
- Multi Round-Trip Requests (MRTR) and elicitation — all 5 tools are single-shot read-only calls.
- Embedded LLM (`askQuestion`) or feedback submission (`submit_feedback`).
- HTTP/SSE/Streamable HTTP transports, vector search, and visual treemap output.
