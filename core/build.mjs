import {
  access,
  cp,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { messages, navigationItemIds, normalizedConfig, starterColors } from "./config.mjs";
import {
  createHeadingSlugger,
  documentUsesDiagram,
  extractPreamble,
  extractSections,
  parseHeadingTextAndId,
  parseMarkdown,
  plainHeading,
  safeAssetPath,
  stripAudienceBlocks,
} from "./content.mjs";
import {
  diagramKindLabel,
  validateAccessibleSvg,
} from "./diagrams/registry.mjs";
import {
  htmlArtifactFrame,
  htmlArtifactSummary,
  inlineSvgFromHtmlArtifact,
  svgArtifactImage,
  validateHtmlArtifact,
} from "./diagrams/artifacts.mjs";
import geometry from "./diagrams/geometry.mjs";
import { pathBounds, pathPoints } from "./diagrams/svg-path.mjs";
import { validateMermaidSource } from "./diagrams/mermaid.mjs";
import {
  renderRendererGallery,
  rendererGalleryMarkdown,
} from "./diagrams/gallery.mjs";
import { diagramSchema, documentSchema } from "./schemas.mjs";
import {
  apiDiagramProjection,
  documentOutputPath,
  graphProjection,
  indexDiagramProjection,
  projectDiagramMarkdown,
  publicDocumentProjection,
  searchProjection,
  visualReferencesForDocument,
} from "./projections.mjs";
import {
  escapeAttribute,
  escapeHtml,
  listValue,
  roundToFour,
  scriptSafeJson,
  slugify,
} from "./shared.mjs";
import { applyIssueSeverities, createValidationIssue, findBacklinks, validate } from "./validation.mjs";
import { checkI18nParity, readI18nLock, updateI18nLock } from "./i18n.mjs";
import { analyzeTokenCost, estimateTokens, formatTokenReport } from "./tokens.mjs";
import { buildSearchIndex } from "./search-index.mjs";
import { evaluateView, readViews, renderViewHtml, renderViewMarkdown, resolveLiveRef } from "./views.mjs";
import { runHooks } from "./hooks.mjs";
import { buildTreeMap } from "./tree-map.mjs";
import { loadOrBuildCachedIndex } from "./cache.mjs";

const frameworkRoot = path.resolve(
  fileURLToPath(new URL("..", import.meta.url)),
);
const mermaidBrowserBundle = fileURLToPath(
  import.meta.resolve("mermaid/dist/mermaid.min.js"),
);
const optionValue = (name) => {
  const position = process.argv.indexOf(name);
  return position >= 0 ? process.argv[position + 1] : null;
};
const requestedSite = optionValue("--site");
let siteRoot = requestedSite
  ? path.resolve(process.cwd(), requestedSite)
  : null;
let contentDirectory = siteRoot && path.join(siteRoot, "content");
let diagramsDirectory = siteRoot && path.join(siteRoot, "diagrams");
let outputDirectory;

async function readJson(file) {
  return JSON.parse(await readFile(file, "utf8"));
}

async function ensureExists(file, message) {
  try {
    await access(file);
  } catch {
    throw new Error(message || "Missing file: " + file);
  }
}

function logoMimeType(file) {
  const extension = path.extname(file).toLocaleLowerCase("en-US");
  return (
    {
      ".avif": "image/avif",
      ".gif": "image/gif",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".png": "image/png",
      ".svg": "image/svg+xml",
      ".webp": "image/webp",
    }[extension] || "application/octet-stream"
  );
}

async function isEmptyOrMissing(directory) {
  try {
    return (await readdir(directory)).length === 0;
  } catch (error) {
    if (error && error.code === "ENOENT") return true;
    throw error;
  }
}

function starterLogoSvg() {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96" role="img" aria-label="Documentation logo">',
    '<rect width="96" height="96" rx="20" fill="#84a59d"/>',
    '<path d="M48 20 20 74h14l5-11h18l5 11h14L48 20Zm0 25 5 10H43l5-10Z" fill="#faf8f8"/>',
    "</svg>",
  ].join("");
}

function starterConfig(title, logoFileName = "logo.svg") {
  return (
    JSON.stringify(
      {
        siteTitle: title,
        siteDescription: "Static documentation for people and agents.",
        language: "en",
        outputDirectory: "dist",
        framework: { name: "Aurelius", version: "1.1.0" },
        brand: {
          title: "Documentation",
          kicker: "knowledge base",
          name: title,
          logoSource: "assets/" + logoFileName,
          logoAlt: "Documentation logo",
        },
        navigation: {
          primary: ["home", "getting-started"],
          sections: [
            { label: "Overview", items: ["home"] },
            { label: "Guides", items: ["getting-started"] },
          ],
        },
        colors: starterColors,
      },
      null,
      2,
    ) + "\n"
  );
}

async function automaticallyDetectedLogo() {
  const supportedExtensions = [".svg", ".png", ".jpeg", ".jpg"];
  let files;
  try {
    files = await readdir(process.cwd(), { withFileTypes: true });
  } catch {
    return null;
  }
  const byLowerCaseName = new Map(
    files
      .filter((entry) => entry.isFile())
      .map((entry) => [entry.name.toLowerCase(), entry.name]),
  );
  for (const extension of supportedExtensions) {
    const fileName = byLowerCaseName.get("logo" + extension);
    if (fileName) return path.join(process.cwd(), fileName);
  }
  return null;
}

function starterHome(title) {
  return [
    "---",
    "id: home",
    "title: " + title,
    "description: A versioned knowledge base for people and agents.",
    "type: overview",
    "status: draft",
    "visibility: public",
    "tags: documentation, overview",
    "related: getting-started",
    "source_refs:",
    "diagram: starter-overview",
    "---",
    "",
    "## Start here",
    "",
    "This site starts with a home page, a contribution guide, and a diagram. Replace the example content with facts about your product and keep verifiable claims close to their technical sources.",
    "",
    "{{diagram:starter-overview}}",
    "",
    "## For agents",
    "",
    "After a build, agents can start with `llms.txt` and `api/manifest.json`; people can navigate this page and the relationships between documents.",
    "",
  ].join("\n");
}

function starterGettingStarted() {
  return [
    "---",
    "id: getting-started",
    "title: Maintain this documentation",
    "description: A short path from technical sources to readable, discoverable pages.",
    "type: guide",
    "status: draft",
    "visibility: public",
    "tags: onboarding, writing",
    "related: home",
    "source_refs:",
    "---",
    "",
    "## Edit the source",
    "",
    "Create or update Markdown files in `content/`, using a stable `id` and `source_refs` to trace technical facts.",
    "",
    "## Validate before publishing",
    "",
    "Run `aurelius check --site .` to verify relationships, anchors, assets, and diagrams. Then run `aurelius build --site .` to update `dist/`.",
    "",
    "## Use the included skills",
    "",
    "The initialized project includes `.agents/skills/` at its root with the Aurelius authoring and documentation-migration workflows. When the site lives in `docs/`, this directory is one level above it. Keep these files with the project so people and agents can use the same instructions as the installed Aurelius version.",
    "",
    "## Navigate the contracts",
    "",
    "Publication provides HTML for people plus Markdown and JSON for agents. Use [the home page](doc:home) as the starting point.",
    "",
  ].join("\n");
}

function starterOverviewDiagram() {
  return JSON.stringify(
    {
      id: "starter-overview",
      kind: "architecture",
      title: "From source to documentation",
      description: "Markdown and technical sources pass through Aurelius validation and become an editorial experience with reading contracts for agents.",
      zones: [
        { label: "SOURCE", x: 40, y: 48, width: 320, height: 320 },
        { label: "PUBLICATION", x: 400, y: 48, width: 744, height: 320 },
      ],
      nodes: [
        { id: "markdown", kind: "input", tag: "CONTENT", label: "Markdown", detail: "versioned notes", x: 80, y: 112, width: 128, height: 104 },
        { id: "sources", kind: "input", tag: "SOURCES", label: "References", detail: "traceable facts", x: 80, y: 240, width: 128, height: 104 },
        { id: "build", kind: "focal", tag: "BUILD", label: "Aurelius", detail: "validates and projects", x: 448, y: 164, width: 176, height: 104 },
        { id: "site", kind: "backend", tag: "SITE", label: "Human reading", detail: "accessible HTML", x: 680, y: 96, width: 176, height: 104 },
        { id: "api", kind: "store", tag: "API", label: "Agent reading", detail: "JSON and llms.txt", x: 680, y: 232, width: 176, height: 104 },
      ],
      edges: [
        { id: "compile", from: "markdown", to: "build", label: "COMPILA" },
        { id: "ground", from: "sources", to: "build", label: "SUPPORTS", tone: "accent" },
        { id: "render", from: "build", to: "site", label: "RENDERS" },
        { id: "index", from: "build", to: "api", label: "INDEXES", tone: "link" },
      ],
    },
    null,
    2,
  ) + "\n";
}

export async function initializeDocumentation(targetArgument) {
  if (!targetArgument || targetArgument.startsWith("-")) {
    throw new Error("Specify a directory: aurelius init path/to/docs");
  }

  const targetDirectory = path.resolve(process.cwd(), targetArgument);
  const projectDirectory = targetDirectory === path.resolve(process.cwd())
    ? targetDirectory
    : path.dirname(targetDirectory);
  if (!(await isEmptyOrMissing(targetDirectory))) {
    throw new Error(
      "Target directory must be empty: " + targetDirectory,
    );
  }

  const title = optionValue("--title") || "New documentation";
  const suppliedLogo = optionValue("--logo");
  const detectedLogo = suppliedLogo ? null : await automaticallyDetectedLogo();
  const selectedLogo = suppliedLogo
    ? path.resolve(process.cwd(), suppliedLogo)
    : detectedLogo;
  let logoFileName = "logo.svg";
  if (selectedLogo) {
    const logoPath = selectedLogo;
    const extension = path.extname(logoPath).toLowerCase();
    if (![".svg", ".png", ".jpeg", ".jpg"].includes(extension)) {
      throw new Error("--logo only accepts .svg, .png, .jpeg, or .jpg files.");
    }
    await ensureExists(logoPath, "Missing logo: " + logoPath);
    logoFileName = "logo" + extension;
  }
  const skillsSource = path.join(frameworkRoot, ".agents", "skills");
  await ensureExists(skillsSource, "Portable Aurelius skills are missing from the installed package.");
  await Promise.all([
    mkdir(path.join(targetDirectory, "assets"), { recursive: true }),
    mkdir(path.join(targetDirectory, "content"), { recursive: true }),
    mkdir(path.join(targetDirectory, "diagrams"), { recursive: true }),
    mkdir(path.join(projectDirectory, ".agents"), { recursive: true }),
  ]);
  await Promise.all([
    selectedLogo
      ? cp(selectedLogo, path.join(targetDirectory, "assets", logoFileName))
      : writeFile(path.join(targetDirectory, "assets", logoFileName), starterLogoSvg()),
    writeFile(
      path.join(targetDirectory, "content", "home.md"),
      starterHome(title),
    ),
    writeFile(
      path.join(targetDirectory, "content", "getting-started.md"),
      starterGettingStarted(),
    ),
    writeFile(
      path.join(targetDirectory, "diagrams", "starter-overview.json"),
      starterOverviewDiagram(),
    ),
    writeFile(
      path.join(targetDirectory, "site.config.json"),
      starterConfig(title, logoFileName),
    ),
    cp(skillsSource, path.join(projectDirectory, ".agents", "skills"), { recursive: true }),
  ]);

  console.log("Aurelius site created in " + targetDirectory);
  console.log("Aurelius skills copied to " + path.join(projectDirectory, ".agents", "skills"));
  if (detectedLogo) console.log("Detected logo: " + detectedLogo);
}

async function readDocuments(targetDirectory = contentDirectory, options = {}) {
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
      if (!frontmatter[key])
        throw new Error("Missing field " + key + " in " + file);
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
      sourcePath: path.relative(siteRoot, file),
    });
  }

  return documents;
}

async function readBilingualDocuments(config) {
  const defaultLocale = config.i18n.defaultLocale;
  const documentsByLocale = new Map();
  for (const locale of config.i18n.locales) {
    const localeDir = path.join(contentDirectory, locale);
    let docs = [];
    try {
      docs = await readDocuments(localeDir, { locale, sourceLocale: defaultLocale });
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

function resolveSiteSource(reference, label) {
  const absolute = path.resolve(siteRoot, String(reference || ""));
  const relative = path.relative(siteRoot, absolute);
  if (!reference || !relative || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
    throw new Error(label + " must point to a file inside the site: " + reference);
  }
  return absolute;
}

async function readDiagrams() {
  const files = await collectFiles(diagramsDirectory, ".json");
  const diagrams = [];

  for (const file of files) {
    const diagram = await readJson(file);
    diagram.sourcePath = path.relative(siteRoot, file);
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
        const mermaidPath = resolveSiteSource(diagram.source.path, "source.path");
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
      const htmlPath = resolveSiteSource(diagram.htmlSource, "htmlSource");
      await ensureExists(htmlPath, "Missing HTML artifact: " + diagram.htmlSource);
      diagram._html = validateHtmlArtifact(await readFile(htmlPath, "utf8"), diagram);
    }
    if (diagram.svgSource) {
      if (path.extname(diagram.svgSource).toLowerCase() !== ".svg") {
        throw new Error("svgSource must point to an .svg file: " + diagram.svgSource);
      }
      const svgPath = resolveSiteSource(diagram.svgSource, "svgSource");
      await ensureExists(svgPath, "Missing SVG artifact: " + diagram.svgSource);
      diagram._svg = validateAccessibleSvg(await readFile(svgPath, "utf8"), diagram);
    }
    if (diagram._html && !diagram._svg) diagram._svg = inlineSvgFromHtmlArtifact(diagram);
    diagrams.push(diagram.kind === "canvas" ? normalizeCanvasDiagram(diagram) : diagram);
  }

  return diagrams;
}

async function collectFiles(directory, extension) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(file, extension)));
    } else if (entry.isFile() && entry.name.endsWith(extension)) {
      files.push(file);
    }
  }

  return files.sort();
}

function relativeOutputHref(fromOutput, targetOutput) {
  const relative = path.posix.relative(
    path.posix.dirname(fromOutput),
    targetOutput,
  );
  return relative || "index.html";
}

function relativeHref(fromId, targetOutput) {
  return relativeOutputHref(documentOutputPath({ id: fromId }), targetOutput);
}

function pageHref(fromId, targetId) {
  return relativeHref(fromId, documentOutputPath({ id: targetId }));
}

function outputHref(fromId, outputPath) {
  return relativeHref(fromId, outputPath);
}

function renderRootVariables(colors) {
  return [
    ":root {",
    "  --paper: " + colors.paper + ";",
    "  --paper-2: " + colors.paper2 + ";",
    "  --ink: " + colors.ink + ";",
    "  --muted: " + colors.muted + ";",
    "  --soft: " + colors.soft + ";",
    "  --rule: " + colors.rule + ";",
    "  --accent: " + colors.accent + ";",
    "  --accent-tint: " + colors.accentTint + ";",
    "  --link: " + colors.link + ";",
    "}",
  ].join("\n");
}

function nodeAppearance(kind, colors) {
  const appearances = {
    focal: {
      fill: colors.accentTint,
      stroke: colors.accent,
      tag: colors.accent,
    },
    backend: { fill: colors.paper, stroke: colors.ink, tag: colors.muted },
    store: {
      fill: colors.paper2,
      stroke: colors.muted,
      tag: colors.muted,
    },
    external: {
      fill: colors.paper,
      stroke: colors.rule,
      tag: colors.muted,
    },
    input: {
      fill: colors.paper2,
      stroke: colors.soft,
      tag: colors.muted,
    },
    security: {
      fill: colors.accentTint,
      stroke: colors.accent,
      tag: colors.muted,
      dash: "4 4",
    },
    optional: {
      fill: colors.paper,
      stroke: colors.rule,
      tag: colors.muted,
      dash: "4 3",
    },
    step: { fill: colors.paper, stroke: colors.ink, tag: colors.muted },
    decision: {
      fill: colors.accentTint,
      stroke: colors.accent,
      tag: colors.accent,
    },
  };
  return appearances[kind] || appearances.backend;
}

function themeAwareDiagramColors(colors) {
  return {
    paper: "var(--paper, " + colors.paper + ")",
    paper2: "var(--paper-2, " + colors.paper2 + ")",
    ink: "var(--ink, " + colors.ink + ")",
    muted: "var(--muted, " + colors.muted + ")",
    soft: "var(--soft, " + colors.soft + ")",
    rule: "var(--rule, " + colors.rule + ")",
    accent: "var(--accent, " + colors.accent + ")",
    accentTint: "var(--accent-tint, " + colors.accentTint + ")",
    link: "var(--link, " + colors.link + ")",
  };
}

function fittedNodeText(value, width, height, size, mono = false) {
  let lines = geometry.wrapText(value, Math.max(1, width), size, mono);
  for (let iteration = 0; iteration < 4 && lines.length * size * 1.25 > height; iteration += 1) {
    size *= Math.max(0.2, height / (lines.length * size * 1.25));
    lines = geometry.wrapText(value, Math.max(1, width), size, mono);
  }
  return { lines, size, lineHeight: size * 1.25 };
}

