import path from "node:path";
import { messages } from "../config.mjs";
import { diagramKindLabel } from "../diagrams/registry.mjs";
import {
  htmlArtifactFrame,
  htmlArtifactSummary,
  svgArtifactImage,
} from "../diagrams/artifacts.mjs";
import geometry from "../diagrams/geometry.mjs";
import { pathBounds, pathPoints } from "../diagrams/svg-path.mjs";
import { escapeAttribute, escapeHtml, roundToFour, scriptSafeJson } from "../shared.mjs";
import { outputHref, renderRootVariables } from "./context.mjs";
import { renderMermaidFigure } from "./diagrams-mermaid.mjs";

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

export function renderDiagramSvg(diagram, colors, config = {}) {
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

function renderNativeSurface(diagram, svg, config) {
  const copy = messages(config);
  return '<section class="mermaid-shell native-shell" data-native-diagram><header class="mermaid-toolbar"><p>' + escapeHtml(diagramKindLabel(diagram.kind)) + '</p><div class="mermaid-controls" aria-label="' + escapeAttribute(copy.mermaidControls) + '">' +
    '<button type="button" data-native-control="out" aria-label="' + escapeAttribute(copy.zoomOut) + '">−</button><output data-native-zoom aria-live="polite" aria-label="' + escapeAttribute(copy.zoomLevel) + '">100%</output><button type="button" data-native-control="in" aria-label="' + escapeAttribute(copy.zoomIn) + '">+</button><button type="button" data-native-control="reset">' + escapeHtml(copy.reset) + '</button><button type="button" data-native-control="full" aria-pressed="false">' + escapeHtml(copy.fullscreen) + '</button></div></header><div class="mermaid-surface" data-native-viewport tabindex="0" aria-label="' + escapeAttribute(copy.mermaidViewport) + '"><div class="mermaid-target">' + svg + '</div></div></section>';
}

export function renderStandaloneDiagram(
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

export function renderArchitectureFigure(document, diagram, colors, config) {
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

export function renderStandaloneHtmlArtifact(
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

export function renderCanvasFigure(diagram, colors, options = {}) {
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

export function renderStandaloneCanvas(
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
