import { readFile } from "node:fs/promises";
import path from "node:path";
import { normalizedConfig } from "../config.mjs";
import { extractPreamble, extractSections, parseMarkdown } from "../content.mjs";
import { validateAccessibleSvg } from "../diagrams/registry.mjs";
import { inlineSvgFromHtmlArtifact, validateHtmlArtifact } from "../diagrams/artifacts.mjs";
import geometry from "../diagrams/geometry.mjs";
import { validateMermaidSource } from "../diagrams/mermaid.mjs";
import { documentOutputPath } from "../projections.mjs";
import { listValue } from "../shared.mjs";
import { createValidationIssue } from "../validation.mjs";
import {
  collectFiles,
  ensureExists,
  readJson,
  resolveSiteSource,
} from "./context.mjs";

export async function readSiteConfig(ctx) {
  return normalizedConfig(await readJson(ctx.configPath));
}

export async function readDocuments(ctx, targetDirectory = ctx.contentDirectory, options = {}) {
  const files = await collectFiles(targetDirectory, ".md");
  const documents = [];

  for (const file of files) {
    const raw = await readFile(file, "utf8");
    const parsed = parseMarkdown(raw, file);
    const frontmatter = parsed.frontmatter;

    for (const key of [
      "id",
      "title",
      "description",
      "type",
      "status",
      "visibility",
    ]) {
      if (!frontmatter[key]) {
        throw new Error("Missing field " + key + " in " + file);
      }
    }

    documents.push({
      id: frontmatter.id,
      title: frontmatter.title,
      description: frontmatter.description,
      type: frontmatter.type,
      status: frontmatter.status,
      visibility: frontmatter.visibility,
      tags: frontmatter.tags,
      related: frontmatter.related,
      sourceRefs: frontmatter.source_refs,
      aliases: frontmatter.aliases || [],
      synonyms: frontmatter.synonyms || [],
      i18n: frontmatter.i18n || null,
      draft: Boolean(frontmatter.draft),
      searchExclude: Boolean(frontmatter.search_exclude),
      searchBoost: frontmatter.search_boost || 1,
      frontmatter,
      authors: listValue(frontmatter.authors),
      updated: frontmatter.updated || null,
      diagram: frontmatter.diagram || null,
      ...(options.locale ? { locale: options.locale, sourceLocale: options.sourceLocale || options.locale } : {}),
      preamble: extractPreamble(parsed.body),
      body: parsed.body,
      raw,
      sections: extractSections(parsed.body, {
        documentPath: documentOutputPath({ id: frontmatter.id }),
      }),
      sourcePath: path.relative(ctx.siteRoot, file),
    });
  }

  return documents;
}

