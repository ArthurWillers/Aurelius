---
name: aurelius-documentation
description: Create, revise, consume, or validate Aurelius documentation sites from Markdown plus native, SVG, or authored-HTML visuals. Use for Aurelius sites, not generic prose or unrelated diagrams.
---

# Aurelius Documentation

Use this repository-local skill from any agent harness that discovers project skills. Keep an Aurelius site useful as an editorial static site, Markdown exports, a structured JSON API, and a read-only MCP surface. Edit sources, never generated `dist/` files.

## Consume an existing site (token-efficient path)

When reading documentation rather than editing it, avoid dumping whole folders or HTML into context:

1. **MCP first** (`aurelius mcp --site <path>`, stdio JSON-RPC 2.0 NDJSON, read-only, dual-era `2026-07-28` stateless + legacy):
   - Start with `aurelius_tree` to inspect pages, types, statuses, fallback flags, and token budgets.
   - Narrow with `aurelius_search` (inverted index with diacritic folding and glossary/alias synonyms).
   - Fetch only what you need with `aurelius_read` (`ids` 1–8, optional `section`, `max_tokens`).
   - Use `aurelius_schema` for declared page types, rules, views, i18n, and glossary; `aurelius_check` for deterministic diagnostics (hooks never run via MCP).
2. **CLI JSON fallback** when MCP is not attached: `aurelius tree --json`, `aurelius search <query> --json`, `aurelius read <id> [--section <sec>] --json`, `aurelius schema --json`, `aurelius backlinks <id> --json`, `aurelius check --json`.
3. **Built projection fallback** when only `dist/` is available: read `dist/llms.txt` → `dist/api/manifest.json` → `dist/api/search-index.json` → `dist/api/documents/{id}.json` (`preamble` and `sections[].markdown`) and `dist/api/graph.json`.

## Locate and inspect

Find `site.config.json` first. Its directory is the site root. Inspect the relevant `content/` Markdown, `diagrams/*.json`, `views/*.json`, and technical sources before documenting behavior. Create a site only when the user requests one.

If the root `site.config.json` declares `versioning`, treat it as a catalog rather than a content site. Each `versioning.versions[].site` is a complete independent Aurelius site with its own configuration, content, diagrams, and assets. The `current` entry must publish at the root (`path: ""`); secondary entries publish under `versions/`. Make product changes in the correct version's sources and do not merge their content folders. Run `check`, `build`, and `dev` against the catalog root so every version is validated and the combined publication is previewed. `visual init --site <catalog-root>` targets the current version.

Read [the content contract](references/content-contract.md) before adding a document or changing frontmatter, i18n, or relations. When creating or revising a visual, also read [the visual authoring contract](references/html-visuals.md).

## Use the CLI

Prefer explicit commands:

```text
aurelius init <path> [--title <title>] [--logo <logo.svg|logo.png>]
aurelius new <type> <id> --site <path> [--title <title>]
aurelius visual init <id> --site <path> --kind <kind> [--format mermaid|html|svg]
aurelius check --site <path> [--json] [--strict]
aurelius build --site <path>
aurelius dev --site <path> [--port 4173]
aurelius tree|search|read|schema|backlinks --site <path> --json
aurelius i18n sync|ack --site <path> [--doc <id>] [--locale <locale>] [--section <sec>]
aurelius skills install|status|update --site <path>
aurelius mcp --site <path>
```

When working in the Aurelius source repository, use `npm run aurelius -- <command>`. In a consumer project, use its locally installed `aurelius` executable (`npx --no-install aurelius ...`). Do not assume a particular agent harness or package runner.

## Write with provenance, i18n, and programmable contracts

