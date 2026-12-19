import path from "node:path";

import { documentUsesDiagram } from "./content.mjs";

export function documentOutputPath(document) {
  return document.id === "home"
    ? "index.html"
    : path.posix.join(document.id, "index.html");
}

export function visualRenderMode(diagram) {
  if (diagram._mermaid) return "mermaid";
  if (diagram._html) return "html";
  if (diagram.kind === "canvas") return "canvas";
  if (diagram._svg) return "svg";
  return "native";
}

export function publicDocumentProjection(document) {
  return {
    id: document.id,
    title: document.title,
    description: document.description,
    type: document.type,
    status: document.status,
    visibility: document.visibility,
    tags: document.tags,
    related: document.related,
    href: documentOutputPath(document),
    markdown: path.posix.join("markdown", document.id + ".md"),
    api: path.posix.join("api", "documents", document.id + ".json"),
  };
}

export function graphProjection(documents) {
  return {
    nodes: documents.map((document) => ({
      id: document.id,
      title: document.title,
      type: document.type,
      status: document.status,
      visibility: document.visibility,
      tags: document.tags,
    })),
    edges: documents.flatMap((document) =>
      document.related.map((target) => ({ source: document.id, target, kind: "related" })),
    ),
  };
}

export function visualReferencesForDocument(document, diagrams) {
  return diagrams
    .filter((diagram) => documentUsesDiagram(document, diagram.id))
    .map((diagram) => ({
      id: diagram.id,
      kind: diagram.kind,
      title: diagram.title,
      description: diagram.description,
      summary: diagram.summary || diagram.description,
      renderMode: visualRenderMode(diagram),
      api: path.posix.join("api", "diagrams", diagram.id + ".json"),
      human: path.posix.join("diagrams", diagram.id + ".html"),
    }));
}

export function searchProjection(document, diagrams) {
  return {
    id: document.id,
    title: document.title,
    description: document.description,
    tags: document.tags,
    sections: document.sections.map(({ id, level, title, text, line }) => ({
      id,
      level,
      title,
      text,
      line,
    })),
    visuals: diagrams
      .filter((diagram) => documentUsesDiagram(document, diagram.id))
      .map((diagram) => ({
        id: diagram.id,
        kind: diagram.kind,
        title: diagram.title,
        description: diagram.description,
        summary: diagram.summary || diagram.description,
        data: diagram.data || null,
      })),
  };
}

export function indexDiagramProjection(diagram) {
  return {
    id: diagram.id,
    kind: diagram.kind,
    title: diagram.title,
    description: diagram.description,
    format: visualRenderMode(diagram),
    summary: diagram.summary || diagram.description,
  };
}

export function apiDiagramProjection(diagram) {
  return {
    ...diagram,
    _svg: undefined,
    _html: undefined,
    _mermaid: undefined,
    _mermaidSource: undefined,
    source: diagram._mermaid
      ? {
          language: "mermaid",
          code: diagram._mermaidSource || diagram._mermaid,
          ...(diagram.source?.path ? { sourcePath: diagram.source.path } : {}),
        }
      : diagram.source,
    renderMode: visualRenderMode(diagram),
    apiVersion: 1,
  };
}

function cleanMermaidEndpoint(raw) {
  const token = String(raw || "").trim();
  const shaped = token.match(/^([A-Za-z_][\w-]*)\s*(?:\(\[([^\]]+)\]\)|\[\(([^\)]+)\)\]|\[([^\]]+)\]|\(([^\)]+)\)|\{([^}]+)\})$/);
  if (shaped) {
    const id = shaped[1];
    const label = (shaped[2] || shaped[3] || shaped[4] || shaped[5] || shaped[6] || "").trim();
    return { id, label: label || id };
  }
  return { id: token, label: token };
}