function architectureNodeSvg(node, colors) {
  const appearance = nodeAppearance(node.kind, colors);
  const centerX = node.x + node.width / 2;
  const tag = String(node.tag || node.kind || "COMPONENTE").toUpperCase();
  const tagWidth = Math.max(1, Math.min(node.width - 24, roundToFour(Math.max(40, geometry.textWidth(tag, 8, true) + 16))));
  const tagSize = Math.min(8, 8 * Math.max(1, tagWidth - 12) / Math.max(1, geometry.textWidth(tag, 8, true)));
  const tagX = node.x + 12;
  const hasDetail = Boolean(node.detail);
  const label = fittedNodeText(node.label, node.width - 28, Math.max(12, node.height - (hasDetail ? 62 : 42)), 12);
  const nameStart = node.y + 34 + label.size;
  const detail = fittedNodeText(node.detail || "", node.width - 28, 18, 8, true);
  const dash = appearance.dash ? ' stroke-dasharray="' + appearance.dash + '"' : "";
  return [
    '<g class="architecture-node" data-node="' + escapeAttribute(node.id) + '">',
    "<title>" + escapeHtml(node.label || node.title) + "</title>",
    '<rect x="' + node.x + '" y="' + node.y + '" width="' + node.width + '" height="' + node.height + '" rx="8" fill="' + colors.paper + '"/>',
    '<rect x="' + node.x + '" y="' + node.y + '" width="' + node.width + '" height="' + node.height + '" rx="8" fill="' + appearance.fill + '" stroke="' + appearance.stroke + '" stroke-width="1"' + dash + "/>",
    '<rect x="' + tagX + '" y="' + (node.y + 12) + '" width="' + tagWidth + '" height="12" rx="4" fill="transparent" stroke="' + appearance.stroke + '" stroke-width="0.8"/>',
    '<text x="' + (tagX + tagWidth / 2) + '" y="' + (node.y + 21) + '" fill="' + appearance.tag + '" font-size="' + tagSize + '" font-family="Geist Mono, ui-monospace, monospace" text-anchor="middle" letter-spacing="0.08em">' + escapeHtml(tag) + "</text>",
    '<text x="' + centerX + '" y="' + nameStart + '" fill="' + colors.ink + '" font-size="' + label.size + '" font-weight="600" font-family="Inter, system-ui, sans-serif" text-anchor="middle">' +
      label.lines.map((line, index) => '<tspan x="' + centerX + '" dy="' + (index ? label.lineHeight : 0) + '">' + escapeHtml(line) + "</tspan>").join("") +
      "</text>",
    hasDetail
      ? '<text x="' + centerX + '" y="' + (node.y + node.height - 18) + '" fill="' + colors.muted + '" font-size="' + detail.size + '" font-family="Geist Mono, ui-monospace, monospace" text-anchor="middle">' + detail.lines.map((line, index) => '<tspan x="' + centerX + '" dy="' + (index ? detail.lineHeight : 0) + '">' + escapeHtml(line) + "</tspan>").join("") + "</text>"
      : "",
    "</g>",
  ].join("");
}

function nativeEdgeSvg(route, colors, diagramId, canvas = false) {
  const edge = route.edge;
  const tone = edge.tone === "accent" ? colors.accent : edge.tone === "link" || edge.tone === "return" ? colors.link : colors.muted;
  const suffix = edge.tone === "accent" ? "-accent" : edge.tone === "link" || edge.tone === "return" ? "-link" : "";
  const marker = diagramId + (canvas ? "-canvas-arrow" : "-arrow") + suffix;
  const dashed = edge.dashed || edge.tone === "optional" || edge.tone === "return";
  const label = route.label;
  return '<path d="' + escapeAttribute(edge.path || route.path) + '" fill="none" stroke="' + tone + '" stroke-width="1.2"' + (dashed ? ' stroke-dasharray="4 3"' : "") + ' marker-end="url(#' + marker + ')"/>' +
    (label ? '<rect x="' + label.x + '" y="' + label.y + '" width="' + label.width + '" height="' + label.height + '" rx="3" fill="' + colors.paper + '"/><text x="' + (label.x + label.width / 2) + '" y="' + (label.y + 12) + '" fill="' + tone + '" font-size="9" font-family="ui-monospace,monospace" text-anchor="middle">' + label.lines.map((line, index) => '<tspan x="' + (label.x + label.width / 2) + '" dy="' + (index ? 12 : 0) + '">' + escapeHtml(line) + '</tspan>').join("") + '</text>' : "");
}

function nativeRoutes(diagram) {
  return geometry.routeEdges(diagram.nodes, diagram.edges, (edge) => edge.path ? pathPoints(edge.path) : null);
}

function nativeBounds(diagram, routes, groups) {
  return geometry.union([
    ...diagram.nodes, ...groups,
    ...routes.flatMap((route) => [geometry.pad(route.edge.path ? pathBounds(route.edge.path) : geometry.pointsBounds(route.points), 10), route.label]),
  ]);
}

function architectureLegend(diagram, colors, content, config) {
  const english = String(config?.language || "").toLowerCase().startsWith("en");
  const labels = english
    ? { focal: "CORE", backend: "SERVICE", store: "STORE", external: "EXTERNAL", input: "INPUT", security: "SECURITY", optional: "OPTIONAL", step: "STEP", decision: "DECISION" }
    : { focal: "NÚCLEO", backend: "SERVIÇO", store: "REGISTRO", external: "EXTERNO", input: "ENTRADA", security: "SEGURANÇA", optional: "OPCIONAL", step: "ETAPA", decision: "DECISÃO" };
  const x = content.x, top = content.y + content.height + 24;
  let cursor = x + 72, y = top + 22, right = content.x + content.width;
  const items = [...new Set(diagram.nodes.map((node) => node.kind || "backend"))].map((kind) => {
    const label = labels[kind] || kind.toUpperCase(), width = geometry.textWidth(label, 8, true) + 38;
    if (cursor + width > right) { cursor = x; y += 28; }
    const appearance = nodeAppearance(kind, colors);
    const item = '<rect x="' + cursor + '" y="' + (y - 10) + '" width="12" height="12" rx="4" fill="' + appearance.fill + '" stroke="' + appearance.stroke + '" stroke-width="1"' + (appearance.dash ? ' stroke-dasharray="' + appearance.dash + '"' : "") + '/><text x="' + (cursor + 24) + '" y="' + y + '" fill="' + colors.muted + '" font-size="8" font-family="ui-monospace,monospace">' + label + "</text>";
    right = Math.max(right, cursor + width); cursor += width;
    return item;
  }).join("");
  return { bounds: { x, y: top, width: right - x, height: y - top + 4 }, svg: '<line x1="' + x + '" y1="' + top + '" x2="' + right + '" y2="' + top + '" stroke="' + colors.rule + '" stroke-width="0.8"/><text x="' + x + '" y="' + (top + 22) + '" fill="' + colors.muted + '" font-size="8" font-family="ui-monospace,monospace">' + (english ? "LEGEND" : "LEGENDA") + '</text>' + items };
}

function renderArchitectureSvg(diagram, colors, config = {}) {
  const themeColors = themeAwareDiagramColors(colors);
  const marker = (id, fill) => '<marker id="' + id + '" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto"><polygon points="0 0, 8 3, 0 6" fill="' + fill + '"/></marker>';
  const routes = nativeRoutes(diagram);
  const content = nativeBounds(diagram, routes, diagram.zones);
  const legend = architectureLegend(diagram, themeColors, content, config);
  const bounds = geometry.pad(geometry.union([content, legend.bounds]), geometry.padding);
  const zones = diagram.zones.map((zone) => {
    const label = fittedNodeText(zone.label || "ZONA", zone.width - 40, 16, 8, true);
    const labelWidth = Math.max(1, Math.min(zone.width - 24, Math.max(...label.lines.map((line) => geometry.textWidth(line, label.size, true))) + 16));
    return '<g><rect x="' + zone.x + '" y="' + zone.y + '" width="' + zone.width + '" height="' + zone.height + '" rx="8" fill="' + themeColors.paper2 + '" fill-opacity="0.55" stroke="' + themeColors.rule + '" stroke-width="0.8" stroke-dasharray="4 4"/><rect x="' + (zone.x + 12) + '" y="' + (zone.y + 8) + '" width="' + labelWidth + '" height="' + (label.lines.length * label.lineHeight + 4) + '" rx="4" fill="' + themeColors.paper + '"/><text x="' + (zone.x + 20) + '" y="' + (zone.y + 20) + '" fill="' + themeColors.muted + '" font-size="' + label.size + '" font-family="Geist Mono, ui-monospace, monospace">' + label.lines.map((line, index) => '<tspan x="' + (zone.x + 20) + '" dy="' + (index ? label.lineHeight : 0) + '">' + escapeHtml(line) + '</tspan>').join("") + "</text></g>";
  }).join("");
  const edges = routes.map((route) => nativeEdgeSvg(route, themeColors, diagram.id)).join("");
  const nodes = diagram.nodes.map((node) => architectureNodeSvg(node, themeColors)).join("");
  return [
    '<svg class="architecture-diagram" width="' + bounds.width + '" height="' + bounds.height + '" viewBox="' + geometry.viewBox(bounds).join(" ") + '" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="' + diagram.id + "-title " + diagram.id + '-desc">',
    '<title id="' + diagram.id + '-title">' + escapeHtml(diagram.title) + "</title>",
    '<desc id="' + diagram.id + '-desc">' + escapeHtml(diagram.description) + "</desc>",
    "<defs>", marker(diagram.id + "-arrow", themeColors.muted), marker(diagram.id + "-arrow-accent", themeColors.accent), marker(diagram.id + "-arrow-link", themeColors.link), "</defs>",
    '<rect data-diagram-background x="' + bounds.x + '" y="' + bounds.y + '" width="' + bounds.width + '" height="' + bounds.height + '" fill="' + themeColors.paper + '"/>', '<g data-diagram-content>', zones, edges, nodes, legend.svg, "</g></svg>",
  ].join("");
}

function renderDiagramSvg(diagram, colors, config = {}) {
  if (diagram._svg) return diagram._svg;
  if (diagram._html) return "";
  return diagram.kind === "architecture"
    ? renderArchitectureSvg(diagram, colors, config)
    : diagram._svg;
}

function canvasNodeSvg(node, colors, copy) {
  const appearance = nodeAppearance(node.kind, colors);
  const centerX = node.x + node.width / 2;
  const dash = appearance.dash
    ? ' stroke-dasharray="' + appearance.dash + '"'
    : "";
  const tag = String(node.tag || (node.kind === "focal" ? "ACTIVE" : node.kind)).toUpperCase();
  const tagSize = Math.min(12, 12 * Math.max(1, node.width - 24) / Math.max(1, geometry.textWidth(tag, 12, true) * 1.1));
  const detailSize = Math.min(11, 11 * Math.max(1, node.width - 24) / Math.max(1, geometry.textWidth(copy.openDetail, 11, true)));
  const label = fittedNodeText(node.title, node.width - 28, Math.max(12, node.height - 64), 22);
  const title = label.lines.map((line, index) =>
    '<tspan x="' + centerX + '" dy="' + (index ? label.lineHeight : 0) + '">' + escapeHtml(line) + "</tspan>",
  ).join("");

  return [
    '<g class="canvas-node" data-canvas-node tabindex="0" role="button" aria-label="' + escapeAttribute(copy.focus) + " " +
      escapeAttribute(node.title) +
      '" data-x="' +
      node.x +
      '" data-y="' +
      node.y +
      '" data-width="' +
      node.width +
      '" data-height="' +
      node.height +
      '" data-title="' +
      escapeAttribute(node.title) +
      '" data-summary="' +
      escapeAttribute(node.summary) +
      '" data-detail="' +
      escapeAttribute(node.detail || node.summary) +
      '">',
    '<rect x="' +
      node.x +
      '" y="' +
      node.y +
      '" width="' +
      node.width +
      '" height="' +
      node.height +
      '" rx="8" fill="' +
      colors.paper +
      '"/>',
    '<rect x="' +
      node.x +
      '" y="' +
      node.y +
      '" width="' +
      node.width +
      '" height="' +
      node.height +
      '" rx="8" fill="' +
      appearance.fill +
      '" stroke="' +
      appearance.stroke +
      '" stroke-width="1"' +
      dash +
      "/>",
    '<text x="' +
      (node.x + 12) +
      '" y="' +
      (node.y + 20) +
      '" fill="' +
      appearance.tag +
      '" font-size="' + tagSize + '" font-family="Geist Mono, ui-monospace, monospace" font-weight="600" letter-spacing="0.08em">' +
      escapeHtml(tag) +
      "</text>",
    '<text x="' +
      centerX +
      '" y="' +
      (node.y + 32 + label.size) +
      '" fill="' +
      colors.ink +
      '" font-size="' + label.size + '" font-family="Inter, system-ui, sans-serif" font-weight="600" text-anchor="middle">' +
      title +
      "</text>",
    '<text x="' +
      centerX +
      '" y="' +
      (node.y + node.height - 16) +
      '" fill="' +
      colors.muted +
      '" font-size="' + detailSize + '" font-family="Geist Mono, ui-monospace, monospace" text-anchor="middle">' + escapeHtml(copy.openDetail) + "</text>",
    "</g>",
  ].join("");
}

function renderCanvasSvg(diagram, colors, config) {
  const copy = messages(config);
  const marker = (id, fill) =>
    '<marker id="' +
    id +
    '" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto"><polygon points="0 0, 8 3, 0 6" fill="' +
    fill +
    '"/></marker>';

  const groups = diagram.groups
    .map((group) => {
      const label = fittedNodeText(group.label, group.width - 32, Math.max(12, Math.min(24, group.height - 24)), 14, true);
      return [
        "<g>",
        '<rect x="' +
          group.x +
          '" y="' +
          group.y +
          '" width="' +
          group.width +
          '" height="' +
          group.height +
          '" rx="12" fill="' + colors.paper + '" fill-opacity="0.72" stroke="' +
          colors.rule +
          '" stroke-width="0.8"/>',
        '<text x="' +
          (group.x + 16) +
          '" y="' +
          (group.y + 28) +
          '" fill="' +
          colors.muted +
          '" font-size="' + label.size + '" font-family="Geist Mono, ui-monospace, monospace" font-weight="600">' +
          label.lines.map((line, index) => '<tspan x="' + (group.x + 16) + '" dy="' + (index ? label.lineHeight : 0) + '">' + escapeHtml(line) + '</tspan>').join("") +
          "</text>",
        "</g>",
      ].join("");
    })
    .join("");

  const routes = nativeRoutes(diagram);
  const bounds = geometry.pad(nativeBounds(diagram, routes, diagram.groups), geometry.padding);
  const width = bounds.width, height = bounds.height;
  diagram.canvasWidth = Math.ceil(width);
  diagram.canvasHeight = Math.ceil(height);
  return [
    '<svg data-canvas width="' + width + '" height="' + height + '" viewBox="' + geometry.viewBox(bounds).join(" ") + '" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="' +
      diagram.id +
      "-canvas-title " +
      diagram.id +
      '-canvas-desc">',
    '<title id="' +
      diagram.id +
      '-canvas-title">' +
      escapeHtml(diagram.title) +
      "</title>",
    '<desc id="' +
      diagram.id +
      '-canvas-desc">' +
      escapeHtml(diagram.description) +
      "</desc>",
    "<defs>",
    marker(diagram.id + "-canvas-arrow", colors.muted),
    marker(diagram.id + "-canvas-arrow-accent", colors.accent),
    marker(diagram.id + "-canvas-arrow-link", colors.link),
    "</defs>",
    '<rect data-diagram-background x="' + bounds.x + '" y="' + bounds.y + '" width="' + width + '" height="' + height + '" fill="' + colors.paper2 + '"/>',
    "<g data-diagram-content>", groups,
    routes.map((route) => nativeEdgeSvg(route, colors, diagram.id, true)).join(""),
    diagram.nodes.map((node) => canvasNodeSvg(node, colors, copy)).join(""),
    "</g></svg>",
  ].join("");
}

function mermaidSourceLabel(diagram, config) {
  return diagram.source?.path || messages(config).inlineMermaidSource + diagram.id + ".json";
}

function mermaidLegendItems(diagram, config) {
  const english = String(config.language || "").toLowerCase().startsWith("en");
  const labels = english
    ? {
        node: "Node", focal: "Focal", connection: "Connection", step: "Step", decision: "Decision", outcome: "Outcome",
        actor: "Actor", request: "Request", response: "Response", alternative: "Alternative", state: "State", transition: "Transition", terminal: "Terminal",
        entity: "Entity", table: "Table", primaryKey: "Primary key", foreignKey: "Foreign key", relationship: "Relationship", class: "Class", interface: "Interface", inheritance: "Inheritance", composition: "Composition",
        series: "Series", axis: "Axis", task: "Task", milestone: "Milestone", completed: "Completed", active: "Active", stage: "Stage", score: "Score", group: "Group", dependency: "Dependency", item: "Item", aggregation: "Aggregation",
      }
    : {
        node: "Nó", focal: "Foco", connection: "Conexão", step: "Etapa", decision: "Decisão", outcome: "Resultado",
        actor: "Ator", request: "Requisição", response: "Resposta", alternative: "Alternativa", state: "Estado", transition: "Transição", terminal: "Terminal",
        entity: "Entidade", table: "Tabela", primaryKey: "Chave primária", foreignKey: "Chave estrangeira", relationship: "Relacionamento", class: "Classe", interface: "Interface", inheritance: "Herança", composition: "Composição",
        series: "Série", axis: "Eixo", task: "Tarefa", milestone: "Marco", completed: "Concluída", active: "Ativa", stage: "Etapa", score: "Pontuação", group: "Grupo", dependency: "Dependência", item: "Item", aggregation: "Agregação",
      };
  const roleItems = {
    node: ["box", labels.node], focal: ["focal", labels.focal], connection: ["arrow", labels.connection],
    step: ["box", labels.step], decision: ["decision", labels.decision], outcome: ["terminal", labels.outcome],
    actor: ["actor", labels.actor], request: ["arrow", labels.request], response: ["dashed", labels.response], alternative: ["group", labels.alternative],
    state: ["box", labels.state], transition: ["arrow", labels.transition], terminal: ["terminal", labels.terminal],
    entity: ["entity", labels.entity], table: ["entity", labels.table], "primary-key": ["pk", labels.primaryKey], "foreign-key": ["fk", labels.foreignKey], relationship: ["relation", labels.relationship],
    class: ["class", labels.class], interface: ["interface", labels.interface], inheritance: ["inheritance", labels.inheritance], composition: ["composition", labels.composition], aggregation: ["relation", labels.aggregation],
    series: ["series", labels.series], axis: ["axis", labels.axis], task: ["task", labels.task], milestone: ["milestone", labels.milestone], completed: ["completed", labels.completed], active: ["active", labels.active],
    stage: ["group", labels.stage], score: ["score", labels.score], group: ["group", labels.group], dependency: ["arrow", labels.dependency], item: ["point", labels.item],
  };
  const analyzedRoles = [...(diagram.declarativeAnalysis?.roles || [])].map((role) => diagram.kind === "db-schema" && role === "entity" ? "table" : role);
  if ((diagram.data?.focus || diagram.data?.aggregateRoot) && !analyzedRoles.includes("focal")) analyzedRoles.push("focal");
  const analyzed = analyzedRoles.map((role) => roleItems[role]).filter(Boolean);
  if (analyzed.length) return analyzed;
  const byKind = {
    flowchart: [["box", labels.step], ["decision", labels.decision], ["focal", labels.outcome], ["arrow", labels.connection]],
    sequence: [["actor", labels.actor], ["arrow", labels.request], ["dashed", labels.response], ["group", labels.alternative]],
    state: [["box", labels.state], ["arrow", labels.transition], ["terminal", labels.terminal], ["focal", labels.focal]],
    er: [["entity", labels.entity], ["pk", labels.primaryKey], ["fk", labels.foreignKey], ["relation", labels.relationship]],
    "db-schema": [["entity", labels.table], ["pk", labels.primaryKey], ["fk", labels.foreignKey], ["relation", labels.relationship]],
    "uml-class": [["class", labels.class], ["interface", labels.interface], ["inheritance", labels.inheritance], ["composition", labels.composition]],
    line: [["series", labels.series], ["axis", labels.axis], ["focal", labels.focal]],
    bar: [["series", labels.series], ["axis", labels.axis], ["focal", labels.focal]],
    waterfall: [["series", labels.series], ["axis", labels.axis], ["focal", labels.focal]],
    scatter: [["series", labels.series], ["axis", labels.axis], ["focal", labels.focal]],
    gantt: [["task", labels.task], ["milestone", labels.milestone], ["completed", labels.completed], ["active", labels.active]],
    journey: [["group", labels.stage], ["box", labels.item], ["score", labels.score], ["focal", labels.focal]],
    quadrant: [["group", labels.group], ["point", labels.item], ["axis", labels.axis], ["focal", labels.focal]],
    dependency: [["box", labels.node], ["group", labels.group], ["focal", labels.focal], ["arrow", labels.dependency]],
  };
  return byKind[diagram.kind] || [["box", labels.node], ["arrow", labels.connection]];
}

