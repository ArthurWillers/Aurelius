import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { loadOrBuildCachedIndex } from "../cache.mjs";
import { documentUsesDiagram } from "../content.mjs";
import {
  apiDiagramProjection,
  documentOutputPath,
  graphProjection,
  indexDiagramProjection,
  publicDocumentProjection,
  searchProjection,
  visualReferencesForDocument,
} from "../projections.mjs";
import { diagramSchema, documentSchema } from "../schemas.mjs";
import { buildSearchIndex } from "../search-index.mjs";
import { slugify } from "../shared.mjs";
import { estimateTokens } from "../tokens.mjs";
import { buildTreeMap } from "../tree-map.mjs";
import {
  renderAgent404Markdown,
  renderLlmsFull,
  renderLlmsIndex,
  renderManifestJson,
  renderRootLlmsIndex,
} from "./agent-artifacts.mjs";
import {
  copyMermaidRuntime,
  copyPublicAssets,
  relativeOutputHref,
  writeOutput,
} from "./context.mjs";
import {
  renderDiagramSvg,
  renderStandaloneCanvas,
  renderStandaloneDiagram,
  renderStandaloneHtmlArtifact,
} from "./diagrams.mjs";
import { renderStandaloneMermaid } from "./diagrams-mermaid.mjs";
import {
  renderHtmlDocument,
  renderRedirectHtml,
  replacePlaceholders,
} from "./html.mjs";
import { markdownForCopy } from "./markdown.mjs";

