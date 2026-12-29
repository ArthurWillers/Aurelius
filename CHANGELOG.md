# Changelog

All notable changes to Aurelius are documented in this file.

## v1.2.4 (2026-12-29)

### Security
- Ran `npm audit fix` (no `--force`) to update `dompurify` to `3.5.2` and `es-toolkit` to `1.54.0`, resolving the remaining high-severity advisories (`GHSA-mc5p-3gj7-h877` and DOMPurify advisories). `npm audit` now reports 0 vulnerabilities.

## v1.2.3 (2026-12-29)

### Security
- Overrode transitive `katex` dependency to `^0.18.2` to fix `GHSA-238p-pmpm-9mq7` without bumping `mermaid` to a breaking major version.

## v1.2.2 (2026-12-25)

### Build, dev server & reliability
- Split `core/build.mjs` into focused modules under `core/build/` (`context`, `loader`, `markdown`, `diagrams`, `diagrams-mermaid`, `html`, `emit`, `agent-artifacts`, `init`).
- Improved `core/dev.mjs` rebuild scheduling (`createRebuildScheduler`) and deduplicated watched paths (`collectWatchTargets`).
- Hardened `core/hooks.mjs` timeout and output buffer handling.
- Escaped highlighted search matches safely in `runtime/site.js`.
- Added regression test suites for build context concurrency, dev rebuilds/syntax highlighting, and hooks.

## v1.2.1 (2026-12-25)

### Skills & agent docs
- Updated portable `.agents/skills/aurelius-documentation` (`SKILL.md` and `references/content-contract.md`) to cover MCP dual-era consumption, CLI JSON commands, `i18n`, audience blocks, `aliases`/`synonyms`, `draft`, `types`/`rules`/`views`, and `visibility` vs MCP filtering.
- Updated `.agents/skills/documentation-migration/SKILL.md` to reflect `aliases` redirects/search indexing and declarative `views/*.json` (`{{view:id}}`).
- Updated `AGENTS.md` to prioritize MCP and CLI JSON before reading `dist/`.
- Upgraded generated skills in `core/skills.mjs` (`SKILLS_VERSION = "1.2.0"`) with status transitions, built-in validation invariants, applicable site `rules`, real `i18n` locales/glossary, and parity diagnostic codes.

## v1.2.0 (2026-12-24)

### MCP dual-era (`2026-07-28` + legacy)
- Added `server/discover` without requiring prior `initialize`, returning `supportedVersions`, `capabilities`, `serverInfo`, and the 5 static `tools`.
- Negotiated protocol era **per request** without locking connection state: legacy clients (`2025-06-18`, `2025-03-26`, `2024-11-05`) use `initialize`; modern stateless clients pass `params._meta["io.modelcontextprotocol/protocolVersion"] = "2026-07-28"`. Uninitialized legacy requests return `-32002` teaching both paths.
- Rejected unsupported legacy versions in `initialize` with `-32602` (listing supported versions in `data.supported`, instead of silently falling back to `2025-06-18`), and rejected unsupported modern versions with `-32022` and `data: { supported, requested }`.
- Added modern response envelope (`resultType: "complete"` and `_meta` with `protocolVersion` and `serverInfo`) strictly on `2026-07-28` responses; legacy responses remain unchanged.
- Added honest cache hints (`ttlMs: 300000`, `cacheScope: "private"`) on modern `server/discover` and `tools/list`, omitted on `tools/call` and legacy responses.
- Kept tool annotations (`readOnlyHint: true`, `idempotentHint: true`, `destructiveHint: false`, `openWorldHint: false`) identical across `server/discover` and both `tools/list` eras, and kept domain errors (`isError: true`) separate from JSON-RPC protocol errors.

### MCP transport hygiene & docs
- Supported `notifications/cancelled` on stdio to skip queued requests before execution without emitting responses.
- Removed `ping` only in the `2026-07-28` era (`-32601` without breaking the session), keeping legacy `ping` returning `{}`.
- Bounded NDJSON line reading to 1 MiB (`1048576` bytes), returning `-32600` (`id: null`) on oversized lines without crashing or stalling subsequent requests, and handled EOF without trailing newline.
- Updated `docs/mcp-design.md`, `README.md`, and `CHANGELOG.md` with the dual-era contract, limits, and `2026-07-28` spec divergences.

## v1.1.0 (2026-12-24)

### MCP security
- Disabled `site.config.json` hook execution (`beforeCheck`/`afterCheck`) during `aurelius_check` via MCP (`runHooks: false`). CLI `check`/`build` behavior is unchanged.
- Ignored JSON-RPC notifications (messages without `id`) without executing tools or emitting responses.
- Serialized stdio request dispatch in FIFO order to avoid racing on `core/build.mjs` module state.