function renderMermaidLegend(diagram, config) {
  const copy = messages(config);
  return '<footer class="mermaid-legend" aria-label="' + escapeAttribute(copy.legend) + '"><strong>' + escapeHtml(copy.legend) +
    '</strong><ul>' + mermaidLegendItems(diagram, config).map(([style, label]) =>
      '<li><span class="mermaid-legend__mark mermaid-legend__mark--' + escapeAttribute(style) + '" aria-hidden="true"></span>' + escapeHtml(label) + '</li>',
    ).join("") + "</ul></footer>";
}

function renderMermaidSurface(diagram, options = {}) {
  const config = options.config || { language: "pt-BR" };
  const copy = messages(config);
  const initialZoom = Math.max(0.5, Math.min(4, Number(diagram.presentation?.initialZoom) || 1));
  const initialPosition = diagram.presentation?.initialPosition === "start" ? "start" : "center";
  const focus = [diagram.data?.focus, diagram.data?.aggregateRoot, diagram.declarativeAnalysis?.focus].flat(2).filter(Boolean);
  const openLink = "";
  return [
    '<section class="mermaid-shell' + (options.standalone ? " mermaid-shell--standalone" : "") +
      '" data-mermaid-shell data-mermaid data-mermaid-title="' + escapeAttribute(diagram.title) +
      '" data-mermaid-description="' + escapeAttribute(diagram.description) +
      '" data-mermaid-kind="' + escapeAttribute(diagram.kind) +
      '" data-mermaid-initial-zoom="' + initialZoom +
      '" data-mermaid-initial-position="' + initialPosition +
      '" data-mermaid-focus="' + escapeAttribute(JSON.stringify(focus)) +
      '" data-mermaid-analysis="' + escapeAttribute(JSON.stringify(diagram.declarativeAnalysis || {})) +
      '" data-mermaid-layout="' + escapeAttribute(JSON.stringify(diagram.layout || {})) +
      '">',
    '<header class="mermaid-toolbar"><p>' + escapeHtml(copy.mermaidCanvas) +
      '</p><div class="mermaid-controls" aria-label="' + escapeAttribute(copy.mermaidControls) + '">',
    '<button type="button" data-mermaid-control="out" aria-label="' + escapeAttribute(copy.zoomOut) + '">−</button>',
    '<output data-mermaid-zoom aria-label="' + escapeAttribute(copy.zoomLevel) + '" aria-live="polite">100%</output>',
    '<button type="button" data-mermaid-control="in" aria-label="' + escapeAttribute(copy.zoomIn) + '">+</button>',
    '<button type="button" data-mermaid-control="reset">' + escapeHtml(copy.reset) + "</button>",
    '<button type="button" data-mermaid-control="full" aria-pressed="false">' + escapeHtml(copy.fullscreen) + "</button>",
    openLink,
    "</div></header>",
    '<div class="mermaid-surface" data-mermaid-viewport tabindex="0" aria-label="' + escapeAttribute(copy.mermaidViewport) + '">',
    '<script type="application/json" data-mermaid-source>' + scriptSafeJson(diagram._mermaid) + "</script>",
    '<div class="mermaid-target" data-mermaid-target aria-busy="true"><p class="mermaid-loading">' + escapeHtml(copy.mermaidLoading) + "</p></div>",
    '<noscript><section class="mermaid-fallback"><h2>' + escapeHtml(diagram.title) + "</h2><p>" +
      escapeHtml(diagram.summary || diagram.description) + "</p></section></noscript>",
    "</div>",
    renderMermaidLegend(diagram, config),
    "</section>",
  ].join("");
}

function mermaidScripts(outputFile, config, mermaidJs) {
  const runtimeHref = relativeOutputHref(outputFile, "assets/aurelius/mermaid.min.js");
  const copy = messages(config);
  const design = {
    paper: "#f5f5f5", paper2: "#ececec", ink: "#2d3142", muted: "#4f5d75", soft: "#7a8399",
    rule: "rgba(45,49,66,0.12)", ruleSolid: "#bfc0c0", accent: "#eb6c36",
    accentTint: "rgba(235,108,54,0.08)", link: "#2e5aa8",
  };
  const runtimeConfig = {
    errorMessage: copy.mermaidError,
    fontFamily: "Geist, Inter, system-ui, sans-serif",
    design,
    themeVariables: {
      background: design.paper,
      fontSize: "12px",
      primaryColor: "#ffffff",
      primaryTextColor: design.ink,
      primaryBorderColor: design.ink,
      lineColor: design.muted,
      secondaryColor: design.accentTint,
      tertiaryColor: design.paper2,
      mainBkg: "#ffffff",
      nodeBorder: design.ink,
      clusterBkg: "rgba(45,49,66,0.02)",
      clusterBorder: design.ruleSolid,
      edgeLabelBackground: design.paper,
      textColor: design.ink,
      titleColor: design.ink,
      actorBkg: "#ffffff",
      actorBorder: design.ink,
      actorTextColor: design.ink,
      signalColor: design.muted,
      signalTextColor: design.soft,
      labelBoxBkgColor: design.paper2,
      labelBoxBorderColor: design.ruleSolid,
      labelTextColor: design.ink,
      activationBkgColor: design.accentTint,
      activationBorderColor: design.accent,
      sectionBkgColor: design.paper2,
      altSectionBkgColor: "rgba(45,49,66,0.03)",
      gridColor: design.rule,
      taskBkgColor: "rgba(79,93,117,0.10)",
      taskBorderColor: design.soft,
      activeTaskBkgColor: design.accentTint,
      activeTaskBorderColor: design.accent,
      doneTaskBkgColor: "rgba(45,49,66,0.05)",
      doneTaskBorderColor: design.muted,
      quadrant1Fill: "rgba(45,49,66,0.025)",
      quadrant2Fill: "rgba(79,93,117,0.045)",
      quadrant3Fill: "rgba(45,49,66,0.025)",
      quadrant4Fill: "rgba(79,93,117,0.045)",
      quadrant1TextFill: design.muted,
      quadrant2TextFill: design.muted,
      quadrant3TextFill: design.muted,
      quadrant4TextFill: design.muted,
      quadrantPointFill: design.muted,
      quadrantPointTextFill: design.ink,
      quadrantXAxisTextFill: design.muted,
      quadrantYAxisTextFill: design.muted,
      xyChart: {
        backgroundColor: design.paper,
        titleColor: design.ink,
        dataLabelColor: design.ink,
        legendTextColor: design.muted,
        xAxisTitleColor: design.ink,
        xAxisLabelColor: design.muted,
        xAxisTickColor: design.ruleSolid,
        xAxisLineColor: design.ink,
        yAxisTitleColor: design.ink,
        yAxisLabelColor: design.muted,
        yAxisTickColor: design.ruleSolid,
        yAxisLineColor: design.ink,
        plotColorPalette: [design.accent, design.muted, design.soft, design.ink].join(","),
      },
    },
    themeCSS: [
      "svg{background:" + design.paper + "!important;color:" + design.ink + "}",
      ".node rect,.node circle,.node ellipse,.node polygon,.node path{fill:#fff!important;stroke:" + design.ink + "!important;stroke-width:1px!important;filter:none!important}",
      ".node rect{rx:6px;ry:6px}",
      ".node polygon{fill:" + design.paper + "!important}",
      ".node.focal rect,.node.focal circle,.node.focal ellipse,.node.focal polygon,.node.focal path,.aurelius-focal rect,.aurelius-focal circle,.aurelius-focal path,.aurelius-focal polygon{fill:" + design.accentTint + "!important;stroke:" + design.accent + "!important;stroke-width:1.2px!important}",
      ".node.optional rect,.node.optional path{fill:rgba(45,49,66,0.02)!important;stroke:rgba(45,49,66,0.28)!important;stroke-dasharray:4 3}",
      ".nodeLabel,.label text,.label span,.label p{color:" + design.ink + "!important;fill:" + design.ink + "!important;font-family:Geist,Inter,system-ui,sans-serif!important;font-size:12px!important;font-weight:600!important}",
      ".cluster rect{fill:rgba(45,49,66,0.02)!important;stroke:" + design.ruleSolid + "!important;stroke-width:.8px!important;stroke-dasharray:4 4;rx:8px;ry:8px}",
      ".cluster-label text,.cluster-label span,.cluster-label p{fill:" + design.muted + "!important;color:" + design.muted + "!important;font-family:Geist Mono,ui-monospace,monospace!important;font-size:8px!important;font-weight:500!important;letter-spacing:.14em;text-transform:uppercase}",
      ".flowchart-link,.edgePath path,.relation,.relationshipLine{stroke:" + design.muted + "!important;stroke-width:1.2px!important;filter:none!important}",
      ".arrowheadPath{fill:" + design.muted + "!important;stroke:" + design.muted + "!important}",
      ".marker,.marker path{fill:none!important;stroke:" + design.muted + "!important;stroke-width:1.2px!important}",
      ".edgeLabel rect,.labelBkg,.relationshipLabelBox{fill:" + design.paper + "!important;opacity:1!important;rx:2px;ry:2px}",
      ".edgeLabel,.edgeLabel p,.edgeLabel span,.edgeLabel text,.relationshipLabel{color:" + design.muted + "!important;fill:" + design.muted + "!important;font-family:Geist Mono,ui-monospace,monospace!important;font-size:10px!important;font-weight:400!important}",
      ".actor{fill:#fff!important;stroke:" + design.ink + "!important;stroke-width:1px!important;rx:6px;ry:6px}",
      "text.actor{fill:" + design.ink + "!important;font-family:Geist,Inter,system-ui,sans-serif!important;font-size:12px!important;font-weight:600!important}",
      ".actor-line{stroke:" + design.ruleSolid + "!important;stroke-width:.8px!important;stroke-dasharray:4 4}",
      ".messageLine0,.messageLine1{stroke:" + design.muted + "!important;stroke-width:1.2px!important}",
      ".messageText{fill:" + design.soft + "!important;font-family:Geist Mono,ui-monospace,monospace!important;font-size:8px!important;letter-spacing:.04em}",
      ".labelBox,.loopLine{fill:rgba(45,49,66,0.02)!important;stroke:" + design.ruleSolid + "!important;stroke-width:.8px!important}",
      ".labelText,.loopText{fill:" + design.muted + "!important;font-family:Geist Mono,ui-monospace,monospace!important;font-size:8px!important;font-weight:500!important;letter-spacing:.12em}",
      ".activation0,.activation1,.activation2{fill:" + design.accentTint + "!important;stroke:" + design.accent + "!important;stroke-width:1px!important}",
      ".classGroup rect,.classBox{fill:#fff!important;stroke:" + design.ink + "!important;stroke-width:1px!important;rx:6px;ry:6px;filter:none!important}",
      ".classGroup text,.classText{fill:" + design.ink + "!important;font-family:Geist Mono,ui-monospace,monospace!important;font-size:9px!important}",
      ".classGroup .classTitle,.classTitle{font-family:Geist,Inter,system-ui,sans-serif!important;font-size:12px!important;font-weight:600!important}",
      ".er .entityBox{fill:#fff!important;stroke:" + design.ink + "!important;stroke-width:1px!important;rx:6px;ry:6px;filter:none!important}",
      ".er .attributeBoxEven{fill:#fff!important;stroke:" + design.ruleSolid + "!important}",
      ".er .attributeBoxOdd{fill:rgba(45,49,66,0.035)!important;stroke:" + design.ruleSolid + "!important}",
      ".er .entityLabel,.er .entityTitleText{fill:" + design.ink + "!important;font-family:Geist,Inter,system-ui,sans-serif!important;font-size:12px!important;font-weight:600!important}",
      ".er .attributeBoxEven text,.er .attributeBoxOdd text,.er .attributeBoxEven tspan,.er .attributeBoxOdd tspan{fill:" + design.muted + "!important;font-family:Geist Mono,ui-monospace,monospace!important;font-size:9px!important}",
      ".line-plot-0 path,.plot.line-plot-0 path,.plot .line-plot-0 path{fill:none!important;stroke:" + design.accent + "!important;stroke-width:2.4px!important}",
      ".plot .data-point{fill:" + design.accent + "!important;stroke:" + design.paper + "!important;stroke-width:1.2px!important}",
      ".x-axis text,.y-axis text,.tick text,.chart-title,.journey-section,.task text{fill:" + design.muted + "!important;font-family:Geist Mono,ui-monospace,monospace!important;font-size:8px!important}",
      ".quadrant-point,.data-points .data-point circle{fill:" + design.muted + "!important;stroke:" + design.paper + "!important}",
      ".aurelius-focal .quadrant-point,.quadrant-point.aurelius-focal,.data-points .data-point.aurelius-focal circle{fill:" + design.accentTint + "!important;stroke:" + design.accent + "!important;stroke-width:1.2px!important}",
      ".quadrant-point-text,.data-points .data-point text{fill:" + design.ink + "!important;color:" + design.ink + "!important;font-family:Geist,Inter,system-ui,sans-serif!important;font-size:9px!important;font-weight:500!important}",
    ].join(""),
  };
  return [
    '<script src="' + escapeAttribute(runtimeHref) + '"></script>',
    "<script>window.__AURELIUS_MERMAID__ = " + scriptSafeJson(runtimeConfig) + ";</script>",
    "<script>" + mermaidJs + "</script>",
  ].join("\n");
}

function renderStandaloneMermaid(
  diagram,
  diagramCss,
  siteJs,
  mermaidJs,
  logoDataUrl,
  returnHref,
  sourceTitle,
  config,
) {
  const copy = messages(config);
  const outputFile = path.posix.join("diagrams", diagram.id + ".html");
  return [
    "<!DOCTYPE html>",
    '<html lang="' + escapeAttribute(config.language) + '">',
    "<head>",
    '<meta charset="UTF-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
    "<title>" + escapeHtml(diagram.title) + "</title>",
    '<link href="https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&family=Geist:wght@400;500;600&family=Inter:wght@400;500;600;700&family=Geist+Mono:wght@400;500;600&display=swap" rel="stylesheet">',
    "<style>", renderRootVariables(config.colors),
    ' :root { --sans: "Inter", system-ui, sans-serif; --serif: "Instrument Serif", Georgia, serif; --mono: "Geist Mono", ui-monospace, monospace; }',
    diagramCss, "</style>",
    "<script>(function(){try{var t=localStorage.getItem('aurelius-theme');if(t==='dark'||t==='light'){document.documentElement.dataset.theme=t;}else if(window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches){document.documentElement.dataset.theme='dark';}}catch(e){}})();</script>",
    "</head>", "<body>",
    '<main class="frame">',
    '<header class="diagram-topbar"><a class="diagram-back" href="' + escapeAttribute(returnHref) + '">← ' +
      escapeHtml(copy.backTo) + " " + escapeHtml(sourceTitle) + '</a><div class="diagram-identity"><img src="' +
      escapeAttribute(logoDataUrl) + '" alt="' + escapeAttribute(config.brand.logoAlt) + '">' +
      escapeHtml(config.brand.name || config.siteTitle) + "</div></header>",
    '<p class="eyebrow">' + escapeHtml(diagramKindLabel(diagram.kind)) + " · MERMAID · DECLARATIVE</p>",
    "<h1>" + escapeHtml(diagram.title) + "</h1>",
    '<section data-standalone-visual><div class="diagram-actions"><button type="button" data-copy-mermaid>' +
      escapeHtml(copy.copyMermaid) + '</button><button type="button" data-copy-svg>' + escapeHtml(copy.copySvg) +
      '</button><button type="button" data-print>' + escapeHtml(copy.savePdf) +
      '</button><span class="action-status" data-action-status role="status" aria-live="polite"></span></div>',
    renderMermaidSurface(diagram, { config, standalone: true }),
    '<details class="mermaid-summary"><summary>' + escapeHtml(copy.semanticReading) + "</summary><p>" +
      escapeHtml(diagram.summary || diagram.description) + "</p></details></section>",
    "</main>",
    "<script>window.__SEARCH_INDEX__ = []; window.__AURELIUS_MESSAGES__ = " + scriptSafeJson(copy) + ";</script>",
    "<script>" + siteJs + "</script>",
    mermaidScripts(outputFile, config, mermaidJs),
    "</body></html>",
  ].join("\n");
}

