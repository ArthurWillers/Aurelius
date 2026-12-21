import { markdownWithoutFencedCode } from "./content.mjs";

/**
 * Simple, dependency-free token estimation heuristic: ~4 characters per token.
 * Rounded up so non-empty text never reports 0 tokens.
 */
export const CHARS_PER_TOKEN = 4;

export const LARGE_INLINE_DIAGRAM_CHARS = 1500;

export function estimateTokens(text) {
  const chars = String(text || "").length;
  return chars === 0 ? 0 : Math.ceil(chars / CHARS_PER_TOKEN);
}

function measureText(text) {
  const value = String(text || "");
  const bytes = Buffer.byteLength(value, "utf8");
  const chars = value.length;
  return {
    bytes,
    chars,
    estimatedTokens: estimateTokens(value),
  };
}

function extractFrontmatterBlock(markdown) {
  const match = String(markdown || "").match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  return match ? match[0] : "";
}

function detectEmbeddedNavigation(body) {
  const prose = markdownWithoutFencedCode(body);
  const tagMatch = prose.match(/<nav\b[^>]*>[\s\S]*?<\/nav>/i);
  if (tagMatch) {
    return {
      pattern: "<nav> element",
      ...measureText(tagMatch[0]),
    };
  }
  const ariaNavMatch = prose.match(/<[a-z0-9-]+\b[^>]*(?:role=["']navigation["']|aria-label=["'][^"']*nav[^"']*["'])[^>]*>/i);
  if (ariaNavMatch) {
    return {
      pattern: "navigation markup",
      ...measureText(ariaNavMatch[0]),
    };
  }
  return null;
}

function detectInlineSvgBlocks(body) {
  const prose = markdownWithoutFencedCode(body);
  const matches = [];
  for (const match of prose.matchAll(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi)) {
    if (match[0].length >= LARGE_INLINE_DIAGRAM_CHARS) {
      matches.push(measureText(match[0]));
    }
  }
  return matches;
}

export function budgetBand(used, limit) {
  if (!limit || limit <= 0) return "fits";
  if (used > limit) return "exceeds";
  if (used >= limit * 0.8) return "tight";
  return "fits";
}

export function auditBudgetAndBlindNodes({ documents, totals, config }) {
  const pageMaxTokens = Number(config?.budget?.pageMaxTokens) > 0 ? Number(config.budget.pageMaxTokens) : 2000;
  const sectionMaxTokens = Number(config?.budget?.sectionMaxTokens) > 0 ? Number(config.budget.sectionMaxTokens) : 800;
  const siteMaxTokens = Number(config?.budget?.siteMaxTokens) > 0 ? Number(config.budget.siteMaxTokens) : 50000;

  const blindNodes = [];
  const pages = [];

  for (const doc of documents) {
    const tokens = estimateTokens(doc.body || "");
    const band = budgetBand(tokens, pageMaxTokens);
    pages.push({ id: doc.id, estimatedTokens: tokens, limit: pageMaxTokens, band });

    if (!String(doc.description || "").trim()) {
      blindNodes.push({
        kind: "missing-summary",
        id: doc.id,
        file: doc.sourcePath,
        message: `Document "${doc.id}" has no one-line description summary.`,
      });
    }
    for (const section of doc.sections || []) {
      const secTokens = estimateTokens(section.markdown || section.text || "");
      if (secTokens > sectionMaxTokens) {
        blindNodes.push({
          kind: "oversized-section",
          id: doc.id,
          sectionId: section.id,
          file: doc.sourcePath,
          estimatedTokens: secTokens,
          limit: sectionMaxTokens,
          message: `Section "${section.id}" in "${doc.id}" (~${secTokens} tokens) exceeds sectionMaxTokens (${sectionMaxTokens}).`,
        });
      }
    }
  }

  return {
    site: {
      estimatedTokens: totals.siteEstimatedTokens,
      limit: siteMaxTokens,
      band: budgetBand(totals.siteEstimatedTokens, siteMaxTokens),
    },
    limits: { pageMaxTokens, sectionMaxTokens, siteMaxTokens },
    pages,
    blindNodes,
  };
}