- Keep each note narrowly scoped and give it a stable `id`.
- Use `source_refs` for files that substantiate implementation facts; do not manufacture references merely to fill the field.
- Model relationships with `related` so agents can traverse the domain without inferring links from page layout.
- Use standard Markdown with a `doc:` destination for internal body links and `asset:` only for files under `assets/` that must be published. Links between published version sites use ordinary relative URLs based on their output paths.
- Use `aliases` for stable old slugs/redirects and `synonyms` (or site-level `glossary`) for domain terms in search.
- Use `<!-- aurelius:agent-only -->` / `<!-- aurelius:human-only -->` blocks when guidance is strictly for one audience.
- **Visibility vs MCP:** treat `visibility` as descriptive metadata for static builds—`aurelius build` emits every non-dotfile page in `content/` into HTML and `dist/`. Never place secrets in an Aurelius site. By contrast, MCP `aurelius_tree`, `aurelius_search`, and `aurelius_read` filter out dotfiles, `draft: true`, and non-`public` pages by default.
- **Bilingual sites (`i18n`):** mirror documents under `content/<locale>/` with the same `id` and identical explicit heading anchors (`## Title {#anchor}`). Never set `draft: true` on a translation; use `i18n: source-only` for default-locale-only pages. After translating or making typo-only source edits, run `aurelius i18n sync` or `aurelius i18n ack --section`.
- **Programmable docs:** when `site.config.json` declares `types` (`decision`, `question`, `proposal`, or custom), `rules`, or `views`, scaffold pages with `aurelius new <type> <id>`, remove all `<!-- TODO: ... -->` markers, and run `aurelius skills install --site <path>` to generate schema-aware per-type and parity skills without overwriting local edits.
- Never edit `dist/`; it is a disposable projection.

## Choose the visual source deliberately

Create a visual only when it explains the subject better than prose or a small table. Aurelius supports four authoring paths: Mermaid declarative source (the CLI default only when it has an equivalent starter for the selected kind), native semantic JSON, an accessible `svgSource`, and a complete isolated `htmlSource`. If the CLI requires an explicit HTML or SVG format, do not bypass that guard with a generic Mermaid flowchart under another semantic kind. Prefer Mermaid when the subject fits its grammar and native JSON when Aurelius owns a specialized semantic layout. Use SVG for a fixed vector composition and authored HTML for editorial layout, advanced charts, or restrained interaction. Do not flatten useful semantics into presentation markup: keep `summary`, optional structured `data`, and provenance in the JSON envelope.

When the repository-local `diagram-design` skill is available at `../diagram-design`, use its type-selection and chosen type reference while authoring. Apply the Aurelius site's tokens and light-only presentation, then run its visual checks when its scripts are available. It is an optional authoring companion, never a runtime or build dependency; without it, follow Aurelius's own visual contract.

Use `{{diagram:id}}` for every non-Canvas visual, `{{canvas:id}}` only for Canvas, and `{{view:id}}` for declarative views in `views/*.json`. Make the inline view, full view, copied representation, agent-facing summary, and printed fallback communicate the same subject. Never rely on hover, animation, color, or visual geometry as the only carrier of meaning.

For an Obsidian migration, translate the Canvas into the native JSON envelope: preserve the relevant groups, positioned nodes, edges, titles, summaries, and source references. Do not turn a large Canvas into a screenshot: this loses keyboard navigation, selectable details, graph edges, and agent-readable structure.

## Validate and build

Run `aurelius check --site <path> --json` after source edits (add `--strict` to fail on warnings). Run `aurelius build --site <path>` only when a generated projection is requested; it recreates the configured dedicated output directory and rejects overlap with site sources. For agent-facing changes, confirm that `llms.txt`, `llms-full.txt`, `api/manifest.json`, `api/search-index.json`, `markdown/{id}.md`, and the affected JSON document were produced. For a versioned catalog, also confirm the current version at the output root, each secondary version under `versions/<id>/`, the header selector on both, and `api/versions.json` from each site's API manifest. For a visual change, inspect its inline and full views in a browser at desktop and narrow widths, test keyboard access and copy actions, and inspect print preview; a successful build alone is not visual verification.
