import { stripAudienceBlocks } from "./content.mjs";
import { estimateTokens } from "./tokens.mjs";

function deriveOneLineSummary(doc) {
  const desc = String(doc.description || "").trim();
  if (desc) return { summary: desc, summaryDerived: false };
  const body = stripAudienceBlocks(doc.body || "", "agent").trim();
  const firstPara = body
    .split(/\r?\n\r?\n/)
    .map((block) => block.trim())
    .find((block) => block && !block.startsWith("#") && !block.startsWith("```") && !block.startsWith("{{"));
  if (!firstPara) return { summary: "", summaryDerived: true };
  const clean = firstPara.replace(/\s+/g, " ").slice(0, 140);
  return { summary: clean, summaryDerived: true };
}

/**
 * Build a compact hierarchical documentation map (page -> section) with
 * estimated token cost per node. Shared by `api/tree.json`, CLI, and MCP.
 */
export function buildTreeMap({ documents, config, locale = null, version = null, detailed = false }) {
  const nodes = documents.map((doc) => {
    const pageTokens = estimateTokens(stripAudienceBlocks(doc.body || "", "agent"));
    const { summary, summaryDerived } = deriveOneLineSummary(doc);
    return {
      id: doc.id,
      title: doc.title,
      summary,
      ...(summaryDerived ? { summaryDerived: true } : {}),
      type: doc.type,
      status: doc.status,
      estimatedTokens: pageTokens,
      is_fallback: Boolean(doc.fallback),
      ...(detailed ? { description: doc.description, tags: doc.tags, sourcePath: doc.sourcePath } : {}),
      sections: (doc.sections || []).map((section) => ({
        id: section.id,
        title: section.title,
        level: section.level,
        estimatedTokens: estimateTokens(stripAudienceBlocks(section.markdown || section.text || "", "agent")),
      })),
    };
  });

  return {
    apiVersion: 1,
    siteTitle: config.siteTitle,
    locale: locale || config.language,
    ...(version ? { version } : {}),
    documentCount: nodes.length,
    totalEstimatedTokens: nodes.reduce((sum, node) => sum + node.estimatedTokens, 0),
    nodes,
  };
}
