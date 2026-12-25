# Consuming an Aurelius site

Prefer the lowest-token structured interface available before reading raw files or HTML:

1. **MCP server (preferred when attached):** `aurelius mcp --site <dir>` (stdio JSON-RPC 2.0 NDJSON, read-only, dual-era `2026-07-28` stateless + legacy; hooks never run).
   - `aurelius_tree` → inspect pages, types, statuses, fallback flags, and estimated tokens.
   - `aurelius_search` → query the inverted index (diacritic folding + aliases/glossary synonyms).
   - `aurelius_read` → read 1–8 documents or a single `section` within `max_tokens`.
   - `aurelius_schema` / `aurelius_check` → inspect declared types/rules/views/i18n/glossary and run validation.
2. **CLI JSON (when MCP is not attached):** `aurelius tree --json`, `aurelius search <query> --json`, `aurelius read <id> [--section <sec>] --json`, `aurelius schema --json`, `aurelius backlinks <id> --json`, `aurelius check --json`.
3. **Built `dist/` projection (when only static output is available):**
   - Read `dist/llms.txt` to discover the subject and entry points.
   - Read `dist/api/manifest.json` for paths and API version.
   - Use `dist/api/search-index.json` (compact inverted index: lowercase, no diacritics) and `dist/api/tree.json` to locate matching documents and sections, then read `preamble` or `sections[].markdown` from `dist/api/documents/{id}.json`.
   - Use `dist/api/graph.json` to expand relationships, and follow `sourceRefs` whenever traceability matters.

HTML is a reading projection. Prefer MCP, CLI JSON, or API JSON and declared sources over extracting facts from rendered HTML or diagrams.

To author, validate, or build a site, use `aurelius init`, `aurelius new`, `aurelius check`, `aurelius build`, `aurelius dev`, `aurelius i18n`, and `aurelius skills`. Portable instructions live in `.agents/skills/aurelius-documentation` and `.agents/skills/documentation-migration`.