function renderNativeSurface(diagram, svg, config) {
  const copy = messages(config);
  return '<section class="mermaid-shell native-shell" data-native-diagram><header class="mermaid-toolbar"><p>' + escapeHtml(diagramKindLabel(diagram.kind)) + '</p><div class="mermaid-controls" aria-label="' + escapeAttribute(copy.mermaidControls) + '">' +
    '<button type="button" data-native-control="out" aria-label="' + escapeAttribute(copy.zoomOut) + '">−</button><output data-native-zoom aria-live="polite" aria-label="' + escapeAttribute(copy.zoomLevel) + '">100%</output><button type="button" data-native-control="in" aria-label="' + escapeAttribute(copy.zoomIn) + '">+</button><button type="button" data-native-control="reset">' + escapeHtml(copy.reset) + '</button><button type="button" data-native-control="full" aria-pressed="false">' + escapeHtml(copy.fullscreen) + '</button></div></header><div class="mermaid-surface" data-native-viewport tabindex="0" aria-label="' + escapeAttribute(copy.mermaidViewport) + '"><div class="mermaid-target">' + svg + '</div></div></section>';
}

function renderStandaloneDiagram(
  diagram,
  colors,
  diagramCss,
  siteJs,
  logoDataUrl,
  returnHref,
  sourceTitle,
  config,
) {
  const copy = messages(config);
  const svg = renderDiagramSvg(diagram, colors, config);
  const authoredSvg = Boolean(diagram._svg);
  const visual = authoredSvg ? svgArtifactImage(svg, diagram) : renderNativeSurface(diagram, svg, config);
  return [
    "<!DOCTYPE html>",
    '<html lang="' + escapeAttribute(config.language) + '">',
    "<head>",
    '<meta charset="UTF-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
    "<title>" + escapeHtml(diagram.title) + "</title>",
    '<link href="https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&family=Geist:wght@400;500;600&family=Inter:wght@400;500;600;700&family=Geist+Mono:wght@400;500;600&display=swap" rel="stylesheet">',
    "<style>",
    renderRootVariables(colors),
    ' :root { --sans: "Inter", system-ui, sans-serif; --serif: "Instrument Serif", Georgia, serif; --mono: "Geist Mono", ui-monospace, monospace; }',
    diagramCss,
    "</style>",
    "</head>",
    "<body>",
    '<main class="frame">',
    '<header class="diagram-topbar">',
    '<a class="diagram-back" href="' +
      escapeAttribute(returnHref) +
      '">← ' + escapeHtml(copy.backTo) + " " +
      escapeHtml(sourceTitle) +
      "</a>",
    '<div class="diagram-identity"><img src="' +
      escapeAttribute(logoDataUrl) +
      '" alt="' +
      escapeAttribute(config.brand.logoAlt) +
      '">' +
      escapeHtml(config.brand.name || config.siteTitle) +
      "</div>",
    "</header>",
    '<p class="eyebrow">' + escapeHtml(diagramKindLabel(diagram.kind)) + ' · DIAGRAM DESIGN</p>',
    "<h1>" + escapeHtml(diagram.title) + "</h1>",
    '<section data-standalone-visual>',
    '<div class="diagram-actions"><button type="button" data-copy-svg>' + escapeHtml(copy.copySvg) +
      '</button><button type="button" data-print>' + escapeHtml(copy.savePdf) +
      '</button><span class="action-status" data-action-status role="status" aria-live="polite"></span></div>',
    authoredSvg ? '<script type="application/json" data-artifact-svg>' + scriptSafeJson(svg) + "</script>" : "",
    '<div class="diagram-scroll">',
    visual,
    "</div>",
    "</section>",
    "</main>",
    "<script>window.__SEARCH_INDEX__ = []; window.__AURELIUS_MESSAGES__ = " + scriptSafeJson(copy) + ";</script>",
    "<script>" + siteJs + "</script>",
    "</body>",
    "</html>",
  ].join("\n");
}

function renderArchitectureFigure(document, diagram, colors, config) {
  if (diagram._mermaid) return renderMermaidFigure(document, diagram, config);
  if (diagram._html) return renderHtmlArtifactFigure(document, diagram, config);
  const copy = messages(config);
  const svg = renderDiagramSvg(diagram, colors, config);
  const authoredSvg = Boolean(diagram._svg);
  const visual = authoredSvg ? svgArtifactImage(svg, diagram) : renderNativeSurface(diagram, svg, config);
  const standaloneHref = outputHref(
    document.id,
    path.posix.join("diagrams", diagram.id + ".html"),
  );
  return [
    '<figure class="diagram-figure">',
    '<div class="diagram-scroll">',
    visual,
    "</div>",
    '<figcaption class="figure-caption"><span>' + escapeHtml(copy.semanticSource) + ': <code>diagrams/' +
      escapeHtml(diagram.id) +
    '.json</code></span><span class="diagram-actions"><button type="button" data-copy-svg>' + escapeHtml(copy.copySvg) + '</button><a class="diagram-link" href="' +
      escapeAttribute(standaloneHref) +
      '" aria-label="' + escapeAttribute(copy.viewFullDiagram) + ': ' +
      escapeAttribute(diagram.title) +
      '">' + escapeHtml(copy.viewFullDiagram) + '</a><span class="action-status" data-action-status role="status" aria-live="polite"></span></span></figcaption>',
    authoredSvg ? '<script type="application/json" data-artifact-svg>' + scriptSafeJson(svg) + "</script>" : "",
    "</figure>",
  ].join("");
}

function renderMermaidFigure(document, diagram, config) {
  const copy = messages(config);
  const standaloneHref = outputHref(document.id, path.posix.join("diagrams", diagram.id + ".html"));
  return [
    '<figure class="diagram-figure mermaid-figure">',
    renderMermaidSurface(diagram, { config, openHref: standaloneHref }),
    '<details class="mermaid-summary"><summary>' + escapeHtml(copy.semanticReading) + "</summary><p>" +
      escapeHtml(diagram.summary || diagram.description) + "</p></details>",
    '<figcaption class="figure-caption"><span>' + escapeHtml(copy.declarativeSource) + ': <code>' +
      escapeHtml(mermaidSourceLabel(diagram, config)) + '</code></span><span class="diagram-actions"><button type="button" data-copy-mermaid>' +
      escapeHtml(copy.copyMermaid) + '</button><button type="button" data-copy-svg>' + escapeHtml(copy.copySvg) +
      '</button><span class="action-status" data-action-status role="status" aria-live="polite"></span></span></figcaption>',
    "</figure>",
  ].join("");
}

function renderHtmlArtifactFigure(document, diagram, config) {
  const copy = messages(config);
  const standaloneHref = outputHref(document.id, path.posix.join("diagrams", diagram.id + ".html"));
  const staticPrint = diagram._svg
    ? '<div class="html-artifact-static" aria-hidden="true">' + svgArtifactImage(diagram._svg, diagram, "artifact-image") + "</div>"
    : '<section class="html-artifact-print-text"><h3>' + escapeHtml(diagram.title) + '</h3><p>' + escapeHtml(diagram.summary) + "</p></section>";
  const svgAction = diagram._svg
    ? '<button type="button" data-copy-svg>' + escapeHtml(copy.copySvg) + "</button>"
    : "";
  return [
    '<figure class="diagram-figure html-artifact" data-html-artifact>',
    '<div class="html-artifact-stage">',
    htmlArtifactFrame(diagram),
    "</div>",
    htmlArtifactSummary(diagram, copy.semanticReading),
    staticPrint,
    '<script type="application/json" data-artifact-html>' + scriptSafeJson(diagram._html) + "</script>",
    diagram._svg ? '<script type="application/json" data-artifact-svg>' + scriptSafeJson(diagram._svg) + "</script>" : "",
    '<figcaption class="figure-caption"><span>' + escapeHtml(copy.semanticSource) + ': <code>diagrams/' +
      escapeHtml(diagram.id) + '.json</code> · ' + escapeHtml(copy.visualSource) + ': <code>' + escapeHtml(diagram.htmlSource) +
      '</code></span><span class="diagram-actions"><button type="button" data-copy-html>' +
      escapeHtml(copy.copyHtml) + "</button>" + svgAction + '<a class="diagram-link" href="' +
      escapeAttribute(standaloneHref) +
      '" aria-label="' + escapeAttribute(copy.viewFullDiagram) + ": " +
      escapeAttribute(diagram.title) + '">' + escapeHtml(copy.viewFullDiagram) + '</a><span class="action-status" data-action-status role="status" aria-live="polite"></span></span></figcaption>',
    "</figure>",
  ].join("");
}

function renderStandaloneHtmlArtifact(
  diagram,
  siteCss,
  siteJs,
  logoDataUrl,
  returnHref,
  sourceTitle,
  config,
) {
  const copy = messages(config);
  const staticPrint = diagram._svg
    ? '<div class="html-artifact-static" aria-hidden="true">' + svgArtifactImage(diagram._svg, diagram, "artifact-image") + "</div>"
    : '<section class="html-artifact-print-text"><h2>' + escapeHtml(diagram.title) + '</h2><p>' + escapeHtml(diagram.summary) + "</p></section>";
  const svgAction = diagram._svg
    ? '<button type="button" data-copy-svg>' + escapeHtml(copy.copySvg) + "</button>"
    : "";
  return [
    "<!DOCTYPE html>",
    '<html lang="' + escapeAttribute(config.language) + '">',
    "<head>", '<meta charset="UTF-8">', '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
    "<title>" + escapeHtml(diagram.title) + "</title>",
    '<link href="https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&family=Geist:wght@400;500;600&family=Inter:wght@400;500;600;700&family=Geist+Mono:wght@400;500;600&display=swap" rel="stylesheet">',
    "<style>", renderRootVariables(config.colors), siteCss,
    "@media print { @page { size: A4 landscape; margin: 12mm; } .standalone-page { height: auto; max-width: none; padding: 0; } .standalone-topbar, .diagram-actions, .html-artifact-summary { display: none !important; } .standalone-intro { margin-bottom: 8mm; } .standalone-intro h1 { font-size: 30pt; } .html-artifact-static .artifact-image { max-height: 145mm; object-fit: contain; } }",
    "</style>", "</head>", "<body>",
    '<main class="standalone-page html-artifact-page">',
    '<header class="standalone-topbar"><a class="standalone-back" href="' + escapeAttribute(returnHref) + '">← ' +
      escapeHtml(copy.backTo) + " " + escapeHtml(sourceTitle) + '</a><div class="standalone-identity"><img src="' +
      escapeAttribute(logoDataUrl) + '" alt="' + escapeAttribute(config.brand.logoAlt) + '">' +
      escapeHtml(config.brand.name || config.siteTitle) + "</div></header>",
    '<section class="standalone-intro"><p class="eyebrow">' + escapeHtml(diagramKindLabel(diagram.kind)) +
      ' · AUTHORED HTML</p><h1>' + escapeHtml(diagram.title) + '</h1><p class="lede">' +
      escapeHtml(diagram.description) + "</p></section>",
    '<section class="html-artifact" data-html-artifact><div class="diagram-actions"><button type="button" data-copy-html>' +
      escapeHtml(copy.copyHtml) + "</button>" + svgAction +
      '<button type="button" data-print>' + escapeHtml(copy.savePdf) + "</button>" +
      '<span class="action-status" data-action-status role="status" aria-live="polite"></span></div>' +
      '<script type="application/json" data-artifact-html>' + scriptSafeJson(diagram._html) + "</script>" +
      (diagram._svg ? '<script type="application/json" data-artifact-svg>' + scriptSafeJson(diagram._svg) + "</script>" : "") +
      '<div class="html-artifact-stage">' + htmlArtifactFrame(diagram, { eager: true }) + "</div>" +
      htmlArtifactSummary(diagram, copy.semanticReading) + staticPrint + "</section>",
    "</main>",
    "<script>window.__SEARCH_INDEX__ = []; window.__AURELIUS_MESSAGES__ = " + scriptSafeJson(copy) + ";</script>",
    "<script>" + siteJs + "</script>",
    "</body></html>",
  ].join("\n");
}

function renderCanvasFigure(diagram, colors, options = {}) {
  const config = options.config || { language: "pt-BR" };
  const copy = messages(config);
  const className =
    "canvas-shell" + (options.standalone ? " canvas-shell--standalone" : "");
  const openLink = "";
  const printAction = options.standalone
    ? '<button type="button" data-print>' + escapeHtml(copy.savePdf) + "</button>"
    : "";

  return [
    '<section class="' +
      className +
      '" data-canvas-shell aria-label="' + escapeAttribute(copy.interactiveCanvas) + '">',
    '<div class="canvas-toolbar">',
    "<p>" + escapeHtml(copy.canvasSource) + "</p>",
    '<div class="canvas-controls" aria-label="' + escapeAttribute(copy.canvasControls) + '">',
    '<button type="button" data-canvas-control="out" aria-label="' + escapeAttribute(copy.zoomOut) + '">−</button>',
    '<output class="canvas-zoom" data-canvas-zoom aria-label="' + escapeAttribute(copy.zoomLevel) + '" aria-live="polite">100%</output>',
    '<button type="button" data-canvas-control="in" aria-label="' + escapeAttribute(copy.zoomIn) + '">+</button>',
    '<button type="button" data-canvas-control="reset">' + escapeHtml(copy.reset) + '</button>',
    '<button type="button" data-canvas-control="full" aria-pressed="false">' + escapeHtml(copy.fullscreen) + '</button>',
    printAction,
    openLink,
    "</div>",
    "</div>",
    '<div class="canvas-scroll">',
    renderCanvasSvg(diagram, colors, config),
    "</div>",
    '<div class="canvas-detail" aria-live="polite">',
    '<p class="eyebrow">' + escapeHtml(copy.detail) + '</p>',
    '<div><h3 data-canvas-detail-title>' + escapeHtml(copy.selectPhase) + '</h3><p data-canvas-detail-summary>' + escapeHtml(copy.selectPhaseHelp) + '</p></div>',
    "</div>",
    "</section>",
  ].join("");
}

function renderStandaloneCanvas(
  diagram,
  colors,
  siteCss,
  siteJs,
  logoDataUrl,
  returnHref,
  sourceTitle,
  config,
) {
  const copy = messages(config);
  return [
    "<!DOCTYPE html>",
    '<html lang="' + escapeAttribute(config.language) + '">',
    "<head>",
    '<meta charset="UTF-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
    "<title>" + escapeHtml(diagram.title) + "</title>",
    '<link href="https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&family=Geist:wght@400;500;600&family=Inter:wght@400;500;600;700&family=Geist+Mono:wght@400;500;600&display=swap" rel="stylesheet">',
    "<style>",
    renderRootVariables(colors),
    siteCss,
    "@media print { @page { size: A4 landscape; margin: 12mm; } .standalone-page { height: auto; max-width: none; padding: 0; } .standalone-topbar, .canvas-toolbar, .canvas-detail { display: none !important; } .canvas-scroll svg { max-height: 175mm; } }",
    "</style>",
    "</head>",
    '<body class="canvas-standalone">',
    '<main class="standalone-page">',
    '<header class="standalone-topbar">',
    '<a class="standalone-back" href="' +
      escapeAttribute(returnHref) +
      '">← ' + escapeHtml(copy.backTo) + " " +
      escapeHtml(sourceTitle) +
      "</a>",
    '<div class="standalone-identity"><img src="' +
      escapeAttribute(logoDataUrl) +
      '" alt="' +
      escapeAttribute(config.brand.logoAlt) +
      '">' +
      escapeHtml(config.brand.name || config.siteTitle) +
      "</div>",
    "</header>",
    '<section class="standalone-intro"><p class="eyebrow">' + escapeHtml(copy.canvasMap) + '</p>',
    "<h1>" + escapeHtml(diagram.title) + "</h1>",
    '<p class="lede">' + escapeHtml(diagram.description) + "</p></section>",
    renderCanvasFigure(diagram, colors, { standalone: true, config }),
    "</main>",
    "<script>window.__SEARCH_INDEX__ = []; window.__AURELIUS_MESSAGES__ = " + scriptSafeJson(copy) + ";</script>",
    "<script>" + siteJs + "</script>",
    "</body>",
    "</html>",
  ].join("\n");
}

function contentHref(href, document) {
  const value = String(href).trim();
  if (/^asset:/i.test(value)) {
    return outputHref(
      document.id,
      path.posix.join("assets", safeAssetPath(value)),
    );
  }
  if (
    /^(?:https?:|mailto:|tel:)/i.test(value) ||
    value.startsWith("#") ||
    value.startsWith("/") ||
    /^(?:\.\.?\/)*[a-z0-9_@][^:\s]*$/i.test(value)
  ) {
    return value;
  }
  return null;
}

function linkAttributes(href) {
  return /^https?:\/\//i.test(href)
    ? ' target="_blank" rel="noopener noreferrer"'
    : "";
}