### MCP protocol & validation
- Added `ping` returning `{}`.
- Added `protocolVersion` negotiation (`2025-06-18`, `2025-03-26`, `2024-11-05`) with fallback to `2025-06-18`.
- Returned proper JSON-RPC errors: `-32700` for invalid JSON, `-32600` for batches/malformed requests/`id: null`, `-32601` for unknown methods, and `-32602` for unknown tools or invalid arguments.
- Validated tool arguments explicitly against declared schemas (no silent clamping): `ids` (`1–8` non-empty strings), `limit` (`1–50`), `max_tokens` (`1–200000`), `response_format` enum, and boolean `strict`.

### Content exposure & polish
- Filtered dotfiles/dot-directories, `draft: true`, and non-`public` visibility out of `aurelius_tree`, `aurelius_search`, and `aurelius_read` by default.
- Ignored dotfiles/dot-directories in `collectFiles` and `collectVersionDocIds`.
- Sanitized absolute site root paths from runtime MCP tool errors and read `serverInfo.version` from `package.json`.
- Updated `docs/mcp-design.md` and `README.md` to document NDJSON framing, disabled hooks, default filtering, and the actual 5-tool contract.

## v1.0.0 (2026-12-21)

### Bilingual documentation (`i18n`)
- Mirrored `content/<locale>/` structure with automatic fallback to `defaultLocale` (no 404s) and root redirects for unprefixed URLs.
- `.aurelius/i18n-lock.json` v2 with reflow-insensitive per-section SHA-256 hashes, v1 compatibility, `aurelius i18n sync`, and `aurelius i18n ack --section`.
- Per-locale `api/`, `markdown/`, `llms.txt`, `llms-full.txt`, `search-index.json`, `tokens.byLocale`, locale switcher preserving current page, `hreflang`/`canonical`, and fallback badges in navigation.

### Diagnostics, agent surface & redirects
- `check --json` emits `severity`, `locale`, `errorCount`, and `warningCount` with configurable `check.severity` and `--strict` mode.
- Added `unlisted-in-nav`, `link-to-unpublished`, `invalid-external-link` (allows `localhost`/IPv6), and `alias-collision` checks.
- Added `aurelius backlinks <docId>` reverse link lookup.
- Added `<!-- aurelius:agent-only -->` and `<!-- aurelius:human-only -->` blocks, token-annotated and sliced `llms.txt`, `404.md` agent recovery page, `search_boost`/`search_exclude`, and alias redirects (`_redirects` + bounce HTML).
- Old-version banner (`.version-notice`) with same-page link or honest fallback when missing in latest version.

### Reading UI
- Designed warm graphite dark theme (`[data-theme="dark"]` + `prefers-color-scheme`) with anti-flash init script and toggle persisted in `localStorage`.
- Left-aligned prose (`68ch`), sticky TOC, breadcrumbs, tabular-nums tables, search term highlighting (`<mark>`), empty state, `/` shortcut, `:focus-visible`, 44px mobile touch targets, `prefers-reduced-motion`, and [DESIGN.md](DESIGN.md).

### Programmable docs, MCP & skills
- Declarative `types` (`core/schema-types.mjs`) with built-in `decision`, `question`, and `proposal` schemas and `aurelius new`.
- Typed declarative `rules` (`core/rules.mjs`) with closed operator set (zero arbitrary code execution).
- External command `hooks` (`core/hooks.mjs`) with opt-in `veto: true`.
- Declarative `views/*.json` (`core/views.mjs`) with derived status and `{{ref:<docId>.<field>}}` live references.
- Read-only stdio JSON-RPC 2.0 MCP server (`core/mcp.mjs`) exposing 5 tools: `aurelius_tree`, `aurelius_search`, `aurelius_read`, `aurelius_schema`, `aurelius_check`.
- Symmetric CLI JSON commands: `tree`, `search`, `read`, `schema`, `check`.
- Schema-derived `SKILL.md` generator (`core/skills.mjs`) with edit-safe `aurelius skills install|status|update`.

### Tree map, search & incremental cache
- Unified tree map (`core/tree-map.mjs`, `api/tree.json`, CLI, MCP) with derived summaries and per-node token estimates.
- Cross-locale glossary synonyms, excerpts (`snippet`), and empty-search suggestions.
- Token budget audit (`fits`/`tight`/`exceeds`), `blindNodes` detection, and `aurelius agents-index` (<4 KB).
- Incremental `.aurelius/index-cache.json` (`core/cache.mjs`) with safe recovery on corrupt cache.

### Real-site fixes
- Fixed versioned `check --json` marking `ok: false` when only warnings were present (`core/versioning.mjs`).
- Allowed `http://localhost` and IPv6 literals in `invalid-external-link` syntax check (`core/validation.mjs`).

### Deferred to v1.1
- Visual Squarified treemap (area = tokens, color = parity/budget).
- Opt-in vector/semantic search (only if real query suites show gaps in BM25/glossary).
- `budget diff` between git refs.
- Streamable HTTP local MCP transport.
- Advanced hooks (parallel execution, caching, retry).
- Extended declarative views beyond core table/filter/sort/deriveStatus.
- Browser visual screenshot verification (Chromium was unavailable in the release environment).

## v0.7.0 (2026-12-19)
- `check --json`, token cost report, recoverable sections, compact inverted search index, diagram-as-data projections.