export async function emitSiteArtifacts(
  ctx,
  {
    targetDocs,
    targetConfig,
    targetDir,
    diagrams,
    viewMap,
    logoDataUrl,
    versionNavigation,
    bilingualData,
    assets,
  },
) {
  const { siteCss, siteJs, diagramCss, mermaidJs, editorialMermaidJs } = assets;
  await mkdir(targetDir, { recursive: true });
  await copyPublicAssets(ctx, targetDir);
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
    await writeOutput(targetDir, documentOutputPath(document), html);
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
        targetDir,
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
      );
      continue;
    }

    if (diagram._html) {
      await writeOutput(
        targetDir,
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
      );
      continue;
    }

    if (diagram.kind !== "canvas") {
      await writeOutput(
        targetDir,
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
      );
      if (!diagram._svg) {
        await writeOutput(
          targetDir,
          path.posix.join("diagrams", diagram.id + ".svg"),
          renderDiagramSvg(diagram, targetConfig.colors, targetConfig),
        );
      }
      continue;
    }

    if (diagram.kind === "canvas") {
      await writeOutput(
        targetDir,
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
    targetDir,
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
  );
  await writeOutput(
    targetDir,
    path.posix.join("api", "manifest.json"),
    renderManifestJson(targetConfig, versionNavigation),
  );
  if (versionNavigation) {
    const catalogPath = path.posix.join(
      versionNavigation.current.path || ".",
      "api/versions.json",
    );
    await writeOutput(
      targetDir,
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
    );
  }
  await writeOutput(
    targetDir,
    path.posix.join("api", "graph.json"),
    JSON.stringify(graph, null, 2) + "\n",
  );
  await writeOutput(
    targetDir,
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
  );
  await writeOutput(
    targetDir,
    path.posix.join("api", "search.json"),
    JSON.stringify(
      targetConfig.i18n
        ? search.map((entry) => ({ locale: targetConfig.language, ...entry }))
        : search,
      null,
      2,
    ) + "\n",
  );
  const cacheKey = targetConfig.i18n ? "search-index:" + targetConfig.language : "search-index:default";
  const cachedIndex = await loadOrBuildCachedIndex({
    siteRoot: ctx.siteRoot,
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
    targetDir,
    path.posix.join("api", "search-index.json"),
    JSON.stringify(cachedIndex.data) + "\n",
  );

  for (const document of targetDocs) {
    const visualReferences = visualReferencesForDocument(document, diagrams);
    await writeOutput(
      targetDir,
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
    );
  }

  for (const diagram of diagrams) {
    await writeOutput(
      targetDir,
      path.posix.join("api", "diagrams", diagram.id + ".json"),
      JSON.stringify(apiDiagramProjection(diagram), null, 2) + "\n",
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
      await writeOutput(targetDir, path.posix.join("llms", groupKey + ".txt"), sliceContent);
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
    await writeOutput(targetDir, "llms.txt", slicedIndex);
  } else {
    await writeOutput(targetDir, "llms.txt", fullLlmsTxt);
  }
  await writeOutput(targetDir, "404.md", renderAgent404Markdown(targetConfig, targetDocs));
  await writeOutput(targetDir, "llms-full.txt", renderLlmsFull(targetConfig, targetDocs, context));
  await writeOutput(
    targetDir,
    path.posix.join("api", "schema", "document.schema.json"),
    JSON.stringify(documentSchema(), null, 2) + "\n",
  );
  await writeOutput(
    targetDir,
    path.posix.join("api", "schema", "diagram.schema.json"),
    JSON.stringify(diagramSchema(), null, 2) + "\n",
  );

  for (const document of targetDocs) {
    await writeOutput(
      targetDir,
      path.posix.join("markdown", document.id + ".md"),
      markdownForCopy(document, context),
    );
    for (const rawAlias of document.aliases || []) {
      const alias = String(rawAlias || "").trim().replace(/^\/+|\/+$/g, "");
      if (!alias) continue;
      const aliasOut = path.posix.join(alias, "index.html");
      const targetHref = relativeOutputHref(aliasOut, documentOutputPath(document));
      await writeOutput(targetDir, aliasOut, renderRedirectHtml(targetHref, document.title));
    }
  }
}

export async function emitBuildOutput(
  ctx,
  {
    config,
    documents,
    diagrams,
    viewMap,
    bilingualData,
    logoDataUrl,
    versionNavigation,
    assets,
  },
) {
  await rm(ctx.outputDirectory, { recursive: true, force: true });
  await mkdir(ctx.outputDirectory, { recursive: true });

  const redirectLines = [];
  if (bilingualData) {
    const defaultLocale = config.i18n.defaultLocale;
    for (const locale of config.i18n.locales) {
      const localeDocs = bilingualData.effectiveByLocale.get(locale) || [];
      const localeConfig = { ...config, language: locale };
      await emitSiteArtifacts(ctx, {
        targetDocs: localeDocs,
        targetConfig: localeConfig,
        targetDir: path.join(ctx.outputDirectory, locale),
        diagrams,
        viewMap,
        logoDataUrl,
        versionNavigation,
        bilingualData,
        assets,
      });
      for (const doc of localeDocs) {
        const targetPath = doc.id === "home" ? `/${locale}/` : `/${locale}/${doc.id}/`;
        for (const rawAlias of doc.aliases || []) {
          const alias = String(rawAlias || "").trim().replace(/^\/+|\/+$/g, "");
          if (alias) redirectLines.push(`/${locale}/${alias} ${targetPath} 301`);
        }
      }
    }
    // Root llms.txt points agents to each locale index.
    await writeOutput(ctx.outputDirectory, "llms.txt", renderRootLlmsIndex(config));
    // Root redirects preserve unprefixed legacy URLs without 404.
    const defaultDocs = bilingualData.effectiveByLocale.get(defaultLocale) || [];
    for (const doc of defaultDocs) {
      const docOut = documentOutputPath(doc);
      const targetHref = relativeOutputHref(docOut, path.posix.join(defaultLocale, docOut));
      await writeOutput(ctx.outputDirectory, docOut, renderRedirectHtml(targetHref, doc.title));
    }
  } else {
    await emitSiteArtifacts(ctx, {
      targetDocs: documents,
      targetConfig: config,
      targetDir: ctx.outputDirectory,
      diagrams,
      viewMap,
      logoDataUrl,
      versionNavigation,
      bilingualData,
      assets,
    });
    for (const doc of documents) {
      const targetPath = doc.id === "home" ? "/" : `/${doc.id}/`;
      for (const rawAlias of doc.aliases || []) {
        const alias = String(rawAlias || "").trim().replace(/^\/+|\/+$/g, "");
        if (alias) redirectLines.push(`/${alias} ${targetPath} 301`);
      }
    }
  }
  if (redirectLines.length) {
    await writeOutput(ctx.outputDirectory, "_redirects", redirectLines.join("\n") + "\n");
  }
}
