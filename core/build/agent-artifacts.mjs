import { documentOutputPath } from "../projections.mjs";
import { estimateTokens } from "../tokens.mjs";
import { markdownForCopy } from "./markdown.mjs";

export function renderManifestJson(config, versionNavigation = null) {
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

export function renderAgent404Markdown(config, documents) {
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

export function renderLlmsIndex(config, documents, diagrams) {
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

export function renderRootLlmsIndex(config) {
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

export function renderLlmsFull(config, documents, context) {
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
