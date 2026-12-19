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
        message: "Frontmatter YAML repetido no Markdown exportado (" + fmMetrics.chars + " chars, ~" + fmMetrics.estimatedTokens + " tokens).",
        ...fmMetrics,
      });
    }

    const embeddedNav = detectEmbeddedNavigation(document.body);
    if (embeddedNav) {
      waste.push({
        kind: "embedded-navigation",
        id: document.id,
        file,
        message: "Marcação de navegação/menu embutida no corpo (" + embeddedNav.pattern + ", ~" + embeddedNav.estimatedTokens + " tokens).",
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
        message: "SVG inline grande no corpo do Markdown (" + svgMetrics.chars + " chars, ~" + svgMetrics.estimatedTokens + " tokens).",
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
        message: "Fonte de diagrama inline grande em " + diagram.sourcePath + " (" + codeMetrics.chars + " chars, ~" + codeMetrics.estimatedTokens + " tokens).",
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

  return {
    heuristic: "chars / " + CHARS_PER_TOKEN + " (rounded up)",
    documents: documentMetrics,
    artifacts: {
      llmsTxt: llmsMetrics,
      manifestJson: manifestMetrics,
    },
    totals: {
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
    },
    topConsumers,
    waste,
  };
}

export function formatTokenReport(report) {
  const lines = [];
  lines.push("Custo estimado de tokens (" + report.heuristic + "):");
  for (const item of report.documents) {
    lines.push("  - " + item.file + ": " + item.bytes + " bytes (" + item.chars + " chars, ~" + item.estimatedTokens + " tokens)");
  }
  lines.push("  - " + report.artifacts.llmsTxt.file + ": " + report.artifacts.llmsTxt.bytes + " bytes (" + report.artifacts.llmsTxt.chars + " chars, ~" + report.artifacts.llmsTxt.estimatedTokens + " tokens)");
  lines.push("  - " + report.artifacts.manifestJson.file + ": " + report.artifacts.manifestJson.bytes + " bytes (" + report.artifacts.manifestJson.chars + " chars, ~" + report.artifacts.manifestJson.estimatedTokens + " tokens)");
  lines.push(
    "Total do site: " +
      report.totals.siteBytes +
      " bytes (" +
      report.totals.siteChars +
      " chars, ~" +
      report.totals.siteEstimatedTokens +
      " tokens)",
  );

  if (report.topConsumers.length) {
    lines.push("Maiores consumidores:");
    for (const item of report.topConsumers) {
      lines.push("  - " + item.id + " (" + item.file + "): ~" + item.estimatedTokens + " tokens");
    }
  }

  if (report.waste.length) {
    lines.push("Desperdício detectado (" + report.waste.length + "):");
    for (const item of report.waste) {
      lines.push("  - [" + item.kind + "] " + item.file + ": " + item.message);
    }
  }

  return lines.join("\n");
}
