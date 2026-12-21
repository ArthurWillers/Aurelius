import path from "node:path";
import { listValue, slugify } from "./shared.mjs";

export function parseMarkdown(raw, file) {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) throw new Error("Missing frontmatter in " + file);
  const frontmatter = {};
  for (const line of match[1].split(/\r?\n/)) {
    const separator = line.indexOf(":");
    if (separator < 1) continue;
    const key = line.slice(0, separator).trim();
    frontmatter[key] = line.slice(separator + 1).trim().replace(/^["']|["']$/g, "");
  }
  for (const key of ["tags", "related", "source_refs", "aliases", "synonyms"]) frontmatter[key] = listValue(frontmatter[key]);
  frontmatter.draft = String(frontmatter.draft || "").toLowerCase() === "true";
  frontmatter.search_exclude = String(frontmatter.search_exclude || "").toLowerCase() === "true";
  const boost = Number(frontmatter.search_boost);
  frontmatter.search_boost = Number.isFinite(boost) && boost > 0 ? boost : 1;
  return { frontmatter, body: raw.slice(match[0].length).trim() };
}

/**
 * Filter audience-scoped HTML comment blocks without duplicating pages:
 * - `<!-- aurelius:agent-only -->...<!-- /aurelius:agent-only -->`
 * - `<!-- aurelius:human-only -->...<!-- /aurelius:human-only -->`
 */
export function stripAudienceBlocks(markdown, audience = "human") {
  let text = String(markdown || "");
  if (audience === "human") {
    text = text.replace(/<!--\s*aurelius:agent-only\s*-->[\s\S]*?<!--\s*\/aurelius:agent-only\s*-->\r?\n?/gi, "");
    text = text.replace(/<!--\s*\/?aurelius:human-only\s*-->\r?\n?/gi, "");
  } else {
    text = text.replace(/<!--\s*aurelius:human-only\s*-->[\s\S]*?<!--\s*\/aurelius:human-only\s*-->\r?\n?/gi, "");
    text = text.replace(/<!--\s*\/?aurelius:agent-only\s*-->\r?\n?/gi, "");
  }
  return text;
}

export function createHeadingSlugger() {
  const seen = new Map();
  return (title) => {
    const base = slugify(title) || "secao";
    const count = seen.get(base) || 0;
    seen.set(base, count + 1);
    return count ? base + "-" + (count + 1) : base;
  };
}

export function parseHeadingTextAndId(rawHeading) {
  const match = String(rawHeading || "").match(/^(.*?)\s*\{#([A-Za-z0-9][A-Za-z0-9_-]*)\}\s*$/);
  if (!match) return { text: String(rawHeading || "").trim(), explicitId: null };
  return { text: match[1].trim(), explicitId: match[2] };
}

export function plainHeading(value) {
  const { text } = parseHeadingTextAndId(value);
  return String(text)
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .trim();
}

export function extractPreamble(markdown) {
  const lines = String(markdown || "").split(/\r?\n/);
  const preambleLines = [];
  let fenced = false;
  for (const line of lines) {
    if (/^```/.test(line.trim())) {
      fenced = !fenced;
      preambleLines.push(line);
      continue;
    }
    if (!fenced && /^(#{1,4})\s+(.+)$/.test(line)) {
      break;
    }
    preambleLines.push(line);
  }
  return preambleLines.join("\n").trim();
}

export function extractSections(markdown, options = {}) {
  const sections = [];
  let active = null;
  let activeMarkdown = [];
  let activeDiagrams = [];
  let activeDiagramIds = new Set();
  const headingStack = [];
  let fenced = false;
  const nextSlug = createHeadingSlugger();
  const documentPath = options.documentPath || "";

  const flushActive = () => {
    if (!active) return;
    active.text = active.text.trim();
    active.markdown = activeMarkdown.join("\n").trim();
    active.diagrams = activeDiagrams;
  };

  for (const [lineIndex, line] of String(markdown || "").split(/\r?\n/).entries()) {
    if (/^```/.test(line.trim())) {
      fenced = !fenced;
      if (active) activeMarkdown.push(line);
      continue;
    }
    if (fenced) {
      if (active) activeMarkdown.push(line);
      continue;
    }
    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      flushActive();
      const level = heading[1].length;
      const { text: headingText, explicitId } = parseHeadingTextAndId(heading[2]);
      const title = plainHeading(headingText);
      const id = explicitId || nextSlug(title);
      while (headingStack.length && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop();
      }
      headingStack.push({ level, title });
      active = {
        id,
        explicitId,
        level,
        title,
        text: "",
        line: lineIndex + 1,
        markdown: "",
        headingPath: headingStack.map((item) => item.title),
        href: documentPath ? documentPath + "#" + id : "#" + id,
        diagrams: [],
      };
      activeMarkdown = [];
      activeDiagrams = [];
      activeDiagramIds = new Set();
      sections.push(active);
      continue;
    }
    if (!active) continue;
    activeMarkdown.push(line);
    const trimmed = line.trim();
    if (!trimmed.startsWith("{{")) {
      active.text += (active.text ? " " : "") + trimmed;
    } else {
      const directive = trimmed.match(/^\{\{(?:diagram|canvas):([^}]+)\}\}$/);
      if (directive) {
        const diagramId = String(directive[1]).trim();
        if (diagramId && !activeDiagramIds.has(diagramId)) {
          activeDiagramIds.add(diagramId);
          activeDiagrams.push({
            id: diagramId,
            api: path.posix.join("api", "diagrams", diagramId + ".json"),
          });
        }
      }
    }
  }
  flushActive();
  return sections;
}

export function safeAssetPath(reference) {
  const assetPath = reference.replace(/^asset:/i, "").replace(/\\/g, "/");
  const normalized = path.posix.normalize(assetPath).replace(/^\.\//, "");
  if (!normalized || normalized === ".." || normalized.startsWith("../") || path.posix.isAbsolute(normalized)) {
    throw new Error("Invalid asset path: " + reference);
  }
  return normalized;
}

export function markdownWithoutFencedCode(markdown) {
  let fenced = false;
  return String(markdown).split(/\r?\n/).map((line) => {
    if (/^```/.test(line.trim())) {
      fenced = !fenced;
      return "";
    }
    return fenced ? "" : line;
  }).join("\n");
}

export function documentUsesDiagram(document, diagramId) {
  if (document.diagram === diagramId) return true;
  return [...markdownWithoutFencedCode(document.body).matchAll(/^\s*\{\{(?:diagram|canvas):([^}]+)\}\}\s*$/gm)]
    .some((match) => String(match[1]).trim() === diagramId);
}
