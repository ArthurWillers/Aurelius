import path from "node:path";
import { messages } from "../config.mjs";
import { diagramKindLabel } from "../diagrams/registry.mjs";
import { escapeAttribute, escapeHtml, scriptSafeJson } from "../shared.mjs";
import { outputHref, relativeOutputHref, renderRootVariables } from "./context.mjs";

export function mermaidSourceLabel(diagram, config) {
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

export function mermaidScripts(outputFile, config, mermaidJs) {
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

export function renderMermaidFigure(document, diagram, config) {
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

export function renderStandaloneMermaid(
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