export async function readBilingualDocuments(ctx, config) {
  const defaultLocale = config.i18n.defaultLocale;
  const documentsByLocale = new Map();
  for (const locale of config.i18n.locales) {
    const localeDir = path.join(ctx.contentDirectory, locale);
    let docs = [];
    try {
      docs = await readDocuments(ctx, localeDir, { locale, sourceLocale: defaultLocale });
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    documentsByLocale.set(locale, docs);
  }

  const defaultDocs = documentsByLocale.get(defaultLocale) || [];
  const effectiveByLocale = new Map();
  effectiveByLocale.set(defaultLocale, defaultDocs.map((doc) => ({ ...doc, fallback: false })));

  for (const locale of config.i18n.locales) {
    if (locale === defaultLocale) continue;
    const translated = documentsByLocale.get(locale) || [];
    const byId = new Map(translated.map((doc) => [doc.id, { ...doc, fallback: false }]));
    const effective = [...translated.map((doc) => ({ ...doc, fallback: false }))];
    for (const sourceDoc of defaultDocs) {
      if (sourceDoc.i18n === "source-only") continue;
      if (!byId.has(sourceDoc.id)) {
        effective.push({
          ...sourceDoc,
          locale,
          sourceLocale: defaultLocale,
          fallback: true,
          fallbackFrom: defaultLocale,
        });
      }
    }
    effectiveByLocale.set(locale, effective);
  }

  return { documentsByLocale, effectiveByLocale };
}

function canvasTextContent(value, fallback) {
  const lines = String(value || "").split(/\r?\n/).map((line) => line.trim());
  const heading = lines.find((line) => /^#{1,6}\s+/.test(line));
  const title = heading ? heading.replace(/^#{1,6}\s+/, "") : lines.find(Boolean) || fallback;
  const detail = lines
    .filter((line) => line && line !== heading)
    .join("\n")
    .replace(/[*_`>#]/g, "")
    .trim();
  return {
    title,
    summary: detail.replace(/\s+/g, " ").trim() || "No additional description.",
    detail: detail || "No additional description.",
  };
}

function normalizeCanvasDiagram(diagram) {
  const groups = (diagram.groups || []).map((group) => ({
    ...group,
    label: group.label || group.title || "GROUP",
  }));
  const nodes = (diagram.nodes || []).map((node) => {
    const content = canvasTextContent(node.text, node.id);
    return {
      ...node,
      kind: node.kind || (node.shape === "diamond" ? "decision" : "step"),
      title: node.title || node.label || content.title,
      summary: node.summary || content.summary,
      detail: node.detail || content.detail,
    };
  });
  diagram.groups = groups;
  diagram.nodes = nodes;
  diagram.edges = (diagram.edges || []).map((edge, index) => ({
    ...edge,
    id: edge.id || "edge-" + (index + 1),
    from: edge.from || edge.fromNode,
    to: edge.to || edge.toNode,
  }));
  const bounds = geometry.pad(geometry.union([...groups, ...nodes]), geometry.padding);
  diagram.canvasWidth = Math.ceil(bounds.width);
  diagram.canvasHeight = Math.ceil(bounds.height);
  return diagram;
}

export async function readDiagrams(ctx) {
  const files = await collectFiles(ctx.diagramsDirectory, ".json");
  const diagrams = [];

  for (const file of files) {
    const diagram = await readJson(file);
    diagram.sourcePath = path.relative(ctx.siteRoot, file);
    diagram.nodes = diagram.nodes || [];
    diagram.edges = diagram.edges || [];
    diagram.groups = diagram.groups || [];
    diagram.zones = diagram.zones || [];
    diagram.sourceRefs = diagram.sourceRefs || [];
    if (diagram.source !== undefined) {
      if (!diagram.source || typeof diagram.source !== "object" || Array.isArray(diagram.source)) {
        throw new Error("source must be an object in " + diagram.sourcePath);
      }
      if (diagram.source.language !== "mermaid") {
        throw new Error("Unsupported declarative language in " + diagram.sourcePath + ": " + (diagram.source.language || "(missing)"));
      }
      const hasPath = typeof diagram.source.path === "string" && diagram.source.path.trim();
      const hasCode = typeof diagram.source.code === "string" && diagram.source.code.trim();
      if (Boolean(hasPath) === Boolean(hasCode)) {
        throw new Error("source must declare either path or code in " + diagram.sourcePath);
      }
      let mermaidCode = diagram.source.code;
      if (hasPath) {
        if (!/\.(?:mmd|mermaid)$/i.test(diagram.source.path)) {
          throw new Error("Mermaid source must use .mmd or .mermaid: " + diagram.source.path);
        }
        const mermaidPath = resolveSiteSource(ctx, diagram.source.path, "source.path");
        await ensureExists(mermaidPath, "Missing Mermaid source: " + diagram.source.path);
        mermaidCode = await readFile(mermaidPath, "utf8");
      }
      const parsed = await validateMermaidSource(mermaidCode, diagram);
      diagram._mermaid = parsed.renderCode;
      diagram._mermaidSource = parsed.code;
      diagram.mermaidType = parsed.diagramType;
      diagram.declarativeAnalysis = parsed.analysis;
    }
    if (diagram.source && (diagram.htmlSource || diagram.svgSource)) {
      throw new Error("Declarative source cannot be combined with htmlSource or svgSource in " + diagram.sourcePath);
    }
    if (diagram.htmlSource) {
      if (!/\.html?$/i.test(diagram.htmlSource)) {
        throw new Error("htmlSource must point to an .html file: " + diagram.htmlSource);
      }
      const htmlPath = resolveSiteSource(ctx, diagram.htmlSource, "htmlSource");
      await ensureExists(htmlPath, "Missing HTML artifact: " + diagram.htmlSource);
      diagram._html = validateHtmlArtifact(await readFile(htmlPath, "utf8"), diagram);
    }
    if (diagram.svgSource) {
      if (path.extname(diagram.svgSource).toLowerCase() !== ".svg") {
        throw new Error("svgSource must point to an .svg file: " + diagram.svgSource);
      }
      const svgPath = resolveSiteSource(ctx, diagram.svgSource, "svgSource");
      await ensureExists(svgPath, "Missing SVG artifact: " + diagram.svgSource);
      diagram._svg = validateAccessibleSvg(await readFile(svgPath, "utf8"), diagram);
    }
    if (diagram._html && !diagram._svg) diagram._svg = inlineSvgFromHtmlArtifact(diagram);
    diagrams.push(diagram.kind === "canvas" ? normalizeCanvasDiagram(diagram) : diagram);
  }

  return diagrams;
}

export function issueFromError(error, siteRootPath) {
  const message = String(error?.message || error);
  let code = "check-error";
  let file = null;
  let line = null;
  let expected = null;
  let suggestion = null;

  const normalizePath = (rawPath) => {
    if (!rawPath) return null;
    if (!siteRootPath) return rawPath;
    if (path.isAbsolute(rawPath)) return path.relative(siteRootPath, rawPath);
    return rawPath;
  };

  let match;
  if ((match = message.match(/^(?:Frontmatter ausente em|Missing frontmatter in) (.+)$/))) {
    code = "missing-frontmatter";
    file = normalizePath(match[1].trim());
    line = 1;
    expected = "Frontmatter block delimited by --- at the top of the file.";
    suggestion = "Add a YAML header between --- lines with id, title, description, type, status, and visibility.";
  } else if ((match = message.match(/^(?:Campo (\S+) ausente em|Missing field (\S+) in) (.+)$/))) {
    const fieldName = match[1] || match[2];
    code = "missing-frontmatter-field";
    file = normalizePath(match[3].trim());
    line = 1;
    expected = "Required frontmatter field '" + fieldName + "'.";
    suggestion = "Add '" + fieldName + ": <value>' to frontmatter.";
  } else if ((match = message.match(/^(?:Configuração ausente:|Missing config:) (.+)$/))) {
    code = "missing-config";
    file = normalizePath(match[1].trim());
    expected = "site.config.json at the site root.";
  } else if ((match = message.match(/^(?:Logo ausente:|Missing logo:) (.+)$/))) {
    code = "missing-logo";
    file = normalizePath(match[1].trim());
    expected = "Existing logo file at brand.logoSource.";
  } else if (message.includes("brand.logoSource")) {
    code = "invalid-config";
    file = "site.config.json";
    expected = "brand.logoSource pointing to an image file inside the site.";
  } else if (/mermaid|HTML artifact|SVG artifact|Artefato HTML|Artefato SVG|htmlSource|svgSource|Declarative source|source declarativo|source must|source precisa/i.test(message)) {
    code = "invalid-diagram";
    const fileMatch = message.match(/(?:in|em|Missing Mermaid source:|Missing HTML artifact:|Missing SVG artifact:|ausente:)\s+([^\s]+\.(?:json|mmd|mermaid|html?|svg))/i);
    if (fileMatch) file = normalizePath(fileMatch[1]);
  } else if (error instanceof SyntaxError) {
    code = "invalid-json";
    const lineMatch = message.match(/line (\d+)/i);
    if (lineMatch) line = Number(lineMatch[1]);
  }

  return createValidationIssue({ code, file, line, message, expected, suggestion });
}
