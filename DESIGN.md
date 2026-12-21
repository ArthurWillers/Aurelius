# Aurelius Design System

## World

- **Material:** Editorial mineral paper (light) and warm dry graphite (dark).
- **Depth:** 1px structural rules (`--rule`), no decorative drop shadows on reading cards.
- **Action color:** Muted sage (`--accent: #84a59d`) for active markers and notices; deep slate (`--link: #284b63` light / `#8ab4d6` dark) for links and focus rings.
- **Typography:** `Inter` for display titles, headings, navigation, and body prose (`max-width: 68ch`, `line-height: 1.7`, left-aligned), `Geist Mono` for code blocks, inline code, and structured metadata.
- **Layout:** Centered `1440px` shell with sticky top bar, `260px` left sidebar (version/locale selectors, inline search, chevron-collapsible tree with vertical rail and active bar), clean reading column, and `220px` right TOC (`On this page`) with collapsible `Page contract`.

## Tokens

| Role | Light (`:root`) | Dark (`[data-theme="dark"]`) |
|------|-----------------|------------------------------|
| `--paper` | `#faf8f8` | `#161618` |
| `--paper-2` | `#f1eeee` | `#1f1f22` |
| `--ink` | `#2b2b2b` | `#ebe9e6` |
| `--muted` | `#4e4e4e` | `#b5b2ac` |
| `--soft` | `#777777` | `#8b8882` |
| `--rule` | `rgba(43, 43, 43, 0.14)` | `rgba(235, 233, 230, 0.14)` |
| `--accent` | `#84a59d` | `#84a59d` |
| `--accent-tint` | `rgba(132, 165, 157, 0.16)` | `rgba(132, 165, 157, 0.18)` |
| `--link` | `#284b63` | `#8ab4d6` |

## Rules

- No purple gradients, generic landing heroes, decorative emojis, or stacked shadowed cards.
- Every interactive control has a visible `:focus-visible` ring and at least `44px` touch target on mobile (`max-width: 768px`).
- Respect `prefers-color-scheme` on first visit and persist user toggle in `localStorage` (`aurelius-theme`).
- Respect `prefers-reduced-motion: reduce`.
- UI is strictly a reading projection: visual changes must never alter exported `markdown/*.md`, `llms.txt`, `api/search-index.json`, or token cost reports.