function extractMermaidStructure(diagram) {
  const code = String(diagram._mermaidSource || diagram.source?.code || diagram._mermaid || "");
  if (!code.trim()) return { nodes: [], edges: [] };
  const grammar = diagram.declarativeAnalysis?.grammar || "";

  if (grammar === "er") {
    const relationships = diagram.declarativeAnalysis?.relationships || [];
    const nodeSet = new Set();
    const edges = relationships.map((rel) => {
      nodeSet.add(rel.from);
      nodeSet.add(rel.to);
      const card = rel.left && rel.right ? " (" + rel.left + " -- " + rel.right + ")" : "";
      return { from: rel.from, to: rel.to, label: (rel.label || "") + card };
    });
    for (const line of code.split(/\r?\n/)) {
      const entity = line.match(/^\s*([A-Za-z_][\w]*)\s*\{/);
      if (entity) nodeSet.add(entity[1]);
    }
    return {
      nodes: [...nodeSet].map((id) => ({ id, label: id })),
      edges,
    };
  }

  if (grammar === "flowchart") {
    const nodeMap = new Map();
    const edges = [];
    for (const rawLine of code.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || /^(?:flowchart|graph|subgraph|end|classDef|class|style|linkStyle|%%)\b/i.test(line)) continue;
      // Match simple `A -- label --> B` or `A -->|label| B` or `A --> B`
      const labeledDash = line.match(/^(.+?)\s+--\s+([^>-][^->]*?)\s+-->\s+(.+)$/);
      const labeledPipe = !labeledDash && line.match(/^(.+?)\s+(?:-->|==>|-\.->)\s*\|([^|]+)\|\s*(.+)$/);
      const plain = !labeledDash && !labeledPipe && line.match(/^(.+?)\s+(?:-->|==>|-\.->)\s+(.+)$/);
      const match = labeledDash || labeledPipe || plain;
      if (!match) continue;
      const from = cleanMermaidEndpoint(match[1]);
      const to = cleanMermaidEndpoint(match[3] || match[2]);
      const label = labeledDash || labeledPipe ? String(match[2]).trim() : "";
      if (!from.id || !to.id) continue;
      if (!nodeMap.has(from.id) || from.label !== from.id) nodeMap.set(from.id, from);
      if (!nodeMap.has(to.id) || to.label !== to.id) nodeMap.set(to.id, to);
      edges.push({ from: from.id, to: to.id, label });
    }
    return { nodes: [...nodeMap.values()], edges };
  }

  if (grammar === "state") {
    const nodeSet = new Set();
    const edges = [];
    for (const rawLine of code.split(/\r?\n/)) {
      const line = rawLine.trim();
      const match = line.match(/^(\[\*\]|[A-Za-z_][\w-]*)\s*-->\s*(\[\*\]|[A-Za-z_][\w-]*)(?:\s*:\s*(.+))?$/);
      if (!match) continue;
      nodeSet.add(match[1]);
      nodeSet.add(match[2]);
      edges.push({ from: match[1], to: match[2], label: (match[3] || "").trim() });
    }
    return {
      nodes: [...nodeSet].map((id) => ({ id, label: id })),
      edges,
    };
  }

  if (grammar === "sequence") {
    const nodeSet = new Set();
    const edges = [];
    for (const rawLine of code.split(/\r?\n/)) {
      const line = rawLine.trim();
      const actor = line.match(/^(?:actor|participant)\s+([A-Za-z_][\w-]*)(?:\s+as\s+(.+))?$/i);
      if (actor) {
        nodeSet.add(actor[1]);
        continue;
      }
      const msg = line.match(/^([A-Za-z_][\w-]*)\s*(?:->>|-->>|->|-->)\s*([A-Za-z_][\w-]*)\s*:\s*(.+)$/);
      if (msg) {
        nodeSet.add(msg[1]);
        nodeSet.add(msg[2]);
        edges.push({ from: msg[1], to: msg[2], label: msg[3].trim() });
      }
    }
    return {
      nodes: [...nodeSet].map((id) => ({ id, label: id })),
      edges,
    };
  }

  return { nodes: [], edges: [] };
}

function formatStructureLines(nodes, edges, labels) {
  const lines = [];
  if (nodes.length) {
    lines.push("> " + labels.nodes + ":");
    for (const node of nodes) {
      const title = node.label || node.title || node.id;
      const suffix = node.id && title !== node.id ? " (`" + node.id + "`)" : "";
      const detail = node.detail ? " — " + String(node.detail).replace(/\s+/g, " ").trim() : "";
      lines.push("> - " + title + suffix + detail);
    }
  }
  if (edges.length) {
    lines.push("> " + labels.edges + ":");
    for (const edge of edges) {
      const from = edge.from || edge.fromNode;
      const to = edge.to || edge.toNode;
      if (!from || !to) continue;
      const label = edge.label ? ": " + edge.label : "";
      lines.push("> - `" + from + "` -> `" + to + "`" + label);
    }
  }
  return lines;
}

export function projectDiagramMarkdown(diagram, kind, copy, { english = false, mermaidSourceLabel = "" } = {}) {
  const id = diagram.id;
  const label = kind === "canvas" ? copy.canvas : copy.diagram;
  const apiPath = "api/diagrams/" + id + ".json";
  const renderMode = visualRenderMode(diagram);
  const structureLabels = english
    ? { nodes: "Nodes", edges: "Edges" }
    : { nodes: "Nós", edges: "Arestas" };

  const lines = [
    "> **" + label + ": " + diagram.title + "**",
    "> " + diagram.description,
    diagram.summary && diagram.summary !== diagram.description
      ? "> " + copy.semanticReading + ": " + diagram.summary
      : "",
    "> " + copy.semanticSource + ": `diagrams/" + id + ".json`",
    "> " + (english ? "API JSON" : "JSON da API") + ": `" + apiPath + "`",
  ];

  if (renderMode === "html") {
    lines.push("> " + (english ? "HTML visual source" : "Fonte HTML do visual") + ": `" + diagram.htmlSource + "`");
    lines.push(
      "> " +
        (english
          ? "No extractable graph structure from authored HTML; use `summary` and `" + apiPath + "`."
          : "Sem estrutura de grafo extraível do HTML autoral; use o `summary` e `" + apiPath + "`."),
    );
  } else if (renderMode === "svg") {
    if (diagram.svgSource) {
      lines.push("> " + (english ? "SVG visual source" : "Fonte SVG do visual") + ": `" + diagram.svgSource + "`");
    }
    lines.push(
      "> " +
        (english
          ? "No extractable graph structure from SVG; use `summary` and `" + apiPath + "`."
          : "Sem estrutura de grafo extraível do SVG; use o `summary` e `" + apiPath + "`."),
    );
  } else if (renderMode === "mermaid") {
    if (mermaidSourceLabel) {
      lines.push("> " + copy.declarativeSource + ": `" + mermaidSourceLabel + "`");
    }
    const extracted = extractMermaidStructure(diagram);
    if (extracted.nodes.length || extracted.edges.length) {
      lines.push(...formatStructureLines(extracted.nodes, extracted.edges, structureLabels));
    } else {
      lines.push(
        "> " +
          (english
            ? "Structure was not automatically extracted from this Mermaid diagram; inspect the source in `" + apiPath + "`."
            : "A estrutura não foi extraída automaticamente deste diagrama Mermaid; veja a fonte em `" + apiPath + "`."),
      );
    }
  } else {
    const nodes = diagram.nodes || [];
    const edges = diagram.edges || [];
    if (nodes.length || edges.length) {
      lines.push(...formatStructureLines(nodes, edges, structureLabels));
    }
  }

  return lines.filter(Boolean).join("\n");
}
