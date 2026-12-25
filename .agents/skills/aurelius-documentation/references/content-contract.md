# Aurelius Content Contract

Every file in `content/` (or `content/<locale>/` when `i18n` is configured) is Markdown with simple frontmatter. Required fields are `id`, `title`, `description`, `type`, `status`, and `visibility`. Use comma-separated lists for `tags`, `related`, `source_refs`, `aliases`, `synonyms`, and, when needed, `authors`. `updated` accepts a date or a free-form editorial version.

```markdown
---
id: authentication
title: Authentication
description: How the system identifies people and decides access.
type: architecture
status: observed
visibility: internal
tags: security, identity
aliases: auth-flow, legacy-auth
synonyms: login, sign-in
related: authorization, audit
source_refs: ../app/AuthService.php, ../routes/web.php
authors: Platform, Security
updated: 2026-09-08
diagram: authentication-flow
---
```

## Core frontmatter rules

- `id` is unique and stable; `home` is the home page.
- `related` may point only to another existing `id`.
- `source_refs` is resolved from the site root and must exist when declared. Paths containing `..` may cite local sources outside the site directory; they remain textual provenance in the API and are not copied to `dist`. For an external technical source that readers can retrieve, use a stable public `https://` URL.
- `visibility` is descriptive metadata, not access control for static builds: `aurelius build` emits every non-dotfile page under `content/` to HTML, search, the API, `llms.txt`, and `llms-full.txt`. Never put secrets in a site. By contrast, MCP `aurelius_tree`, `aurelius_search`, and `aurelius_read` filter out dotfiles/dot-directories, `draft: true`, and pages with `visibility !== "public"` by default.
- `draft: true` marks an unpublished draft (excluded from MCP reads/search/tree; never use on translations).
- `aliases` declares old or alternative slugs: Aurelius emits redirects in all locales, appends to `_redirects`, indexes them for search, and checks for collisions (`alias-collision`).
- `synonyms` adds page-local search synonyms (complements site-wide `glossary` in `site.config.json`).
- `search_boost` (number) adjusts search ranking weight; `search_exclude: true` omits the page from search indexes.
- `i18n: source-only` keeps a page in `defaultLocale` without flagging missing translations.
- Typed pages (`types` in `site.config.json`) add type-specific fields such as `superseded_by` (required when `decision` has `status: superseded`) and `closed_by` (required when `question` has `status: closed`).

## Markdown, anchors, views, and audience blocks

- Supported Markdown subset: H1–H4 headings, paragraphs, emphasis, links, inline and fenced code, tables, blockquotes, callouts, rules, and flat lists. Headings inside code fences do not create sections or anchors.
- Explicit heading anchors use `## Heading title {#stable-id}`. In bilingual sites, keep `{#stable-id}` identical across locales so section-level parity checks (`i18n-heading-id-mismatch`, `i18n-stale-section`) track the same section.
- Audience blocks let a single source tailor projections without duplicating files:
  - `<!-- aurelius:agent-only --> ... <!-- /aurelius:agent-only -->` appears in agent Markdown/MCP/API projections and is omitted from human HTML.
  - `<!-- aurelius:human-only --> ... <!-- /aurelius:human-only -->` appears in human HTML and is omitted from agent Markdown/MCP projections.
- `diagram` points to the `id` of a JSON source in `diagrams/`.
- `{{diagram:id}}` embeds any non-Canvas visual; `{{canvas:id}}` embeds a Canvas; `{{view:id}}` embeds a declarative view defined in `views/<id>.json`.
- `asset:file.ext` points to `assets/file.ext`, which is copied to the output.

## Readable architecture

Architectures are declarative: describe nodes, zones, and relationships; Aurelius chooses distinct ports and draws orthogonal connectors with rounded corners. Do not use SVG coordinates in `edges.path`. Keep no more than 9 nodes, 12 relationships, and 3 zones; when the model is larger, publish an overview and detail pages.

```json
{
  "id": "runtime-overview",
  "kind": "architecture",
  "title": "Publication path",
  "description": "The build receives Markdown, produces a static projection, and exposes contracts for agents.",
  "zones": [
    { "label": "BUILD", "x": 40, "y": 40, "width": 640, "height": 240 }
  ],
  "nodes": [
    { "id": "content", "kind": "input", "tag": "SOURCE", "label": "Markdown and JSON", "detail": "versioned", "x": 80, "y": 120, "width": 180, "height": 100 },
    { "id": "build", "kind": "focal", "tag": "BUILD", "label": "Aurelius", "detail": "static projection", "x": 400, "y": 120, "width": 180, "height": 100 }
  ],
  "edges": [
    { "id": "compile", "from": "content", "to": "build", "label": "COMPILE", "tone": "accent" }
  ]
}
```

Use a 4px grid for `x`, `y`, `width`, and `height`; do not overlap nodes. `label` is a short human phrase, `detail` contains the technical data, and `tag` identifies the category. The resulting SVG includes a title and description for screen readers, a legend built only from the types actually used, and an action to copy the vector on the page.

The build produces `markdown/{id}.md`, `api/documents/{id}.json`, `api/graph.json`, `api/tree.json`, `api/search.json`, `api/search-index.json`, `api/manifest.json`, JSON schemas, `llms.txt`, and `llms-full.txt` (per locale when `i18n` is enabled). Document metadata lives in `api/documents/{id}.json` (not repeated as YAML frontmatter in `markdown/{id}.md`). Each document JSON also exposes `preamble` and per-section `markdown`, `headingPath`, `href`, and `diagrams` references so agents can retrieve a single section after looking up a normalized term in `api/search-index.json`—or query the same data live via `aurelius mcp` / CLI JSON. `dist/` is never an editing source.

## Visual sources

An envelope in `diagrams/` may use declarative Mermaid, the native JSON renderer, an accessible `svgSource`, or an isolated authored `htmlSource`. Mermaid is the first option for UML, decisions, flowcharts, sequence diagrams, state diagrams, ER diagrams, Gantt charts, journeys, and charts that its grammar can represent:

```json
{
  "id": "approval-flow",
  "kind": "flowchart",
  "title": "Approval flow",
  "description": "An approved request is published; a rejected request returns for revision.",
  "source": {
    "language": "mermaid",
    "path": "diagrams/sources/approval-flow.mmd"
  },
  "summary": "Approval publishes the request. Rejection returns the item to its author for revision.",
  "data": { "outcomes": ["published", "revision"] }
}
```

Use exactly one of `source.path` (`.mmd` or `.mermaid`) and `source.code`. `check` runs the Mermaid parser and blocks configuration directives, links, and callbacks; `build` applies the site's light tokens and packages the local runtime. In every mode, keep `id`, `kind`, `title`, `description`, a self-contained `summary` when the visual carries relevant information, `sourceRefs`, and semantic `data` when agents should query values or relationships.

The SVG must declare `viewBox`, `role="img"`, `aria-labelledby`, `<title>`, and `<desc>`; local references such as `url(#arrow)` are accepted when the ID exists, while executable, external, or ambiguous content is rejected. Authored HTML must be a complete, clear, self-contained document that works without access to the site's DOM; scripts require `interactive: true`, and the complete state must remain available without JavaScript. Use `svgSource` as a static fallback for an HTML visual when print quality matters, or mark a self-contained inline SVG with `data-aurelius-print-source="true"`.

Read [the visual authoring contract](html-visuals.md) to choose the mode, fill in `presentation`, preserve responsive legibility, offer copy actions, and validate the full view and print output. The build publishes metadata without duplicating private SVG or HTML payloads in the API.
