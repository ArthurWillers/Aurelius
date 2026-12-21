# Changelog

All notable changes to Aurelius are documented in this file.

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
