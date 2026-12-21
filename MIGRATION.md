# Migrating from Aurelius v0.7.0 to v1.0.0

Single-language sites without `i18n`, `types`, `rules`, or `hooks` continue to build and validate with zero config changes.

## What changed

### Bilingual content (`i18n`)
- Declare `i18n` in `site.config.json` with `defaultLocale`, `locales`, and optional `labels`.
- Place mirrored Markdown under `content/<locale>/` using matching document `id` values and explicit heading anchors (`## Heading {#id}`).
- Missing translations fall back automatically to `defaultLocale` with a visible notice (never 404). Unprefixed legacy URLs redirect to `<defaultLocale>/`.
- Translation parity is tracked in `.aurelius/i18n-lock.json` (v2 section-level SHA-256 hashes, reflow-insensitive). v1 locks are read seamlessly.
- Commands: `aurelius i18n sync --site <dir> [--doc <id>] [--locale <loc>] [--section <sec>]` and `aurelius i18n ack --site <dir> [--doc <id>] [--section <sec>]`.

### Structured diagnostics & redirects
- `aurelius check --json` reports `severity` (`error`, `warning`, `off`), optional `locale`, and `errorCount`/`warningCount`.
- Warnings (`unlisted-in-nav`, `link-to-unpublished`, `invalid-external-link`) do not fail `check` unless `--strict` is passed. Override severities under `check.severity` in `site.config.json`.
- Reverse link index: `aurelius backlinks <docId> --site <dir> [--json]`.
- Frontmatter `aliases:` emits bounce HTML redirects in every locale and `dist/_redirects`, with `alias-collision` checks.

### Reading UI & themes
- Light and dark themes are built in (`:root[data-theme="dark"]` + `prefers-color-scheme: dark` fallback) with an anti-flash init script and a masthead toggle persisted in `localStorage` (`aurelius-theme`).
- See [DESIGN.md](DESIGN.md) for tokens to customize without breaking upgrades.
- Added breadcrumbs, left-aligned prose (`max-width: 68ch`), sticky TOC, search term highlighting (`<mark>`), empty state, `/` shortcut, `:focus-visible` outlines, 44px mobile touch targets, and `prefers-reduced-motion: reduce`.

### Programmable docs & MCP
- Declare `types` (built-in `decision`, `question`, `proposal`, or custom types) and scaffold with `aurelius new <type> <id> --site <dir>`.
- Declare `rules` with closed operators (`eq`, `neq`, `in`, `contains`, `exists`, `before`, `after`, `count_gte`, `count_lte`) — zero arbitrary code execution.
- Declare `hooks` (`beforeCheck`, `afterCheck`, `beforeBuild`, `afterBuild`) calling external commands (opt-in `veto: true`).
- Declarative views in `views/*.json` (`{{view:<id>}}`) with `deriveStatus` and live references (`{{ref:<docId>.<field>}}`).
- Schema-derived skills: `aurelius skills install|status|update --site <dir>` (never overwrites user-edited skills).
- Read-only stdio MCP server with 5 tools: `aurelius mcp --site <dir>`. Symmetric CLI JSON commands: `tree`, `search`, `read`, `schema`, `check`.

### Tree map, search & cache
- Unified tree map emitted to `api/tree.json` (also served by `aurelius tree --json` and MCP `aurelius_tree`).
- Cross-locale glossary synonyms (`glossary.<term>.translations`), excerpts (`snippet`), and empty-search suggestions.
- Budget and blind-node audit in `check --json` (`tokens.budget`) plus `aurelius agents-index --site <dir>` (<4 KB).
- Incremental search-index cache at `.aurelius/index-cache.json` (safe recovery on invalid/old cache; gitignored).

## Rollback

To return to v0.7.0, pin the previous release in `package.json`:

```bash
npm install --save-dev github:ArthurWillers/Aurelius#v0.7.0
```