function renderInline(text, document, documentMap) {
  let result = escapeHtml(text);
  result = result.replace(/\{\{ref:([^}]+)\}\}/g, (match, expr) => {
    const resolved = resolveLiveRef(expr, documentMap, { format: "html", fromDocId: document.id, pageHref });
    return resolved || match;
  });
  result = result.replace(
    /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g,
    (_, targetWithAnchor, label) => {
      const [target, anchor] = targetWithAnchor.split("#", 2);
      const match = [...documentMap.values()].find(
        (item) =>
          (target === "" && item.id === document.id) ||
          item.title === target ||
          item.id === target,
      );
      if (!match) return escapeHtml(label || targetWithAnchor);
      return (
        '<a href="' +
        escapeAttribute(
          pageHref(document.id, match.id) +
            (anchor ? "#" + slugify(anchor) : ""),
        ) +
        '">' +
        escapeHtml(label || match.title) +
        "</a>"
      );
    },
  );
  result = result.replace(
    /!\[([^\]]*)\]\(([^\s)]+)(?:\s+&quot;([^)]*)&quot;)?\)/g,
    (_, alt, href, title) => {
      const safeHref = contentHref(href, document);
      if (!safeHref) return escapeHtml(alt);
      return (
        '<img src="' +
        escapeAttribute(safeHref) +
        '" alt="' +
        escapeAttribute(alt) +
        '" loading="lazy" decoding="async"' +
        (title ? ' title="' + escapeAttribute(title) + '"' : "") +
        ">"
      );
    },
  );
  result = result.replace(
    /\[([^\]]+)\]\(([^\s)]+)(?:\s+&quot;[^)]*&quot;)?\)/g,
    (_, label, href) => {
      const docReference = href.match(/^doc:([a-z0-9-]+)(?:#(.+))?$/i);
      if (!docReference) {
        const safeHref = contentHref(href, document);
        if (!safeHref) return label;
        return (
          '<a href="' +
          escapeAttribute(safeHref) +
          '"' +
          linkAttributes(safeHref) +
          ">" +
          label +
          "</a>"
        );
      }
      const target = documentMap.get(docReference[1]);
      if (!target) return escapeHtml(label);
      return (
        '<a href="' +
        escapeAttribute(
          pageHref(document.id, target.id) +
            (docReference[2] ? "#" + slugify(docReference[2]) : ""),
        ) +
        '">' +
        label +
        "</a>"
      );
    },
  );
  result = result.replace(/`([^`]+)`/g, "<code>$1</code>");
  result = result.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  result = result.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  result = result.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  return result;
}

function renderCodeBlock(language, code, config) {
  const copy = messages(config);
  const english = String(config?.language || "").toLowerCase().startsWith("en");
  const label = language
    ? language === "mermaid"
      ? english ? "MERMAID · PRESERVED TECHNICAL SOURCE" : "MERMAID · FONTE TÉCNICA PRESERVADA"
      : language.toLocaleUpperCase("pt-BR")
    : english ? "CODE" : "CÓDIGO";
  return [
    '<figure class="code-figure">',
    '<figcaption><span class="eyebrow">' +
      escapeHtml(label) +
      '</span><span class="diagram-actions"><button class="copy-code" type="button" data-copy-code>' + escapeHtml(copy.copyMarkdown.replace("Markdown", "").trim() || "Copy") + '</button><span class="action-status" data-action-status role="status" aria-live="polite"></span></span></figcaption>',
    '<pre><code class="language-' +
      escapeAttribute(language || "plain") +
      '">' +
      escapeHtml(code) +
      "</code></pre>",
    "</figure>",
  ].join("");
}

function renderTableRow(cells, document, context, tag) {
  return (
    "<tr>" +
    cells
      .map(
        (cell) =>
          "<" +
          tag +
          ">" +
          renderInline(cell.trim(), document, context.documentMap) +
          "</" +
          tag + ">",
      )
      .join("") +
    "</tr>"
  );
}

function tableCells(line) {
  return line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|");
}

function isTableSeparator(line) {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(
    line,
  );
}

function renderMarkdown(document, context) {
  const lines = stripAudienceBlocks(document.body, "human").split(/\r?\n/);
  const result = [];
  let paragraph = [];
  let listTag = null;
  let code = null;
  const nextHeadingSlug = createHeadingSlugger();

  const closeParagraph = () => {
    if (!paragraph.length) return;
    result.push(
      "<p>" +
        renderInline(paragraph.join(" "), document, context.documentMap) +
        "</p>",
    );
    paragraph = [];
  };

  const closeList = () => {
    if (!listTag) return;
    result.push("</" + listTag + ">");
    listTag = null;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const fence = line.match(/^```([^\s]*)\s*$/);
    if (code) {
      if (fence) {
        result.push(renderCodeBlock(code.language, code.lines.join("\n"), context.config));
        code = null;
      } else {
        code.lines.push(line);
      }
      continue;
    }

    if (fence) {
      closeParagraph();
      closeList();
      code = { language: fence[1], lines: [] };
      continue;
    }

    if (line.trim() === "{{renderer-gallery}}") {
      closeParagraph();
      closeList();
      result.push(renderRendererGallery());
      continue;
    }

    const viewToken = line.trim().match(/^\{\{view:([^}]+)\}\}$/);
    if (viewToken) {
      closeParagraph();
      closeList();
      const view = context.viewMap?.get(viewToken[1].trim());
      if (view) {
        const rows = evaluateView(view, [...context.documentMap.values()]);
        result.push(renderViewHtml(view, rows, document.id, pageHref));
      }
      continue;
    }

    const token = line.trim().match(/^\{\{(diagram|canvas):([^}]+)\}\}$/);
    if (token) {
      closeParagraph();
      closeList();
      const diagram = context.diagramMap.get(token[2]);
      if (!diagram)
        throw new Error("Token aponta para diagrama ausente: " + token[2]);
      result.push(
        token[1] === "diagram"
          ? renderArchitectureFigure(document, diagram, context.colors, context.config)
          : renderCanvasFigure(diagram, context.colors, {
              config: context.config,
              openHref: outputHref(
                document.id,
                path.posix.join("diagrams", diagram.id + ".html"),
              ),
            }),
      );
      continue;
    }

    if (line.includes("|") && isTableSeparator(lines[index + 1] || "")) {
      closeParagraph();
      closeList();
      const header = tableCells(line);
      const rows = [];
      index += 2;
      while (
        index < lines.length &&
        lines[index].trim() &&
        lines[index].includes("|")
      ) {
        rows.push(tableCells(lines[index]));
        index += 1;
      }
      index -= 1;
      result.push(
        '<div class="table-scroll"><table><thead>' +
          renderTableRow(header, document, context, "th") +
          "</thead><tbody>" +
          rows
            .map((row) => renderTableRow(row, document, context, "td"))
            .join("") +
          "</tbody></table></div>",
      );
      continue;
    }

    const callout = line.match(/^>\s*\[!([\w-]+)\]\s*(.*)$/i);
    if (callout) {
      closeParagraph();
      closeList();
      const content = [];
      index += 1;
      while (index < lines.length && /^>\s?/.test(lines[index])) {
        content.push(lines[index].replace(/^>\s?/, ""));
        index += 1;
      }
      index -= 1;
      result.push(
        '<aside class="callout" data-callout="' +
          escapeAttribute(callout[1].toLocaleLowerCase("pt-BR")) +
          '"><p class="eyebrow">' +
          escapeHtml(callout[2] || callout[1]) +
          "</p><p>" +
          renderInline(content.join(" "), document, context.documentMap) +
          "</p></aside>",
      );
      continue;
    }

    const quote = line.match(/^>\s?(.*)$/);
    if (quote) {
      closeParagraph();
      closeList();
      result.push(
        "<blockquote><p>" +
          renderInline(quote[1], document, context.documentMap) +
          "</p></blockquote>",
      );
      continue;
    }

    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      closeParagraph();
      closeList();
      const level = heading[1].length;
      const { text: headingText, explicitId } = parseHeadingTextAndId(heading[2]);
      const id = explicitId || nextHeadingSlug(plainHeading(headingText));
      const anchorLink = level >= 2
        ? ' <a class="heading-anchor" href="#' + escapeAttribute(id) + '" aria-label="' + escapeAttribute(messages(context.config).headingLink) + '">#</a>'
        : "";
      result.push(
        "<h" +
          level +
          ' id="' +
          escapeAttribute(id) +
          '">' +
          renderInline(headingText, document, context.documentMap) +
          anchorLink +
          "</h" +
          level +
          ">",
      );
      continue;
    }

    const item = line.match(/^[-*]\s+(.+)$/);
    const orderedItem = line.match(/^\d+\.\s+(.+)$/);
    const listItem = item || orderedItem;
    if (listItem) {
      closeParagraph();
      const tag = orderedItem ? "ol" : "ul";
      if (listTag && listTag !== tag) closeList();
      if (!listTag) {
        result.push("<" + tag + ">");
        listTag = tag;
      }
      const task = listItem[1].match(/^\[([ xX])\]\s+(.+)$/);
      result.push(
        '<li' +
          (task ? ' class="task-item"' : "") +
          ">" +
          (task
            ? '<span class="task-box" aria-hidden="true">' +
              (task[1].toLocaleLowerCase("pt-BR") === "x" ? "✓" : "") +
              "</span>" +
              renderInline(task[2], document, context.documentMap)
            : renderInline(listItem[1], document, context.documentMap)) +
          "</li>",
      );
      continue;
    }

    if (/^---+\s*$/.test(line)) {
      closeParagraph();
      closeList();
      result.push("<hr>");
      continue;
    }

    if (!line.trim()) {
      closeParagraph();
      closeList();
      continue;
    }

    paragraph.push(line.trim());
  }

  if (code) result.push(renderCodeBlock(code.language, code.lines.join("\n"), context.config));
  closeParagraph();
  closeList();
  return result.join("\n");
}

function renderMetadata(document, context) {
  const copy = messages(context.config);
  const refs = document.sourceRefs
    .map((reference) =>
      /^https?:\/\//i.test(reference)
        ? '<a href="' +
          escapeAttribute(reference) +
          '" target="_blank" rel="noopener noreferrer">' +
          escapeHtml(reference) +
          "</a>"
        : "<code>" + escapeHtml(reference) + "</code>",
    )
    .join("<br>");
  const related = document.related
    .map((id) => {
      const relatedDocument = context.documentMap.get(id);
      return relatedDocument
        ? '<a href="' +
            escapeAttribute(pageHref(document.id, id)) +
            '">' +
            escapeHtml(relatedDocument.title) +
            "</a>"
        : "<code>" + escapeHtml(id) + "</code>";
    })
    .join("<br>");
  const tags = document.tags
    .map((tag) => '<span class="tag">' + escapeHtml(tag) + "</span>")
    .join(" ");
  const authors = document.authors.map(escapeHtml).join(", ");
  const empty = '<span class="meta-empty">—</span>';

  return [
    '<section class="meta-panel" aria-label="' + escapeAttribute(copy.metadata) + '">',
    '<details class="meta-details">',
    "<summary>" + escapeHtml(copy.noteContract) + "</summary>",
    "<dl>",
    "<dt>" + escapeHtml(copy.metadataId) + "</dt><dd><code>" + escapeHtml(document.id) + "</code></dd>",
    "<dt>" + escapeHtml(copy.status) + "</dt><dd>" + escapeHtml(document.status) + "</dd>",
    "<dt>" + escapeHtml(copy.visibility) + "</dt><dd>" + escapeHtml(document.visibility) + "</dd>",
    document.updated
      ? "<dt>" + escapeHtml(copy.updated) + "</dt><dd><time datetime=\"" +
        escapeAttribute(document.updated) +
        '\">' +
        escapeHtml(document.updated) +
        "</time></dd>"
      : "",
    "<dt>" + escapeHtml(copy.tags) + "</dt><dd>" + (tags || empty) + "</dd>",
    "<dt>" + escapeHtml(copy.authors) + "</dt><dd>" + (authors || empty) + "</dd>",
    "<dt>" + escapeHtml(copy.relations) + "</dt><dd>" + (related || empty) + "</dd>",
    "<dt>" + escapeHtml(copy.sources) + "</dt><dd>" + (refs || empty) + "</dd>",
    "</dl>",
    "</details>",
    "</section>",
  ].join("");
}

function renderTableOfContents(document, config) {
  const copy = messages(config);
  if (!document.sections.length) return "";
  return [
    '<nav class="toc" aria-label="' + escapeAttribute(copy.onThisPage) + '">',
    "<h2>" + escapeHtml(copy.onThisPage) + "</h2>",
    ...document.sections.map(
      (section) =>
        '<a class="toc-level-' +
        section.level +
        '" href="#' +
        escapeAttribute(section.id) +
        '">' +
        escapeHtml(section.title) +
        "</a>",
    ),
    "</nav>",
  ].join("");
}

function renderMachineLinks(document, config) {
  const copy = messages(config);
  return [
    '<section class="machine-links" aria-label="' + escapeAttribute(copy.pageFormats) + '">',
    "<h2>" + escapeHtml(copy.otherFormats) + "</h2>",
    '<a href="' +
      escapeAttribute(
        outputHref(
          document.id,
          path.posix.join("markdown", document.id + ".md"),
        ),
      ) +
      '">Markdown</a>',
    '<a href="' +
      escapeAttribute(
        outputHref(
          document.id,
          path.posix.join("api", "documents", document.id + ".json"),
        ),
      ) +
      '">' + escapeHtml(copy.apiJson) + '</a>',
    "</section>",
  ].join("");
}

function renderDocumentSidebar(document, context) {
  const copy = messages(context.config);
  return [
    '<aside class="document-sidebar">',
    renderTableOfContents(document, context.config),
    renderMetadata(document, context),
    renderMachineLinks(document, context.config),
    '<a class="back-to-top" href="#top">' + escapeHtml(copy.backToTop) + "</a>",
    "</aside>",
  ].join("");
}

function renderArticleActions(document, config) {
  const copy = messages(config);
  return [
    '<div class="article-actions" aria-label="' + escapeAttribute(copy.documentActions) + '">',
    '<button type="button" data-copy-markdown>' + escapeHtml(copy.copyMarkdown) + '</button>',
    '<button type="button" data-print>' + escapeHtml(copy.savePdf) + '</button>',
    '<button type="button" data-copy-link>' + escapeHtml(copy.copyLink) + '</button>',
    '<span class="action-status" data-action-status role="status" aria-live="polite"></span>',
    "</div>",
  ].join("");
}

