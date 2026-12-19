import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { compileMermaidDesign } from "../core/diagrams/mermaid-design.mjs";
import { projectDiagramMarkdown } from "../core/projections.mjs";
import { messages } from "../core/config.mjs";

const diagramsDir = path.resolve("examples/product-docs/diagrams");

async function loadExampleDiagram(id) {
  const diagram = JSON.parse(await readFile(path.join(diagramsDir, id + ".json"), "utf8"));
  if (diagram.source?.path) {
    const code = await readFile(path.resolve("examples/product-docs", diagram.source.path), "utf8");
    const compiled = compileMermaidDesign(code);
    diagram._mermaid = compiled.renderSource;
    diagram._mermaidSource = code;
    diagram.declarativeAnalysis = compiled.analysis;
  }
  if (diagram.htmlSource) {
    diagram._html = await readFile(path.resolve("examples/product-docs", diagram.htmlSource), "utf8");
  }
  return diagram;
}

test("SVG visual projection states no extractable graph structure and points to svgSource, summary, and API", () => {
  const copy = messages({ language: "en" });
  const md = projectDiagramMarkdown(
    {
      id: "brand-map",
      kind: "architecture",
      title: "Brand map",
      description: "Static SVG composition.",
      summary: "Three regions joined by color bands.",
      svgSource: "diagrams/artifacts/brand-map.svg",
      _svg: '<svg viewBox="0 0 100 100"></svg>',
    },
    "diagram",
    copy,
    { english: true },
  );

  assert.match(md, /`api\/diagrams\/brand-map\.json`/);
  assert.match(md, /`diagrams\/artifacts\/brand-map\.svg`/);
  assert.match(md, /Three regions joined by color bands\./);
  assert.match(md, /No extractable graph structure from SVG/);
});

test("examples/product-docs diagram projections include structure and explicit fallbacks for each type", async () => {
  const copy = messages({ language: "en" });
  const project = async (id, kind = "diagram") => {
    const diagram = await loadExampleDiagram(id);
    return projectDiagramMarkdown(diagram, kind, copy, {
      english: true,
      mermaidSourceLabel: diagram.source?.path || "",
    });
  };

  // Native architecture (publication-flow)
  const nativeMd = await project("publication-flow");
  assert.match(nativeMd, /`api\/diagrams\/publication-flow\.json`/);
  assert.match(nativeMd, /> - Markdown \(`markdown`\)/);
  assert.match(nativeMd, /> - `markdown` -> `build`: COMPILE/);
  assert.match(nativeMd, /> - `build` -> `api`: INDEX/);

  // Canvas (documentation-lifecycle)
  const canvasMd = await project("documentation-lifecycle", "canvas");
  assert.match(canvasMd, /`api\/diagrams\/documentation-lifecycle\.json`/);
  assert.match(canvasMd, /> Nodes:/);
  assert.match(canvasMd, /> Edges:/);

  // Mermaid flowchart (order-decision-flow)
  const flowMd = await project("order-decision-flow");
  assert.match(flowMd, /`api\/diagrams\/order-decision-flow\.json`/);
  assert.match(flowMd, /> - `start` -> `stock`/);
  assert.match(flowMd, /> - `stock` -> `payment`: Yes/);

  // Mermaid ER (documentation-data-model)
  const erMd = await project("documentation-data-model");
  assert.match(erMd, /`api\/diagrams\/documentation-data-model\.json`/);
  assert.match(erMd, /> - `DOCUMENT` -> `SECTION`: contains \(1 -- N\)/);

  // Mermaid state (editorial-state)
  const stateMd = await project("editorial-state");
  assert.match(stateMd, /`api\/diagrams\/editorial-state\.json`/);
  assert.match(stateMd, /> - `Draft` -> `Review`: submit/);

  // Mermaid sequence (publication-sequence)
  const seqMd = await project("publication-sequence");
  assert.match(seqMd, /`api\/diagrams\/publication-sequence\.json`/);
  assert.match(seqMd, /> - `Author` -> `Aurelius`: Submit Markdown and Mermaid/);

  // Mermaid without automatic structure extraction (document-throughput / xychart)
  const xyMd = await project("document-throughput");
  assert.match(xyMd, /`api\/diagrams\/document-throughput\.json`/);
  assert.match(xyMd, /Structure was not automatically extracted from this Mermaid diagram/);

  // Authored HTML (documentation-access-sankey)
  const htmlMd = await project("documentation-access-sankey");
  assert.match(htmlMd, /`api\/diagrams\/documentation-access-sankey\.json`/);
  assert.match(htmlMd, /`diagrams\/artifacts\/documentation-access-sankey\.html`/);
  assert.match(htmlMd, /No extractable graph structure from authored HTML/);
});