export function analyzeTokenCost({
  documents,
  diagrams,
  config,
  context,
  versionNavigation = null,
  markdownForCopy,
  renderLlmsIndex,
  renderManifestJson,
}) {
  const documentMetrics = [];
  const waste = [];

  for (const document of documents) {
    const exportedMarkdown = markdownForCopy(document, context);
    const metrics = measureText(exportedMarkdown);
    const file = "markdown/" + document.id + ".md";

    documentMetrics.push({
      id: document.id,
      title: document.title,
      sourcePath: document.sourcePath,
      file,
      ...metrics,
    });

    const frontmatter = extractFrontmatterBlock(exportedMarkdown);
    if (frontmatter) {
      const fmMetrics = measureText(frontmatter);
      waste.push({
        kind: "repeated-frontmatter",
        id: document.id,
        file,
        message: "YAML frontmatter repeated in exported Markdown (" + fmMetrics.chars + " chars, ~" + fmMetrics.estimatedTokens + " tokens).",
        ...fmMetrics,
      });
    }

    const embeddedNav = detectEmbeddedNavigation(document.body);
    if (embeddedNav) {
      waste.push({
        kind: "embedded-navigation",
        id: document.id,
        file,
        message: "Navigation markup embedded in body (" + embeddedNav.pattern + ", ~" + embeddedNav.estimatedTokens + " tokens).",
        bytes: embeddedNav.bytes,
        chars: embeddedNav.chars,
        estimatedTokens: embeddedNav.estimatedTokens,
      });
    }

    for (const svgMetrics of detectInlineSvgBlocks(document.body)) {
      waste.push({
        kind: "large-inline-diagram",
        id: document.id,
        file,
        message: "Large inline SVG in Markdown body (" + svgMetrics.chars + " chars, ~" + svgMetrics.estimatedTokens + " tokens).",
        ...svgMetrics,
      });
    }
  }

  for (const diagram of diagrams) {
    if (diagram.source && typeof diagram.source.code === "string" && diagram.source.code.length >= LARGE_INLINE_DIAGRAM_CHARS) {
      const codeMetrics = measureText(diagram.source.code);
      waste.push({
        kind: "large-inline-diagram",
        id: diagram.id,
        file: diagram.sourcePath,
        message: "Large inline diagram source in " + diagram.sourcePath + " (" + codeMetrics.chars + " chars, ~" + codeMetrics.estimatedTokens + " tokens).",
        ...codeMetrics,
      });
    }
  }

  const llmsTxt = renderLlmsIndex(config, documents, diagrams);
  const manifestJson = renderManifestJson(config, versionNavigation);
  const llmsMetrics = { file: "llms.txt", ...measureText(llmsTxt) };
  const manifestMetrics = { file: "api/manifest.json", ...measureText(manifestJson) };

  const documentsBytes = documentMetrics.reduce((sum, item) => sum + item.bytes, 0);
  const documentsChars = documentMetrics.reduce((sum, item) => sum + item.chars, 0);
  const documentsEstimatedTokens = documentMetrics.reduce((sum, item) => sum + item.estimatedTokens, 0);

  const siteBytes = documentsBytes + llmsMetrics.bytes + manifestMetrics.bytes;
  const siteChars = documentsChars + llmsMetrics.chars + manifestMetrics.chars;
  const siteEstimatedTokens = documentsEstimatedTokens + llmsMetrics.estimatedTokens + manifestMetrics.estimatedTokens;

  const topConsumers = [...documentMetrics]
    .sort((left, right) => right.estimatedTokens - left.estimatedTokens || right.bytes - left.bytes || left.id.localeCompare(right.id))
    .slice(0, 5)
    .map(({ id, file, bytes, chars, estimatedTokens }) => ({ id, file, bytes, chars, estimatedTokens }));

  waste.sort((left, right) => right.estimatedTokens - left.estimatedTokens || left.file.localeCompare(right.file));

  const totals = {
    documentsBytes,
    documentsChars,
    documentsEstimatedTokens,
    llmsTxtBytes: llmsMetrics.bytes,
    llmsTxtChars: llmsMetrics.chars,
    llmsTxtEstimatedTokens: llmsMetrics.estimatedTokens,
    manifestBytes: manifestMetrics.bytes,
    manifestChars: manifestMetrics.chars,
    manifestEstimatedTokens: manifestMetrics.estimatedTokens,
    siteBytes,
    siteChars,
    siteEstimatedTokens,
  };

  return {
    heuristic: "chars / " + CHARS_PER_TOKEN + " (rounded up)",
    documents: documentMetrics,
    artifacts: {
      llmsTxt: llmsMetrics,
      manifestJson: manifestMetrics,
    },
    totals,
    budget: auditBudgetAndBlindNodes({ documents, totals, config }),
    topConsumers,
    waste,
  };
}

export function formatTokenReport(report) {
  const lines = [];
  lines.push("Estimated token cost (" + report.heuristic + "):");
  for (const item of report.documents) {
    lines.push("  - " + item.file + ": " + item.bytes + " bytes (" + item.chars + " chars, ~" + item.estimatedTokens + " tokens)");
  }
  lines.push("  - " + report.artifacts.llmsTxt.file + ": " + report.artifacts.llmsTxt.bytes + " bytes (" + report.artifacts.llmsTxt.chars + " chars, ~" + report.artifacts.llmsTxt.estimatedTokens + " tokens)");
  lines.push("  - " + report.artifacts.manifestJson.file + ": " + report.artifacts.manifestJson.bytes + " bytes (" + report.artifacts.manifestJson.chars + " chars, ~" + report.artifacts.manifestJson.estimatedTokens + " tokens)");
  lines.push(
    "Site total: " +
      report.totals.siteBytes +
      " bytes (" +
      report.totals.siteChars +
      " chars, ~" +
      report.totals.siteEstimatedTokens +
      " tokens)",
  );

  if (report.topConsumers.length) {
    lines.push("Top consumers:");
    for (const item of report.topConsumers) {
      lines.push("  - " + item.id + " (" + item.file + "): ~" + item.estimatedTokens + " tokens");
    }
  }

  if (report.waste.length) {
    lines.push("Detected waste (" + report.waste.length + "):");
    for (const item of report.waste) {
      lines.push("  - [" + item.kind + "] " + item.file + ": " + item.message);
    }
  }

  return lines.join("\n");
}