function replaceTokensOutsideCode(markdown, replace) {
  let fenced = false;
  return String(markdown).split(/(\r?\n)/).map((part) => {
    if (/^```/.test(part.trim())) {
      fenced = !fenced;
      return part;
    }
    return fenced ? part : replace(part);
  }).join("");
}

function markdownForCopy(document, context) {
  const copy = messages(context.config);
  const body = stripAudienceBlocks(document.body || "", "agent").trim();
  const hasH1 = /^#\s+/.test(body);
  const header = [];
  if (!hasH1 && document.title) header.push("# " + document.title);
  if (!hasH1 && document.description && !body.includes(document.description)) {
    header.push("", "> " + document.description);
  }
  const agentMeta = [];
  if (context.config.i18n || document.locale) {
    agentMeta.push("locale=" + (document.locale || context.config.language));
  }
  if (context.versionNavigation?.current?.id) {
    agentMeta.push("version=" + context.versionNavigation.current.id);
  }
  if (agentMeta.length) {
    agentMeta.push("canonical=" + (document.fallback ? (document.fallbackFrom || context.config.i18n?.defaultLocale) + "/" : "") + path.posix.join("markdown", document.id + ".md"));
  }
  const metaLine = agentMeta.length ? "<!-- aurelius: " + agentMeta.join("; ") + " -->\n\n" : "";
  const source = metaLine + (header.length
    ? header.join("\n") + (body ? "\n\n" + body : "")
    : body);
  return replaceTokensOutsideCode(source, (line) => {
    if (line.trim() === "{{renderer-gallery}}") return rendererGalleryMarkdown();
    const viewToken = line.trim().match(/^\{\{view:([^}]+)\}\}$/);
    if (viewToken) {
      const view = context.viewMap?.get(viewToken[1].trim());
      if (!view) return line;
      const rows = evaluateView(view, [...context.documentMap.values()]);
      return renderViewMarkdown(view, rows);
    }
    line = line.replace(/\{\{ref:([^}]+)\}\}/g, (match, expr) => {
      const resolved = resolveLiveRef(expr, context.documentMap, { format: "markdown" });
      return resolved || match;
    });
    const token = line.trim().match(/^\{\{(diagram|canvas):([^}]+)}}$/);
    if (!token) return line;
    const kind = token[1];
    const rawId = token[2];
    const id = String(rawId).trim();
    const diagram = context.diagramMap.get(id);
    if (!diagram) return line;
    const english = String(context.config.language || "").toLowerCase().startsWith("en");
    return projectDiagramMarkdown(diagram, kind, copy, {
      english,
      mermaidSourceLabel: diagram._mermaid ? mermaidSourceLabel(diagram, context.config) : "",
    });
  });
}

function documentOrder(documents, config) {
  const byId = new Map(documents.map((document) => [document.id, document]));
  const ids = [
    ...config.navigation.sections.flatMap((section) => navigationItemIds(section.items)),
    ...config.navigation.primary,
  ];
  const ordered = [...new Set(ids)].map((id) => byId.get(id)).filter(Boolean);
  for (const document of documents) {
    if (!ordered.includes(document)) ordered.push(document);
  }
  return ordered;
}

function renderPager(document, documents, config) {
  const copy = messages(config);
  const ordered = documentOrder(documents, config);
  const index = ordered.findIndex((item) => item.id === document.id);
  const previous = ordered[index - 1];
  const next = ordered[index + 1];
  if (!previous && !next) return "";
  const item = (target, direction) =>
    target
      ? '<a class="pager-' +
        direction +
        '" href="' +
        escapeAttribute(pageHref(document.id, target.id)) +
        '"><span>' +
        (direction === "previous" ? copy.previous : copy.next) +
        "</span><strong>" +
        escapeHtml(target.title) +
        "</strong></a>"
      : "<span></span>";
  return (
    '<nav class="pager" aria-label="' + escapeAttribute(copy.pager) + '">' +
    item(previous, "previous") +
    item(next, "next") +
    "</nav>"
  );
}

function renderAgentCards(fromDocument, config) {
  const copy = messages(config);
  const apiBase = outputHref(fromDocument.id, "api");
  return [
    '<div class="api-grid">',
    '<section class="api-card"><p class="eyebrow">' + escapeHtml(copy.apiReading) + "</p><h3>" + escapeHtml(copy.documentById) + "</h3><p>" + escapeHtml(copy.htmlEditorialLayer) + "</p><code>" +
      escapeHtml(apiBase + "/documents/{id}.json") +
      "</code></section>",
    '<section class="api-card"><p class="eyebrow">' + escapeHtml(copy.indexAndGraph) + "</p><h3>" + escapeHtml(copy.predictableDiscovery) + "</h3><p>" + escapeHtml(copy.agentDiscovery) + "</p><code>" +
      escapeHtml(apiBase + "/index.json") +
      "<br>" +
      escapeHtml(apiBase + "/graph.json") +
      "</code></section>",
    "</div>",
  ].join("");
}

function renderVersionSwitcher(currentDocument, versionNavigation) {
  if (!versionNavigation?.versions?.length) return "";
  const currentOutput = path.posix.join(
    versionNavigation.current.path || ".",
    documentOutputPath(currentDocument),
  );
  const options = versionNavigation.versions.map((version) => {
    const versionDocIds = versionNavigation.docIdsByVersion?.[version.id] || [];
    const hasSamePage = versionDocIds.includes(currentDocument.id);
    const targetOutput = path.posix.join(
      version.path || ".",
      hasSamePage ? documentOutputPath(currentDocument) : "index.html",
    );
    const current = version.id === versionNavigation.current.id;
    return '<a href="' + escapeAttribute(relativeOutputHref(currentOutput, targetOutput)) + '"' +
      (current ? ' aria-current="page"' : "") + ">" + escapeHtml(version.label) + "</a>";
  }).join("");
  const currentLabel = escapeHtml(versionNavigation.current.label);
  return '<details class="version-switcher"><summary><span>' +
    (versionNavigation.language?.startsWith("pt") ? "Versão" : "Version") +
    '</span><strong>' + currentLabel + '</strong></summary><div class="version-options">' + options + "</div></details>";
}

function renderVersionNotice(currentDocument, config, versionNavigation) {
  if (!versionNavigation?.latestId || versionNavigation.current.id === versionNavigation.latestId) {
    return "";
  }
  const copy = messages(config);
  const latestVersion = versionNavigation.versions.find((v) => v.id === versionNavigation.latestId);
  if (!latestVersion) return "";
  const latestLabel = versionNavigation.latestLabel || latestVersion.label;
  const currentLabel = versionNavigation.current.label;
  const latestDocIds = versionNavigation.docIdsByVersion?.[latestVersion.id] || [];
  const hasSamePage = latestDocIds.includes(currentDocument.id);
  const currentOutput = path.posix.join(
    versionNavigation.current.path || ".",
    documentOutputPath(currentDocument),
  );
  const targetOutput = path.posix.join(
    latestVersion.path || ".",
    hasSamePage ? documentOutputPath(currentDocument) : "index.html",
  );
  const href = relativeOutputHref(currentOutput, targetOutput);
  const noticeText = copy.oldVersionNotice
    .replaceAll("{current}", currentLabel)
    .replaceAll("{latest}", latestLabel);
  const linkText = (hasSamePage ? copy.oldVersionSamePage : copy.oldVersionFallback)
    .replaceAll("{latest}", latestLabel);
  return '<p class="notice version-notice" role="status">' +
    escapeHtml(noticeText) + ' <a href="' + escapeAttribute(href) + '">' + escapeHtml(linkText) + "</a></p>";
}

function renderLocaleSwitcher(currentDocument, config, bilingualData) {
  if (!config.i18n?.locales?.length) return "";
  const copy = messages(config);
  const currentLocale = currentDocument.locale || config.language;
  const docOut = documentOutputPath(currentDocument);
  const currentFullOut = path.posix.join(currentLocale, docOut);
  const options = config.i18n.locales.map((locale) => {
    const label = config.i18n.labels?.[locale] || locale;
    const isCurrent = locale === currentLocale;
    const targetDocs = bilingualData?.effectiveByLocale?.get(locale) || [];
    const targetDoc = targetDocs.find((item) => item.id === currentDocument.id);
    const targetFullOut = path.posix.join(locale, docOut);
    const href = relativeOutputHref(currentFullOut, targetFullOut);
    const isFallback = Boolean(targetDoc?.fallback);
    return '<a href="' + escapeAttribute(href) + '"' +
      (isCurrent ? ' aria-current="page"' : "") +
      ' hreflang="' + escapeAttribute(locale) + '">' +
      escapeHtml(label) +
      (isFallback ? ' <span class="nav-fallback-badge">' + escapeHtml(copy.untranslatedBadge) + '</span>' : "") +
      "</a>";
  }).join("");
  const currentLabel = escapeHtml(config.i18n.labels?.[currentLocale] || currentLocale);
  return '<details class="version-switcher locale-switcher"><summary><span>' +
    escapeHtml(copy.languageSwitcher) +
    '</span><strong>' + currentLabel + '</strong></summary><div class="version-options">' + options + "</div></details>";
}

function renderHreflangLinks(currentDocument, config, bilingualData) {
  if (!config.i18n?.locales?.length) return "";
  const currentLocale = currentDocument.locale || config.language;
  const defaultLocale = config.i18n.defaultLocale;
  const docOut = documentOutputPath(currentDocument);
  const currentFullOut = path.posix.join(currentLocale, docOut);
  const links = [];
  const canonicalHref = currentDocument.fallback
    ? relativeOutputHref(currentFullOut, path.posix.join(defaultLocale, docOut))
    : relativeOutputHref(currentFullOut, currentFullOut);
  links.push('<link rel="canonical" href="' + escapeAttribute(canonicalHref) + '">');
  for (const locale of config.i18n.locales) {
    const targetDocs = bilingualData?.effectiveByLocale?.get(locale) || [];
    const targetDoc = targetDocs.find((item) => item.id === currentDocument.id);
    if (!targetDoc) continue;
    const href = relativeOutputHref(currentFullOut, path.posix.join(locale, docOut));
    links.push('<link rel="alternate" hreflang="' + escapeAttribute(locale) + '" href="' + escapeAttribute(href) + '">');
  }
  const defaultHref = relativeOutputHref(currentFullOut, path.posix.join(defaultLocale, docOut));
  links.push('<link rel="alternate" hreflang="x-default" href="' + escapeAttribute(defaultHref) + '">');
  return links.join("\n");
}

function renderNavigation(currentDocument, documents, config, logoDataUrl, versionNavigation, bilingualData = null) {
  const copy = messages(config);
  const byId = new Map(documents.map((document) => [document.id, document]));
  const repositoryUrl = config.repository?.url || "";
  const repositoryLabel = escapeHtml(copy.repository);
  const repositoryLink = repositoryUrl
    ? '<a class="repo-link" href="' + escapeAttribute(repositoryUrl) + '" target="_blank" rel="noopener noreferrer" aria-label="' + escapeAttribute(copy.repository) + '" title="' + escapeAttribute(copy.repository) + '"><svg viewBox="0 0 78 78" aria-hidden="true" focusable="false"><path fill="#f03c2e" transform="translate(10 10) rotate(-45 29 29)" d="M5,58c-2.76142,0 -5,-2.23858 -5,-5v-48c0,-2.76142 2.23858,-5 5,-5h33v12.54404c-2.06553,0.94801 -3.5,3.03446 -3.5,5.45596c0,0.73514 0.13221,1.43941 0.37415,2.09031l-15.28384,15.28384c-0.6509,-0.24194 -1.35517,-0.37415 -2.09031,-0.37415c-3.31371,0 -6,2.68629 -6,6c0,3.31371 2.68629,6 6,6c3.31371,0 6,-2.68629 6,-6c0,-0.73514 -0.13221,-1.43941 -0.37415,-2.09031l14.87415,-14.87415l0,11.50851c-2.06553,0.94801 -3.5,3.03446 -3.5,5.45596c0,3.31371 2.68629,6 6,6c3.31371,0 6,-2.68629 6,-6c0,-2.42149 -1.43447,-4.50795 -3.5,-5.45596l0,-12.08808c2.06553,-0.94801 3.5,-3.03446 3.5,-5.45596c0,-2.42149 -1.43447,-4.50795 -3.5,-5.45596l0,-12.54404h10c2.76142,0 5,2.23858 5,5v48c0,2.76142 -2.23858,5 -5,5z"></path></svg></a>'
    : "";
  const visibleRepositoryLink = repositoryLink.replace("</svg></a>", "<span>" + repositoryLabel + "</span></a>");
  const navigationLabel = (document) => {
    const title = document.id === "home" ? copy.home : document.title;
    const prefix = typeof config.navigation?.labelPrefix === "string" ? config.navigation.labelPrefix : "";
    return prefix && title.startsWith(prefix) ? title.slice(prefix.length).trimStart() : title;
  };
  const links = config.navigation.primary
    .map((id) => byId.get(id))
    .filter(Boolean)
    .map((document) => {
      const current =
        document.id === currentDocument.id ? ' aria-current="page"' : "";
      return (
        '<a href="' +
        escapeAttribute(pageHref(currentDocument.id, document.id)) +
        '"' +
        (document.description ? ' title="' + escapeAttribute(document.description) + '"' : "") +
        current +
        ">" +
        escapeHtml(navigationLabel(document)) +
        "</a>"
      );
    })
    .join("");

  return [
    '<header class="masthead">',
    '<a class="brand" href="' +
      escapeAttribute(pageHref(currentDocument.id, "home")) +
      '"><img class="brand-logo" src="' +
      escapeAttribute(logoDataUrl) +
      '" alt="' +
      escapeAttribute(config.brand.logoAlt) +
      '">' +
      (config.brand.title === ""
        ? ""
        : '<span class="brand-title">' + escapeHtml(config.brand.title || "Documentation") + "</span>") +
      '<span class="brand-kicker">' +
      escapeHtml(config.brand.kicker || config.framework?.name || "aurelius") +
      "</span></a>",
    '<nav class="nav" aria-label="' + escapeAttribute(copy.primaryNavigation) + '">' + links + "</nav>",
    '<div class="masthead-tools">',
    '<button type="button" class="theme-toggle" data-theme-toggle aria-label="' + escapeAttribute(copy.toggleTheme) + '" title="' + escapeAttribute(copy.toggleTheme) + '" aria-pressed="false">' +
      '<svg class="theme-icon-sun" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>' +
      '<svg class="theme-icon-moon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>' +
      "</button>",
    visibleRepositoryLink,
    "</div>",
    "</header>",
  ].join("");
}

function statusGroup(status) {
  const normalized = String(status || "").trim().toLowerCase();
  if ([
    "draft", "planned", "proposed", "rfc", "in-progress", "wip",
    "planejado", "planejamento", "rascunho", "proposta", "em-andamento",
  ].includes(normalized)) {
    return "planning";
  }
  if ([
    "deprecated", "superseded", "archived", "legacy",
    "depreciado", "arquivado", "legado",
  ].includes(normalized)) {
    return "legacy";
  }
  return "implemented";
}

function renderFooterRight(config, copy) {
  const base = String(config.footer?.right || copy.sourceForReaders || "").trim();
  const fwName = String(config.framework?.name || "Aurelius").trim();
  const fwVersion = config.framework?.version ? "v" + String(config.framework.version).trim() : "";
  const escapedName = fwName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (fwVersion && new RegExp("\\b" + escapedName + "\\s+v?" + fwVersion.replace(/^v/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "i").test(base)) {
    return escapeHtml(base);
  }
  if (fwVersion && new RegExp("\\b" + escapedName + "\\b", "i").test(base)) {
    return escapeHtml(base.replace(new RegExp("\\b" + escapedName + "\\b", "i"), fwName + " " + fwVersion));
  }
  const badge = '<span class="aurelius-version">' + escapeHtml(fwName + (fwVersion ? " " + fwVersion : "")) + "</span>";
  return base ? escapeHtml(base) + " · " + badge : badge;
}

function renderSiteSidebar(currentDocument, documents, config, versionNavigation = null, bilingualData = null) {
  const copy = messages(config);
  const byId = new Map(documents.map((document) => [document.id, document]));
  const navigationLabel = (document) => {
    const prefix = typeof config.navigation?.labelPrefix === "string" ? config.navigation.labelPrefix : "";
    return prefix && document.title.startsWith(prefix) ? document.title.slice(prefix.length).trimStart() : document.title;
  };
  const containsCurrent = (items) => navigationItemIds(items).includes(currentDocument.id);
  const counts = { implemented: 0, planning: 0, legacy: 0 };
  const countedIds = new Set();
  const renderItems = (items, groupPath) => items.map((item, index) => {
    const itemPath = groupPath + "-" + index;
    if (typeof item === "string") {
      const document = byId.get(item);
      if (!document) return "";
      const group = statusGroup(document.status);
      if (!countedIds.has(document.id)) {
        countedIds.add(document.id);
        counts[group] += 1;
      }
      const fallbackBadge = document.fallback
        ? ' <span class="nav-fallback-badge" title="' +
          escapeAttribute(
            copy.fallbackNotice
              .replace("{locale}", document.locale)
              .replace("{source}", document.fallbackFrom || config.i18n?.defaultLocale || ""),
          ) +
          '">' + escapeHtml(copy.untranslatedBadge) + "</span>"
        : "";
      const statusBadge = group === "planning"
        ? ' <span class="nav-status-badge nav-status-planning">' + escapeHtml(copy.statusPlanningBadge) + "</span>"
        : group === "legacy"
          ? ' <span class="nav-status-badge nav-status-legacy">' + escapeHtml(copy.statusLegacyBadge) + "</span>"
          : "";
      return '<a href="' + escapeAttribute(pageHref(currentDocument.id, document.id)) + '"' +
        ' data-status-group="' + escapeAttribute(group) + '"' +
        (document.description ? ' title="' + escapeAttribute(document.description) + '"' : "") +
        (document.id === currentDocument.id ? ' aria-current="page"' : "") + '>' +
        '<span class="nav-link-label">' + escapeHtml(navigationLabel(document)) + fallbackBadge + "</span>" +
        statusBadge + "</a>";
    }
    const nestedItems = item.items || [];
    const nested = renderItems(nestedItems, itemPath);
    return nested
      ? '<details class="nav-folder" data-nav-group="' + escapeAttribute(itemPath) + '"' +
        (containsCurrent(nestedItems) ? " open" : "") + '><summary>' + escapeHtml(item.label) +
        '</summary><div class="nav-children">' + nested + "</div></details>"
      : "";
  }).join("");
  const sections = config.navigation.sections.map((section, index) => {
    const groupPath = "section-" + index;
    const items = section.items || [];
    const links = renderItems(items, groupPath);
    return links ? '<details class="nav-section" data-nav-group="' + groupPath + '"' +
      (containsCurrent(items) ? " open" : "") + '><summary>' + escapeHtml(section.label) +
      '</summary><div class="nav-children">' + links + "</div></details>" : "";
  }).join("");
  const versionHtml = renderVersionSwitcher(currentDocument, versionNavigation);
  const localeHtml = renderLocaleSwitcher(currentDocument, config, bilingualData);
  const controls = versionHtml || localeHtml
    ? '<div class="sidebar-controls">' + versionHtml + localeHtml + "</div>"
    : "";
  const searchHtml = '<div class="search sidebar-search">' +
    '<svg class="search-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>' +
    '<label class="sr-only" for="site-search">' + escapeHtml(copy.search) + '</label>' +
    '<input id="site-search" data-search-input type="search" autocomplete="off" placeholder="' + escapeAttribute(copy.searchPlaceholder) + '" aria-controls="site-search-results" aria-expanded="false">' +
    '<kbd>⌘ K</kbd>' +
    '<div id="site-search-results" class="search-results" data-search-results role="listbox"></div>' +
    '</div>';
  const statusFilterHtml = counts.planning > 0 && counts.implemented > 0
    ? '<div class="sidebar-status-filter" data-status-filter role="group" aria-label="' + escapeAttribute(copy.statusFilterLabel) + '">' +
      '<button type="button" data-filter-status="all" aria-pressed="true">' + escapeHtml(copy.statusAll) + "</button>" +
      '<button type="button" data-filter-status="implemented" aria-pressed="false">' + escapeHtml(copy.statusImplemented) + " (" + counts.implemented + ")</button>" +
      '<button type="button" data-filter-status="planning" aria-pressed="false">' + escapeHtml(copy.statusPlanning) + " (" + counts.planning + ")</button>" +
      "</div>"
    : "";
  return '<aside class="site-sidebar">' + controls + searchHtml + statusFilterHtml +
    '<details class="site-sidebar-drawer" data-nav-drawer open><summary>' +
    escapeHtml(copy.documentationNavigation) + '</summary><nav aria-label="' + escapeAttribute(copy.documentationNavigation) + '">' + sections + '</nav></details></aside>';
}

function renderBreadcrumb(document, config) {
  const copy = messages(config);
  if (document.id === "home") return "";
  const section = (config.navigation?.sections || []).find((sec) =>
    navigationItemIds(sec.items || []).includes(document.id),
  );
  const parts = [
    '<a href="' + escapeAttribute(pageHref(document.id, "home")) + '">' + escapeHtml(copy.home) + "</a>",
  ];
  if (section?.label) {
    parts.push('<span aria-hidden="true">/</span><span>' + escapeHtml(section.label) + "</span>");
  }
  parts.push('<span aria-hidden="true">/</span><span aria-current="page">' + escapeHtml(document.title) + "</span>");
  return '<nav class="breadcrumb" aria-label="' + escapeAttribute(copy.breadcrumb) + '">' + parts.join("") + "</nav>";
}

function renderHtmlDocument(document, documents, config, context) {
  const copy = messages(config);
  const hasMermaid = [...context.diagramMap.values()].some(
    (diagram) => diagram._mermaid && documentUsesDiagram(document, diagram.id),
  );
  const article = [
    '<main class="page">',
    '<div class="docs-layout">',
    renderSiteSidebar(document, documents, config, context.versionNavigation, context.bilingualData),
    "<article>",
    '<header class="article-header">',
    renderBreadcrumb(document, config),
    '<p class="eyebrow">' +
      escapeHtml(document.type) +
      ' <span class="status-pill status-pill--' + escapeAttribute(statusGroup(document.status)) + '">' +
      escapeHtml(document.status) +
      "</span> · " +
      escapeHtml(
        copy.readingTime.replace(
          "{min}",
          String(
            Math.max(
              1,
              Math.ceil(
                String(document.body || "")
                  .replace(/```[\s\S]*?```/g, " ")
                  .trim()
                  .split(/\s+/)
                  .filter(Boolean).length / 220,
              ),
            ),
          ),
        ),
      ) +
      "</p>",
    "<h1>" + escapeHtml(document.title) + "</h1>",
    '<p class="lede">' + escapeHtml(document.description) + "</p>",
    renderArticleActions(document, config),
    "</header>",
    '<div class="article-grid">',
    '<div class="prose">',
    renderVersionNotice(document, config, context.versionNavigation),
    document.fallback
      ? '<p class="notice fallback-notice" role="status">' +
        escapeHtml(
          copy.fallbackNotice
            .replace("{locale}", document.locale)
            .replace("{source}", document.fallbackFrom || config.i18n?.defaultLocale || ""),
        ) +
        "</p>"
      : "",
    document.id === "home"
      ? '<p class="notice">' + escapeHtml(copy.siteProjection) + '</p>'
      : "",
    renderMarkdown(document, context),
    document.id === "agents" ? renderAgentCards(document, config) : "",
    "</div>",
    renderDocumentSidebar(document, context),
    "</div>",
    renderPager(document, documents, config),
    "</article>",
    "</div>",
    "</main>",
  ].join("");

  const searchIndex = documents.map((item) => {
    const pageAliases = [...(item.aliases || []), ...(item.synonyms || [])];
    const glossaryTerms = [];
    if (config.glossary && typeof config.glossary === "object") {
      const itemNorm = [
        item.title,
        item.description,
        item.tags.join(" "),
        item.sections.map((section) => section.title + " " + section.text).join(" "),
      ].join(" ").toLocaleLowerCase("pt-BR");
      for (const [canonical, synonyms] of Object.entries(config.glossary)) {
        const group = [canonical, ...(Array.isArray(synonyms) ? synonyms : [])];
        if (group.some((term) => itemNorm.includes(String(term).toLocaleLowerCase("pt-BR")))) {
          glossaryTerms.push(...group);
        }
      }
    }
    return {
      id: item.id,
      title: item.title,
      description: item.description,
      type: item.type,
      status: item.status,
      tags: item.tags,
      href: pageHref(document.id, item.id),
      sections: item.sections.map((section) => ({
        id: section.id,
        title: section.title,
        text: section.text,
      })),
      search: [
        item.title,
        item.description,
        item.tags.join(" "),
        pageAliases.join(" "),
        glossaryTerms.join(" "),
        item.sections
          .map((section) => section.title + " " + section.text)
          .join(" "),
        [...context.diagramMap.values()]
          .filter((diagram) => documentUsesDiagram(item, diagram.id))
          .map((diagram) => [diagram.title, diagram.description, diagram.summary || "", JSON.stringify(diagram.data || {})].join(" "))
          .join(" "),
      ]
        .join(" ")
        .toLocaleLowerCase("pt-BR"),
    };
  });

  return [
    "<!DOCTYPE html>",
    '<html lang="' + escapeAttribute(config.language) + '">',
    "<head>",
    '<meta charset="UTF-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
    '<meta name="theme-color" content="' +
      escapeAttribute(config.colors.paper) +
      '">',
    '<meta property="og:type" content="article">',
    '<meta property="og:title" content="' +
      escapeAttribute(document.title) +
      '">',
    '<meta property="og:description" content="' +
      escapeAttribute(document.description) +
      '">',
    '<meta name="description" content="' +
      escapeAttribute(document.description) +
      '">',
    "<title>" +
      escapeHtml(document.title) +
      " · " +
    escapeHtml(config.siteTitle) +
    "</title>",
    renderHreflangLinks(document, config, context.bilingualData),
    '<link rel="icon" href="' + escapeAttribute(context.logoDataUrl) + '">',
    '<link href="https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&family=Geist:wght@400;500;600&family=Inter:wght@400;500;600;700&family=Geist+Mono:wght@400;500;600&display=swap" rel="stylesheet">',
    "<style>",
    renderRootVariables(config.colors),
    awaitReadPlaceholder,
    "</style>",
    "<script>(function(){try{var t=localStorage.getItem('aurelius-theme');if(t==='dark'||t==='light'){document.documentElement.dataset.theme=t;}else if(window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches){document.documentElement.dataset.theme='dark';}}catch(e){}})();</script>",
    "</head>",
    "<body>",
    '<div class="reading-progress" data-reading-progress aria-hidden="true"></div>',
    '<div class="shell" id="top">',
    renderNavigation(document, documents, config, context.logoDataUrl, context.versionNavigation, context.bilingualData),
    article,
    '<footer class="footer"><span>' +
      escapeHtml(config.footer?.left || copy.staticDocumentation) +
      "</span><span>" +
      renderFooterRight(config, copy) +
      "</span></footer>",
    "</div>",
    "<script>window.__SEARCH_INDEX__ = " +
      scriptSafeJson(searchIndex) +
      ";</script>",
    "<script>window.__AURELIUS_MESSAGES__ = " + scriptSafeJson(copy) + ";</script>",
    '<script id="document-markdown" type="application/json">' +
      scriptSafeJson(markdownForCopy(document, context)) +
      "</script>",
    siteJsPlaceholder,
    hasMermaid
      ? mermaidScripts(documentOutputPath(document), config, context.mermaidJs)
      : "",
    "</body>",
    "</html>",
  ].join("\n");
}

function replacePlaceholders(html, siteCss, siteJs) {
  return html
    .replace(awaitReadPlaceholder, siteCss)
    .replace(siteJsPlaceholder, "<script>" + siteJs + "</script>");
}

function renderManifestJson(config, versionNavigation = null) {
  return (
    JSON.stringify(
      {
        apiVersion: 1,
        framework: config.framework || { name: "Aurelius" },
        entrypoints: {
          index: "api/index.json",
          graph: "api/graph.json",
          search: "api/search.json",
          searchIndex: "api/search-index.json",
          tree: "api/tree.json",
          documents: "api/documents/{id}.json",
          diagrams: "api/diagrams/{id}.json",
          humanOverview: "llms.txt",
          fullCorpus: "llms-full.txt",
          markdown: "markdown/{id}.md",
          ...(versionNavigation ? { versions: "api/versions.json" } : {}),
        },
        ...(versionNavigation ? { versioning: { current: versionNavigation.current.id, catalog: "api/versions.json" } } : {}),
        schemas: {
          document: "api/schema/document.schema.json",
          diagram: "api/schema/diagram.schema.json",
        },
        sourceOfTruth: ["content/*.md", "diagrams/*.json", "diagrams/**/*.{mmd,mermaid}", "diagrams/artifacts/*.{html,svg}"],
      },
      null,
      2,
    ) + "\n"
  );
}

function renderAgent404Markdown(config, documents) {
  const english = String(config.language || "").toLowerCase().startsWith("en");
  const lines = [
    english ? "# Page not found (404)" : "# Página não encontrada (404)",
    "",
    english
      ? "The requested document does not exist at this path. Use one of the entry points below to recover:"
      : "O documento solicitado não existe neste caminho. Use um dos pontos de entrada abaixo:",
    "",
    "- [llms.txt](llms.txt)",
    "- [api/manifest.json](api/manifest.json)",
    "- [api/index.json](api/index.json)",
    "- [api/search-index.json](api/search-index.json)",
    "",
    english ? "## Available documents" : "## Documentos disponíveis",
    "",
    ...documents.slice(0, 12).map(
      (doc) => `- [${doc.title}](markdown/${doc.id}.md) — ${doc.description}`,
    ),
    "",
  ];
  return lines.join("\n");
}

function renderLlmsIndex(config, documents, diagrams) {
  const english = String(config.language || "").toLowerCase().startsWith("en");
  const formatDocLine = (document) => {
    const tokens = estimateTokens(document.body || "");
    return "- [" +
      document.title +
      "](./" +
      documentOutputPath(document).replace(/index\.html$/, "") +
      ") (~" + tokens + " tokens) — " +
      document.description +
      " ([Markdown](./markdown/" +
      document.id +
      ".md) · [JSON](./api/documents/" +
      document.id +
      ".json))";
  };
  if (english) return [
    "# " + config.siteTitle, "", "> " + config.siteDescription, "",
    "## Reading for agents", "",
    "- [API manifest](api/manifest.json): entry points and version.",
    "- [Document index](api/index.json): structured discovery.",
    "- [Relationship graph](api/graph.json): how documents connect.",
    "- [Search](api/search.json): titles, tags, and sections.",
    "- [Search index](api/search-index.json): compact inverted index (lowercase, no diacritics). Download it, look up a normalized term, then read the matching section in `api/documents/{id}.json`.",
    "- [Full corpus](llms-full.txt): every document as Markdown (optional).", "",
    "## Documents", "",
    ...documents.map(formatDocLine),
    "", "## Diagrams", "",
    ...diagrams.map((diagram) => "- [" + diagram.title + "](./diagrams/" + diagram.id + ".html) — JSON source: `api/diagrams/" + diagram.id + ".json`."), "",
  ].join("\n");
  return [
    "# " + config.siteTitle,
    "",
    "> " + config.siteDescription,
    "",
    "## Leitura por agentes",
    "",
    "- [Manifesto da API](api/manifest.json): pontos de entrada e versão.",
    "- [Índice de documentos](api/index.json): descoberta estruturada.",
    "- [Grafo de relações](api/graph.json): como os documentos se conectam.",
    "- [Busca](api/search.json): títulos, tags e seções.",
    "- [Índice invertido](api/search-index.json): termo normalizado (minúsculo, sem acento) para documento e seção. Baixe o índice, consulte o termo e abra a seção correspondente em `api/documents/{id}.json`.",
    "- [Corpus completo](llms-full.txt): todos os documentos em Markdown (opcional).",
    "",
    "## Documentos",
    "",
    ...documents.map(formatDocLine),
    "",
    "## Diagramas",
    "",
    ...diagrams.map(
      (diagram) =>
        "- [" +
        diagram.title +
        "](./diagrams/" +
        diagram.id +
        ".html) — fonte JSON: `api/diagrams/" +
        diagram.id +
        ".json`.",
    ),
    "",
  ].join("\n");
}

function renderRootLlmsIndex(config) {
  const english = String(config.language || "").toLowerCase().startsWith("en");
  const locales = config.i18n.locales;
  const defaultLocale = config.i18n.defaultLocale;
  const lines = [
    "# " + config.siteTitle,
    "",
    "> " + config.siteDescription,
    "",
    english ? "## Languages" : "## Idiomas",
    "",
    ...locales.map((locale) => {
      const label = config.i18n.labels?.[locale] || locale;
      const suffix = locale === defaultLocale ? (english ? " (default)" : " (padrão)") : "";
      return `- [${label} (${locale})${suffix}](${locale}/llms.txt) — [API manifest](${locale}/api/manifest.json) · [Search index](${locale}/api/search-index.json)`;
    }),
    "",
  ];
  return lines.join("\n");
}

function renderLlmsFull(config, documents, context) {
  return [
    "# " + config.siteTitle,
    "",
    "> " + config.siteDescription,
    "",
    ...documents.flatMap((document) => [
      "---",
      "",
      "<!-- aurelius:id=" + document.id + " -->",
      "",
      markdownForCopy(document, context).trim(),
      "",
    ]),
  ].join("\n");
}

const awaitReadPlaceholder = "__SITE_CSS__";
const siteJsPlaceholder = "__SITE_JS__";

function renderRedirectHtml(targetHref, title) {
  return [
    "<!DOCTYPE html>",
    "<html>",
    "<head>",
    '<meta charset="UTF-8">',
    '<meta http-equiv="refresh" content="0; url=' + escapeAttribute(targetHref) + '">',
    '<link rel="canonical" href="' + escapeAttribute(targetHref) + '">',
    "<title>" + escapeHtml(title) + "</title>",
    "</head>",
    "<body>",
    '<p><a href="' + escapeAttribute(targetHref) + '">' + escapeHtml(title) + "</a></p>",
    "</body>",
    "</html>",
  ].join("\n");
}

async function writeOutput(relativeFile, content, baseDirectory = outputDirectory) {
  const file = path.join(baseDirectory, relativeFile);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content, "utf8");
}

