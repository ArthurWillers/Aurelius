# Aurelius

Aurelius is a local static documentation generator for people and agents. It turns versioned Markdown and diagram sources into an accessible static site, Markdown exports, and a structured JSON API. It does not require a database, hosted service, or a running server in production.

[Source repository](https://github.com/ArthurWillers/Aurelius) · [Issue tracker](https://github.com/ArthurWillers/Aurelius/issues)

## Install

Install the newest semver-tagged GitHub release in the project that owns the documentation. npm resolves the newest release when you run this command; commit the resulting `package-lock.json` to pin the exact commit for local work and CI:

```bash
npm install --save-dev github:ArthurWillers/Aurelius#semver:*
```

Clone the repository only to contribute to Aurelius or maintain a fork:

```bash
git clone https://github.com/ArthurWillers/Aurelius.git
```

```bash
cd Aurelius
```

```bash
npm ci
```

For a temporary local integration, use a direct path instead of global `npm link`:

```bash
npm install --save-dev /absolute/path/to/Aurelius
```

The npm package includes the portable authoring skills under
`node_modules/@avw/aurelius/.agents/skills/`. Running `aurelius init docs` copies
them into the project root at `.agents/skills/`, keeping the documentation and
migration workflows beside the site and available with the exact Aurelius
version installed by the project.

## Create and build a site

Create a new site. If `logo.svg`, `logo.png`, `logo.jpeg`, or `logo.jpg` exists in the current directory, Aurelius copies the first match into the site. Otherwise it creates an editable generic SVG logo. The command also copies the portable skills into `.agents/skills/` at the project root.

```bash
npx --no-install aurelius init docs --title "Product documentation"
```

Validate content, relationships, assets, and diagrams without writing output:

```bash
npx --no-install aurelius check --site docs
```

Build the static site:

```bash
npx --no-install aurelius build --site docs
```

Start a local preview:

```bash
npx --no-install aurelius dev --site docs
```

List supported visual types:

```bash
npx --no-install aurelius visual types
```

Create a Mermaid, HTML, or SVG visual source:

```bash
npx --no-install aurelius visual init release-flow --site docs --kind sankey --format html
```

When `--format` is omitted, Aurelius selects Mermaid only for visual kinds with an equivalent starter. Other kinds require an explicit HTML or SVG format instead of generating a generic diagram under the wrong semantic kind.

Inside this repository, use the package script:

```bash
npm run aurelius -- build --site examples/product-docs
```

## Language configuration

English is the default for a new site. Aurelius only translates built-in interface copy such as search, buttons, navigation controls, metadata, and runtime messages. It never translates your Markdown files or editorial labels.

Set Portuguese interface copy in `site.config.json`:

```json
{
  "language": "pt-BR"
}
```

Set English interface copy explicitly:

```json
{
  "language": "en"
}
```

Write `siteTitle`, `brand`, footer text, and navigation labels in the language you want readers to see.

## Bilingual documentation (i18n)

To publish mirrored content in multiple locales (for example `pt-BR` and `en`) with automatic fallback, per-locale search indexes, `llms.txt` per language, and translation parity checks:

1. Declare `i18n` in `site.config.json`:

```json
{
  "i18n": {
    "defaultLocale": "pt-BR",
    "locales": ["pt-BR", "en"],
    "labels": {
      "pt-BR": "Português",
      "en": "English"
    }
  }
}
```

2. Mirror your Markdown files under `content/<locale>/` using the same document `id` across languages. Keep explicit heading anchors (`## Title {#overview}`) identical between locales.
3. Pages missing in a secondary locale automatically fall back to `defaultLocale` with a visible notice (never 404). To intentionally keep a page in the default locale only, add `i18n: source-only` to its frontmatter. Never set `draft: true` on a translation.
4. Track translation parity with `.aurelius/i18n-lock.json`:

```bash
# Mark translated pages as synced with the current defaultLocale source
npx --no-install aurelius i18n sync --site docs

# Absorb typo or minor source edits without re-translating
npx --no-install aurelius i18n ack --site docs --doc home
```

5. Run `aurelius check --site docs --json` to inspect missing, stale, orphan, draft, or heading-ID mismatch issues.
6. Optionally declare a `glossary` in `site.config.json` (e.g. `{ "settlement": ["acerto", "liquidacao"] }`) or `aliases`/`synonyms` in page frontmatter so search resolves technical terms directly to sections.

A complete bilingual example lives in `examples/bilingual-docs/`. Single-language sites without `i18n` continue to work unchanged.

## MCP server (read-only stdio)

Aurelius ships a read-only stdio JSON-RPC 2.0 (NDJSON) MCP server with 5 tools sharing the same `core/` APIs as the CLI:

- `aurelius_tree` — documentation tree with types, status, translation fallback flags, and estimated tokens per node
- `aurelius_search` — compact inverted index search with diacritic folding, aliases/glossary synonyms, and token costs
- `aurelius_read` — read 1–8 pages or sections in clean Markdown with `max_tokens` cap (`1–200000`, default `4000`) and truncation hint
- `aurelius_schema` — declared page types, rules, views, i18n config, and glossary
- `aurelius_check` — structured validation and translation parity diagnostics (`site.config.json` hooks never run via MCP)

The server supports **both MCP eras per request** on the same stdio stream:

- **Modern stateless (`2026-07-28`):** call `server/discover` directly without `initialize`, or send `params._meta["io.modelcontextprotocol/protocolVersion"] = "2026-07-28"`. Responses include `resultType: "complete"`, `_meta`, and cache hints (`ttlMs: 300000`, `cacheScope: "private"`) on `server/discover` and `tools/list` (omitted on `tools/call`). Unsupported versions return `-32022` with `data.supported` and `data.requested`. `ping` returns `-32601` without breaking the session.
- **Legacy (`2025-06-18`, `2025-03-26`, `2024-11-05`):** requires `initialize` before `tools/*`. Responses omit modern envelope fields, and `ping` returns `{}`. Unsupported versions return `-32602` listing supported legacy versions instead of falling back silently.

By default, `aurelius_tree`, `aurelius_search`, and `aurelius_read` filter out dotfiles, pages with `draft: true`, and pages with non-`public` visibility. Requests run sequentially over NDJSON (1 MiB max line size; EOF without trailing newline is supported), `notifications/cancelled` skips queued requests before execution, and tool arguments are validated explicitly against each tool schema (`-32602`).

See [docs/mcp-design.md](docs/mcp-design.md) for the full dual-era contract, error codes, limits, and spec divergences.

Example MCP client configuration:

```json
{
  "mcpServers": {
    "aurelius": {
      "command": "npx",
      "args": ["--no-install", "aurelius", "mcp", "--site", "docs"]
    }
  }
}
```

Symmetric CLI JSON equivalents: `aurelius tree --json`, `aurelius search <query> --json`, `aurelius read <id> [--section <sec>] --json`, `aurelius schema --json`, and `aurelius check --json`.

See [MIGRATION.md](MIGRATION.md) for upgrading from v0.7.0 and [CHANGELOG.md](CHANGELOG.md) for release notes.

## Site structure

```text
docs/
├── site.config.json
├── content/
├── diagrams/
│   ├── sources/
│   └── artifacts/
└── assets/
```

Each Markdown document has frontmatter with a stable `id`. Use `doc:` links for internal documents, `asset:` links for published assets, and `related` for explicit semantic relationships. The build writes human-facing HTML plus `llms.txt`, Markdown exports, and `api/` JSON projections for agents (including `api/search-index.json` for compact term-to-section lookup).

`visibility` is metadata, not access control for static builds: `aurelius build` emits every non-dotfile document under `content/` into all projections. Protect internal deployments at the host or use separate site inputs, and never put secrets in a site. The MCP read, search, and tree tools filter out dotfiles, `draft: true`, and non-`public` visibility by default. Local `source_refs` are checked as provenance but are not copied into the generated output.

## Publish complete documentation versions

A site can publish several complete documentation sites as one versioned site. Keep a `site.config.json`, content, diagrams, and assets for each version; the root configuration becomes the catalog and selects which version is published at `/`.

```json
{
  "siteTitle": "Product",
  "outputDirectory": "dist",
  "versioning": {
    "current": "2.0",
    "versions": [
      { "id": "2.0", "label": "2.0 · Current", "site": "versions/2.0", "path": "" },
      { "id": "1.x", "label": "1.x · Previous", "site": "versions/1.x", "path": "versions/1.x" }
    ]
  }
}
```

Each path in `site` points to a complete Aurelius site with its own `site.config.json`. The current version must use an empty `path`; secondary versions publish below `versions/`. `aurelius check --site docs` validates every source site. `aurelius build --site docs` builds each version and combines them into the root `dist/`; `aurelius dev --site docs` previews the same assembled output and rebuilds when a version's sources change. The header includes a version selector, and every version exposes `api/versions.json` from its `api/manifest.json` entrypoints.

`aurelius visual init <id> --site docs ...` writes the visual source into the current version's site. The root catalog does not contain Markdown documents of its own.

## GitHub Pages

This repository includes workflows for CI, Pages, and tagged releases. To publish the example site, open **Settings → Pages** in GitHub and select **GitHub Actions** as the source. A push to `master` then publishes `examples/product-docs`.

Do not commit `dist/`: the workflow rebuilds it and uploads only the generated artifact. You may remove a documentation directory and adjust or remove its deployment workflow if you no longer want to publish that site.

Create and push a release tag. The release workflow runs `npm ci`, verifies the package contents, and creates the GitHub Release:

```bash
git tag v0.6.0
```

```bash
git push origin v0.6.0
```

## Project skills

- [Aurelius documentation](.agents/skills/aurelius-documentation/SKILL.md) covers authoring, validating, and publishing an Aurelius site.
- [Documentation migration](.agents/skills/documentation-migration/SKILL.md) covers migrations from Obsidian vaults, including Markdown, Canvas, Bases, links, attachments, and metadata.

Both skill directories are part of the npm tarball; they are not repository-only
development files.

## Diagram rendering

Mermaid parses and automatically lays out declarative diagrams. Aurelius applies
its editorial theme and preserves the complete source grammar. Explicit state
and ER layouts use the editorial renderer when the source fits its supported
port and field contracts; other syntax falls back to Mermaid.

Native architecture and Canvas diagrams retain their authored coordinates.
Their SVG bounds include nodes, groups, routes, arrowheads and wrapped labels,
with content padding. Browser rendering measures the final SVG after fonts load.
Inline viewports adapt to the content aspect ratio. **100%** and **Reset** mean
fit all content; fullscreen refits and restores the previous view on exit.
Use Ctrl/⌘ + wheel or the zoom buttons to magnify, drag to pan, and keyboard
`+`, `-`, arrow keys and `Home` to navigate. SVG export always includes all
content and essential styles, independently of the current zoom.

Quantitative visual kinds describe the document's semantics. Automatic rendering
is available where Mermaid has an equivalent grammar (for example XY charts,
radar, treemap and Sankey). Other charts use authored SVG or HTML; declaring a
kind alone does not create a quantitative renderer. Authored artifacts retain
their declared composition and presentation dimensions.

## Contributing and regression checks

```bash
npm run check
npm test
npm run validate
npm run build
```

Optional visual checks use an installed Chromium browser and Node's built-in
CDP client, with no additional dependencies or browser downloads:

```bash
CHROME_BIN=/path/to/chromium npm run test:visual
```

The checks build temporary fixtures and the example site, exercise desktop and
mobile layout, bounds, zoom, resize, fullscreen, export and print, and save
screenshots, SVGs and a PDF. Set `AURELIUS_VISUAL_OUTPUT` to choose the artifact
directory; otherwise they go into the temporary fixture directory. External
fonts are blocked for reproducible offline screenshots.

## License

Aurelius is available under the [MIT License](LICENSE).