async function copyPublicAssets(baseDirectory = outputDirectory) {
  try {
    await cp(path.join(siteRoot, "assets"), path.join(baseDirectory, "assets"), {
      recursive: true,
      force: true,
    });
  } catch (error) {
    if (error && error.code === "ENOENT") return;
    throw error;
  }
}

async function copyMermaidRuntime(baseDirectory = outputDirectory) {
  const target = path.join(baseDirectory, "assets", "aurelius", "mermaid.min.js");
  await mkdir(path.dirname(target), { recursive: true });
  await cp(mermaidBrowserBundle, target, { force: true });
}

function pathsOverlap(left, right) {
  const relative = path.relative(left, right);
  return !relative || (!relative.startsWith(".." + path.sep) && !path.isAbsolute(relative));
}

async function canonicalDestination(target) {
  const missing = [];
  let current = target;
  while (true) {
    try {
      return path.join(await realpath(current), ...missing.reverse());
    } catch (error) {
      if (!error || error.code !== "ENOENT") throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

async function assertSafeOutputDirectory(runtimeDirectory) {
  const relative = path.relative(siteRoot, outputDirectory);
  if (!relative || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
    throw new Error("outputDirectory must be a subdirectory of the site: " + outputDirectory);
  }
  const protectedPaths = [
    path.join(siteRoot, "site.config.json"),
    contentDirectory,
    diagramsDirectory,
    path.join(siteRoot, "assets"),
  ];
  if (pathsOverlap(siteRoot, runtimeDirectory)) protectedPaths.push(runtimeDirectory);
  const canonicalOutput = await canonicalDestination(outputDirectory);
  const canonicalSources = await Promise.all(protectedPaths.map(canonicalDestination));
  const conflictIndex = canonicalSources.findIndex((source) => pathsOverlap(canonicalOutput, source) || pathsOverlap(source, canonicalOutput));
  const conflict = conflictIndex >= 0 ? protectedPaths[conflictIndex] : null;
  if (conflict) {
    throw new Error(
      "outputDirectory cannot match or sit inside a site source path: " +
        path.relative(siteRoot, conflict) + ". Use a dedicated folder such as `dist`.",
    );
  }
}

function issueFromError(error, siteRootPath) {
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

async function build({
  siteRoot: siteRootOverride,
  checkOnly = process.argv.includes("--check"),
  json = false,
  strict = false,
  runHooks: shouldRunHooks = true,
  versionNavigation = null,
} = {}) {
  if (siteRootOverride) {
    siteRoot = path.resolve(siteRootOverride);
    contentDirectory = path.join(siteRoot, "content");
    diagramsDirectory = path.join(siteRoot, "diagrams");
  }
  if (!siteRoot) {
    throw new Error(
      "Specify a site to build: aurelius build --site path/to/site",
    );
  }

  const config = normalizedConfig(
    await readJson(path.join(siteRoot, "site.config.json")),
  );
  const runtimeDirectory = config.framework?.runtime
    ? path.resolve(siteRoot, config.framework.runtime)
    : path.join(frameworkRoot, "runtime");
  outputDirectory = path.resolve(siteRoot, config.outputDirectory || "dist");
  await assertSafeOutputDirectory(runtimeDirectory);

  const bilingualData = config.i18n ? await readBilingualDocuments(config) : null;
  const [documents, diagrams, viewMap, siteCss, rawSiteJs, diagramCss, mermaidJs, editorialMermaidJs, geometryJs, viewportJs] = await Promise.all([
    bilingualData
      ? Promise.resolve(bilingualData.effectiveByLocale.get(config.i18n.defaultLocale) || [])
      : readDocuments(),
    readDiagrams(),
    readViews(siteRoot),
    readFile(path.join(runtimeDirectory, "site.css"), "utf8"),
    readFile(path.join(runtimeDirectory, "site.js"), "utf8"),
    readFile(path.join(runtimeDirectory, "diagram.css"), "utf8"),
    readFile(path.join(frameworkRoot, "runtime", "mermaid.js"), "utf8"),
    readFile(path.join(frameworkRoot, "runtime", "editorial-mermaid.js"), "utf8"),
    readFile(path.join(frameworkRoot, "runtime", "diagram-geometry.js"), "utf8"),
    readFile(path.join(frameworkRoot, "runtime", "diagram-viewport.js"), "utf8"),
  ]);

  const siteJs = geometryJs + "\n" + viewportJs + "\n" + rawSiteJs;

  if (!config.brand || !config.brand.logoSource) {
    throw new Error(
      "Brand configuration must declare brand.logoSource",
    );
  }

  const logoSource = resolveSiteSource(config.brand.logoSource, "brand.logoSource");
  await ensureExists(logoSource, "Missing logo: " + config.brand.logoSource);
  const logoDataUrl =
    "data:" +
    logoMimeType(logoSource) +
    ";base64," +
    (await readFile(logoSource)).toString("base64");

  const tokenContext = {
    documentMap: new Map(documents.map((document) => [document.id, document])),
    diagramMap: new Map(diagrams.map((diagram) => [diagram.id, diagram])),
    viewMap,
    colors: config.colors,
    config,
    logoDataUrl,
  };

  if (checkOnly && json) {
    const hookResults = shouldRunHooks
      ? [...runHooks("beforeCheck", config, { siteRoot, outputDirectory })]
      : [];
    let issues = await validate(documents, diagrams, config, siteRoot, { collect: true });
    let i18nReport = null;
    if (bilingualData) {
      const lock = await readI18nLock(siteRoot, config.i18n.defaultLocale);
      const parity = checkI18nParity({
        documentsByLocale: bilingualData.documentsByLocale,
        config,
        lock,
      });
      issues.push(...parity.issues);
      i18nReport = parity.report;
    }
    issues = applyIssueSeverities(issues, config, { strict });
    const errorCount = issues.filter((issue) => issue.severity !== "warning").length;
    const warningCount = issues.filter((issue) => issue.severity === "warning").length;
    const tokens = analyzeTokenCost({
      documents,
      diagrams,
      config,
      context: tokenContext,
      versionNavigation,
      markdownForCopy,
      renderLlmsIndex,
      renderManifestJson,
    });
    if (bilingualData) {
      tokens.byLocale = {};
      for (const locale of config.i18n.locales) {
        const localeDocs = bilingualData.effectiveByLocale.get(locale) || [];
        const localeConfig = { ...config, language: locale };
        const localeContext = {
          ...tokenContext,
          documentMap: new Map(localeDocs.map((doc) => [doc.id, doc])),
          config: localeConfig,
        };
        tokens.byLocale[locale] = analyzeTokenCost({
          documents: localeDocs,
          diagrams,
          config: localeConfig,
          context: localeContext,
          versionNavigation,
          markdownForCopy,
          renderLlmsIndex,
          renderManifestJson,
        });
      }
    }
    if (shouldRunHooks) {
      hookResults.push(...runHooks("afterCheck", config, { siteRoot, outputDirectory }));
    }
    return {
      ok: errorCount === 0,
      issues,
      summary: {
        documents: documents.length,
        diagrams: diagrams.length,
        issueCount: issues.length,
        errorCount,
        warningCount,
      },
      ...(hookResults.length ? { hooks: hookResults } : {}),
      ...(i18nReport ? { i18n: i18nReport } : {}),
      tokens,
    };
  }

  if (checkOnly) {
    if (shouldRunHooks) runHooks("beforeCheck", config, { siteRoot, outputDirectory });
    let issues = await validate(documents, diagrams, config, siteRoot, { collect: true });
    let i18nReport = null;
    if (bilingualData) {
      const lock = await readI18nLock(siteRoot, config.i18n.defaultLocale);
      const parity = checkI18nParity({
        documentsByLocale: bilingualData.documentsByLocale,
        config,
        lock,
      });
      issues.push(...parity.issues);
      i18nReport = parity.report;
    }
    issues = applyIssueSeverities(issues, config, { strict });
    const errors = issues.filter((issue) => issue.severity !== "warning");
    const warnings = issues.filter((issue) => issue.severity === "warning");
    if (errors.length) {
      const lines = errors.map((issue) => `  - [${issue.code}] ${issue.file || ""}: ${issue.message}`);
      throw new Error("Documentation check failed (" + errors.length + " errors):\n" + lines.join("\n"));
    }
    const tokens = analyzeTokenCost({
      documents,
      diagrams,
      config,
      context: tokenContext,
      versionNavigation,
      markdownForCopy,
      renderLlmsIndex,
      renderManifestJson,
    });
    console.log(
      "Documentation is valid: " +
        documents.length +
        " documentos e " +
        diagrams.length +
        " diagramas." +
        (warnings.length ? " (" + warnings.length + " warning" + (warnings.length === 1 ? "" : "s") + ")" : "") +
        (i18nReport ? " Paridade i18n OK (" + i18nReport.locales.join(", ") + ")." : ""),
    );
    if (warnings.length) {
      for (const warning of warnings) {
        console.log("  [warning:" + warning.code + "] " + (warning.file || "") + ": " + warning.message);
      }
    }
    console.log(formatTokenReport(tokens));
    if (shouldRunHooks) runHooks("afterCheck", config, { siteRoot, outputDirectory });
    return;
  }

  if (shouldRunHooks) runHooks("beforeBuild", config, { siteRoot, outputDirectory });

  {
    const buildIssues = applyIssueSeverities(
      await validate(documents, diagrams, config, siteRoot, { collect: true }),
      config,
      { strict: false },
    );
    const buildErrors = buildIssues.filter((issue) => issue.severity !== "warning");
    if (buildErrors.length) throw new Error(buildErrors[0].message);
  }

  await rm(outputDirectory, { recursive: true, force: true });
  await mkdir(outputDirectory, { recursive: true });

  const emitArtifacts = async (targetDocs, targetConfig, targetDir) => {
    await mkdir(targetDir, { recursive: true });
    await copyPublicAssets(targetDir);
    if (diagrams.some((diagram) => diagram._mermaid)) await copyMermaidRuntime(targetDir);

    const documentMap = new Map(
      targetDocs.map((document) => [document.id, document]),
    );
    const diagramMap = new Map(diagrams.map((diagram) => [diagram.id, diagram]));
    const context = {
      documentMap,
      diagramMap,
      viewMap,
      colors: targetConfig.colors,
      config: targetConfig,
      logoDataUrl,
      versionNavigation,
      mermaidJs: editorialMermaidJs + "\n" + mermaidJs,
      bilingualData,
    };

    for (const document of targetDocs) {
      const html = replacePlaceholders(
        renderHtmlDocument(document, targetDocs, targetConfig, context),
        siteCss,
        siteJs,
      );
      await writeOutput(documentOutputPath(document), html, targetDir);
    }

    for (const diagram of diagrams) {
      const sourceDocument = targetDocs.find((document) => documentUsesDiagram(document, diagram.id));
      if (!sourceDocument) {
        throw new Error("Diagrama sem página de origem: " + diagram.id);
      }

      const diagramOutput = path.posix.join("diagrams", diagram.id + ".html");
      const returnHref = relativeOutputHref(
        diagramOutput,
        documentOutputPath(sourceDocument),
      );

      if (diagram._mermaid) {
        await writeOutput(
          diagramOutput,
          renderStandaloneMermaid(
            diagram,
            diagramCss,
            siteJs,
            context.mermaidJs,
            logoDataUrl,
            returnHref,
            sourceDocument.title,
            targetConfig,
          ),
          targetDir,
        );
        continue;
      }

      if (diagram._html) {
        await writeOutput(
          diagramOutput,
          renderStandaloneHtmlArtifact(
            diagram,
            siteCss,
            siteJs,
            logoDataUrl,
            returnHref,
            sourceDocument.title,
            targetConfig,
          ),
          targetDir,
        );
        continue;
      }

      if (diagram.kind !== "canvas") {
        await writeOutput(
          diagramOutput,
          renderStandaloneDiagram(
            diagram,
            targetConfig.colors,
            diagramCss,
            siteJs,
            logoDataUrl,
            returnHref,
            sourceDocument.title,
            targetConfig,
          ),
          targetDir,
        );
        if (!diagram._svg) {
          await writeOutput(
            path.posix.join("diagrams", diagram.id + ".svg"),
            renderDiagramSvg(diagram, targetConfig.colors, targetConfig),
            targetDir,
          );
        }
        continue;
      }

      if (diagram.kind === "canvas") {
        await writeOutput(
          diagramOutput,
          renderStandaloneCanvas(
            diagram,
            targetConfig.colors,
            siteCss,
            siteJs,
            logoDataUrl,
            returnHref,
            sourceDocument.title,
            targetConfig,
          ),
          targetDir,
        );
        continue;
      }

      throw new Error(
        "Tipo de diagrama ainda não suportado pelo tema: " + diagram.kind,
      );
    }

    const publicDocuments = targetDocs.map(publicDocumentProjection);
    const graph = graphProjection(publicDocuments);
    const search = targetDocs.map((document) => searchProjection(document, diagrams));

    await writeOutput(
      path.posix.join("api", "index.json"),
      JSON.stringify(
        {
          apiVersion: 1,
          framework: targetConfig.framework || { name: "Aurelius" },
          ...(targetConfig.i18n ? { locale: targetConfig.language } : {}),
          title: targetConfig.siteTitle,
          description: targetConfig.siteDescription,
          generatedAt: new Date().toISOString(),
          capabilities: [
            "human-html",
            "markdown-export",
            "structured-api",
            "knowledge-graph",
            "declarative-mermaid",
            "authored-html-visuals",
          ],
          documents: publicDocuments,
          diagrams: diagrams.map(indexDiagramProjection),
        },
        null,
        2,
      ) + "\n",
      targetDir,
    );
    await writeOutput(
      path.posix.join("api", "manifest.json"),
      renderManifestJson(targetConfig, versionNavigation),
      targetDir,
    );
    if (versionNavigation) {
      const catalogPath = path.posix.join(
        versionNavigation.current.path || ".",
        "api/versions.json",
      );
      await writeOutput(
        path.posix.join("api", "versions.json"),
        JSON.stringify({
          apiVersion: 1,
          current: versionNavigation.current.id,
          versions: versionNavigation.versions.map((version) => ({
            id: version.id,
            label: version.label,
            current: version.id === versionNavigation.current.id,
            href: relativeOutputHref(
              catalogPath,
              path.posix.join(version.path || ".", "index.html"),
            ),
          })),
        }, null, 2) + "\n",
        targetDir,
      );
    }
    await writeOutput(
      path.posix.join("api", "graph.json"),
      JSON.stringify(graph, null, 2) + "\n",
      targetDir,
    );
    await writeOutput(
      path.posix.join("api", "tree.json"),
      JSON.stringify(
        buildTreeMap({
          documents: targetDocs,
          config: targetConfig,
          locale: targetConfig.language,
          version: versionNavigation?.current?.id || null,
        }),
        null,
        2,
      ) + "\n",
      targetDir,
    );
    await writeOutput(
      path.posix.join("api", "search.json"),
      JSON.stringify(
        targetConfig.i18n
          ? search.map((entry) => ({ locale: targetConfig.language, ...entry }))
          : search,
        null,
        2,
      ) + "\n",
      targetDir,
    );
    const cacheKey = targetConfig.i18n ? "search-index:" + targetConfig.language : "search-index:default";
    const cachedIndex = await loadOrBuildCachedIndex({
      siteRoot,
      cacheKey,
      documents: targetDocs,
      config: targetConfig,
      buildFn: () =>
        buildSearchIndex(targetDocs, {
          locale: targetConfig.i18n ? targetConfig.language : null,
          glossary: targetConfig.glossary || null,
        }),
    });
    await writeOutput(
      path.posix.join("api", "search-index.json"),
      JSON.stringify(cachedIndex.data) + "\n",
      targetDir,
    );

    for (const document of targetDocs) {
      const visualReferences = visualReferencesForDocument(document, diagrams);
      await writeOutput(
        path.posix.join("api", "documents", document.id + ".json"),
        JSON.stringify(
          {
            ...document,
            raw: undefined,
            html: undefined,
            visuals: visualReferences,
            apiVersion: 1,
          },
          null,
          2,
        ) + "\n",
        targetDir,
      );
    }

    for (const diagram of diagrams) {
      await writeOutput(
        path.posix.join("api", "diagrams", diagram.id + ".json"),
        JSON.stringify(apiDiagramProjection(diagram), null, 2) + "\n",
        targetDir,
      );
    }

    const llmsMaxChars = Number(targetConfig.agent?.llmsMaxChars) > 0 ? Number(targetConfig.agent.llmsMaxChars) : 16000;
    const fullLlmsTxt = renderLlmsIndex(targetConfig, targetDocs, diagrams);
    if (fullLlmsTxt.length > llmsMaxChars) {
      const byType = new Map();
      for (const doc of targetDocs) {
        const key = slugify(doc.type || "docs") || "docs";
        if (!byType.has(key)) byType.set(key, []);
        byType.get(key).push(doc);
      }
      const sliceLinks = [];
      for (const [groupKey, groupDocs] of byType.entries()) {
        const sliceContent = [
          `# ${targetConfig.siteTitle} — ${groupKey}`,
          "",
          ...groupDocs.map((doc) => {
            const tokens = estimateTokens(doc.body || "");
            return `- [${doc.title}](../markdown/${doc.id}.md) (~${tokens} tokens) — ${doc.description}`;
          }),
          "",
        ].join("\n");
        await writeOutput(path.posix.join("llms", groupKey + ".txt"), sliceContent, targetDir);
        sliceLinks.push(`- [${groupKey}](llms/${groupKey}.txt) (${groupDocs.length} docs, ~${estimateTokens(sliceContent)} tokens)`);
      }
      const slicedIndex = [
        "# " + targetConfig.siteTitle,
        "",
        "> " + targetConfig.siteDescription,
        "",
        "## Slices",
        "",
        ...sliceLinks,
        "",
        "## Core entry points",
        "",
        "- [API manifest](api/manifest.json)",
        "- [Document index](api/index.json)",
        "- [Search index](api/search-index.json)",
        "- [Full corpus (optional)](llms-full.txt)",
        "",
      ].join("\n");
      await writeOutput("llms.txt", slicedIndex, targetDir);
    } else {
      await writeOutput("llms.txt", fullLlmsTxt, targetDir);
    }
    await writeOutput("404.md", renderAgent404Markdown(targetConfig, targetDocs), targetDir);
    await writeOutput("llms-full.txt", renderLlmsFull(targetConfig, targetDocs, context), targetDir);
    await writeOutput(
      path.posix.join("api", "schema", "document.schema.json"),
      JSON.stringify(documentSchema(), null, 2) + "\n",
      targetDir,
    );
    await writeOutput(
      path.posix.join("api", "schema", "diagram.schema.json"),
      JSON.stringify(diagramSchema(), null, 2) + "\n",
      targetDir,
    );

    for (const document of targetDocs) {
      await writeOutput(
        path.posix.join("markdown", document.id + ".md"),
        markdownForCopy(document, context),
        targetDir,
      );
      for (const rawAlias of document.aliases || []) {
        const alias = String(rawAlias || "").trim().replace(/^\/+|\/+$/g, "");
        if (!alias) continue;
        const aliasOut = path.posix.join(alias, "index.html");
        const targetHref = relativeOutputHref(aliasOut, documentOutputPath(document));
        await writeOutput(aliasOut, renderRedirectHtml(targetHref, document.title), targetDir);
      }
    }
  };

  const redirectLines = [];
  if (bilingualData) {
    const defaultLocale = config.i18n.defaultLocale;
    for (const locale of config.i18n.locales) {
      const localeDocs = bilingualData.effectiveByLocale.get(locale) || [];
      const localeConfig = { ...config, language: locale };
      await emitArtifacts(localeDocs, localeConfig, path.join(outputDirectory, locale));
      for (const doc of localeDocs) {
        const targetPath = doc.id === "home" ? `/${locale}/` : `/${locale}/${doc.id}/`;
        for (const rawAlias of doc.aliases || []) {
          const alias = String(rawAlias || "").trim().replace(/^\/+|\/+$/g, "");
          if (alias) redirectLines.push(`/${locale}/${alias} ${targetPath} 301`);
        }
      }
    }
    // Root llms.txt points agents to each locale index.
    await writeOutput("llms.txt", renderRootLlmsIndex(config));
    // Root redirects preserve unprefixed legacy URLs without 404.
    const defaultDocs = bilingualData.effectiveByLocale.get(defaultLocale) || [];
    for (const doc of defaultDocs) {
      const docOut = documentOutputPath(doc);
      const targetHref = relativeOutputHref(docOut, path.posix.join(defaultLocale, docOut));
      await writeOutput(docOut, renderRedirectHtml(targetHref, doc.title));
    }
  } else {
    await emitArtifacts(documents, config, outputDirectory);
    for (const doc of documents) {
      const targetPath = doc.id === "home" ? "/" : `/${doc.id}/`;
      for (const rawAlias of doc.aliases || []) {
        const alias = String(rawAlias || "").trim().replace(/^\/+|\/+$/g, "");
        if (alias) redirectLines.push(`/${alias} ${targetPath} 301`);
      }
    }
  }
  if (redirectLines.length) {
    await writeOutput("_redirects", redirectLines.join("\n") + "\n");
  }

  console.log(
    "Documentation built in " + path.relative(process.cwd(), outputDirectory),
  );
  if (shouldRunHooks) runHooks("afterBuild", config, { siteRoot, outputDirectory });
}

export async function syncI18n({ siteArgument, docId = null, locale = null, sectionId = null, ack = false }) {
  if (!siteArgument) {
    throw new Error("Specify a site: aurelius i18n " + (ack ? "ack" : "sync") + " --site path/to/site");
  }
  const previousRoot = siteRoot;
  const previousContent = contentDirectory;
  try {
    siteRoot = path.resolve(process.cwd(), siteArgument);
    contentDirectory = path.join(siteRoot, "content");
    const config = normalizedConfig(await readJson(path.join(siteRoot, "site.config.json")));
    if (!config.i18n) {
      throw new Error("Site does not declare `i18n` in site.config.json.");
    }
    const { documentsByLocale } = await readBilingualDocuments(config);
    return await updateI18nLock({ siteRoot, config, documentsByLocale, docId, locale, sectionId, ack });
  } finally {
    siteRoot = previousRoot;
    contentDirectory = previousContent;
  }
}

export async function loadSiteSnapshot({ siteArgument, locale = null }) {
  const previousRoot = siteRoot;
  const previousContent = contentDirectory;
  try {
    siteRoot = path.resolve(process.cwd(), siteArgument);
    contentDirectory = path.join(siteRoot, "content");
    const config = normalizedConfig(await readJson(path.join(siteRoot, "site.config.json")));
    const bilingualData = config.i18n ? await readBilingualDocuments(config) : null;
    const activeLocale = config.i18n ? (locale || config.i18n.defaultLocale) : config.language;
    const documents = bilingualData
      ? bilingualData.effectiveByLocale.get(activeLocale) || []
      : await readDocuments();
    const views = await readViews(siteRoot);
    return { siteRoot, config, locale: activeLocale, documents, bilingualData, views };
  } finally {
    siteRoot = previousRoot;
    contentDirectory = previousContent;
  }
}

export async function backlinksForDocument({ siteArgument, targetId }) {
  if (!siteArgument || !targetId) {
    throw new Error("Specify a document and site: aurelius backlinks <docId> --site path/to/site");
  }
  const previousRoot = siteRoot;
  const previousContent = contentDirectory;
  try {
    siteRoot = path.resolve(process.cwd(), siteArgument);
    contentDirectory = path.join(siteRoot, "content");
    const config = normalizedConfig(await readJson(path.join(siteRoot, "site.config.json")));
    const docs = config.i18n
      ? (await readBilingualDocuments(config)).effectiveByLocale.get(config.i18n.defaultLocale) || []
      : await readDocuments();
    return findBacklinks({ documents: docs, targetId });
  } finally {
    siteRoot = previousRoot;
    contentDirectory = previousContent;
  }
}

export { build as buildSiteDocumentation, build as buildDocumentation, issueFromError };

const invokedDirectly =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  buildSiteDocumentation().catch((error) => {
    console.error("Falha no build da documentação:\n" + error.stack);
    process.exitCode = 1;
  });
}
