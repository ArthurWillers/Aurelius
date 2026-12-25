import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkI18nParity, readI18nLock, updateI18nLock } from "./i18n.mjs";
import { runHooks } from "./hooks.mjs";
import { analyzeTokenCost, formatTokenReport } from "./tokens.mjs";
import { applyIssueSeverities, findBacklinks, validate } from "./validation.mjs";
import { readViews } from "./views.mjs";
import { renderLlmsIndex, renderManifestJson } from "./build/agent-artifacts.mjs";
import {
  assertSafeOutputDirectory,
  createSiteContext,
  ensureExists,
  frameworkRoot,
  logoMimeType,
  optionValue,
  resolveSiteSource,
  withOutputDirectory,
} from "./build/context.mjs";
import { emitBuildOutput } from "./build/emit.mjs";
import { initializeDocumentation } from "./build/init.mjs";
import {
  issueFromError,
  readBilingualDocuments,
  readDiagrams,
  readDocuments,
  readSiteConfig,
} from "./build/loader.mjs";
import { markdownForCopy } from "./build/markdown.mjs";

async function collectCheckIssues(ctx, { documents, diagrams, config, bilingualData, strict }) {
  const issues = await validate(documents, diagrams, config, ctx.siteRoot, { collect: true });
  let i18nReport = null;
  if (bilingualData) {
    const lock = await readI18nLock(ctx.siteRoot, config.i18n.defaultLocale);
    const parity = checkI18nParity({
      documentsByLocale: bilingualData.documentsByLocale,
      config,
      lock,
    });
    issues.push(...parity.issues);
    i18nReport = parity.report;
  }
  return {
    issues: applyIssueSeverities(issues, config, { strict }),
    i18nReport,
  };
}

async function build({
  siteRoot: siteRootOverride,
  checkOnly = process.argv.includes("--check"),
  json = false,
  strict = false,
  runHooks: shouldRunHooks = true,
  versionNavigation = null,
} = {}) {
  const resolvedSiteInput = siteRootOverride || optionValue("--site");
  const baseCtx = createSiteContext(resolvedSiteInput);
  const config = await readSiteConfig(baseCtx);
  const runtimeDirectory = config.framework?.runtime
    ? path.resolve(baseCtx.siteRoot, config.framework.runtime)
    : path.join(frameworkRoot, "runtime");
  const ctx = withOutputDirectory(baseCtx, config.outputDirectory || "dist");
  await assertSafeOutputDirectory(ctx, runtimeDirectory);

  const bilingualData = config.i18n ? await readBilingualDocuments(ctx, config) : null;
  const [
    documents,
    diagrams,
    viewMap,
    siteCss,
    rawSiteJs,
    diagramCss,
    mermaidJs,
    editorialMermaidJs,
    geometryJs,
    viewportJs,
  ] = await Promise.all([
    bilingualData
      ? Promise.resolve(bilingualData.effectiveByLocale.get(config.i18n.defaultLocale) || [])
      : readDocuments(ctx),
    readDiagrams(ctx),
    readViews(ctx.siteRoot),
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

  const logoSource = resolveSiteSource(ctx, config.brand.logoSource, "brand.logoSource");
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
  const hookContext = { siteRoot: ctx.siteRoot, outputDirectory: ctx.outputDirectory };

  if (checkOnly && json) {
    const hookResults = shouldRunHooks
      ? [...runHooks("beforeCheck", config, hookContext)]
      : [];
    const { issues, i18nReport } = await collectCheckIssues(ctx, {
      documents,
      diagrams,
      config,
      bilingualData,
      strict,
    });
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
      hookResults.push(...runHooks("afterCheck", config, hookContext));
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
    if (shouldRunHooks) runHooks("beforeCheck", config, hookContext);
    const { issues, i18nReport } = await collectCheckIssues(ctx, {
      documents,
      diagrams,
      config,
      bilingualData,
      strict,
    });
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
    if (shouldRunHooks) runHooks("afterCheck", config, hookContext);
    return;
  }

  if (shouldRunHooks) runHooks("beforeBuild", config, hookContext);

  {
    const buildIssues = applyIssueSeverities(
      await validate(documents, diagrams, config, ctx.siteRoot, { collect: true }),
      config,
      { strict: false },
    );
    const buildErrors = buildIssues.filter((issue) => issue.severity !== "warning");
    if (buildErrors.length) throw new Error(buildErrors[0].message);
  }

  await emitBuildOutput(ctx, {
    config,
    documents,
    diagrams,
    viewMap,
    bilingualData,
    logoDataUrl,
    versionNavigation,
    assets: {
      siteCss,
      siteJs,
      diagramCss,
      mermaidJs,
      editorialMermaidJs,
    },
  });

  console.log(
    "Documentation built in " + path.relative(process.cwd(), ctx.outputDirectory),
  );
  if (shouldRunHooks) runHooks("afterBuild", config, hookContext);
}

export async function syncI18n({ siteArgument, docId = null, locale = null, sectionId = null, ack = false }) {
  if (!siteArgument) {
    throw new Error("Specify a site: aurelius i18n " + (ack ? "ack" : "sync") + " --site path/to/site");
  }
  const ctx = createSiteContext(siteArgument);
  const config = await readSiteConfig(ctx);
  if (!config.i18n) {
    throw new Error("Site does not declare `i18n` in site.config.json.");
  }
  const { documentsByLocale } = await readBilingualDocuments(ctx, config);
  return await updateI18nLock({ siteRoot: ctx.siteRoot, config, documentsByLocale, docId, locale, sectionId, ack });
}

export async function loadSiteSnapshot({ siteArgument, locale = null }) {
  const ctx = createSiteContext(siteArgument);
  const config = await readSiteConfig(ctx);
  const bilingualData = config.i18n ? await readBilingualDocuments(ctx, config) : null;
  const activeLocale = config.i18n ? (locale || config.i18n.defaultLocale) : config.language;
  const documents = bilingualData
    ? bilingualData.effectiveByLocale.get(activeLocale) || []
    : await readDocuments(ctx);
  const views = await readViews(ctx.siteRoot);
  return { siteRoot: ctx.siteRoot, config, locale: activeLocale, documents, bilingualData, views };
}

export async function backlinksForDocument({ siteArgument, targetId }) {
  if (!siteArgument || !targetId) {
    throw new Error("Specify a document and site: aurelius backlinks <docId> --site path/to/site");
  }
  const ctx = createSiteContext(siteArgument);
  const config = await readSiteConfig(ctx);
  const docs = config.i18n
    ? (await readBilingualDocuments(ctx, config)).effectiveByLocale.get(config.i18n.defaultLocale) || []
    : await readDocuments(ctx);
  return findBacklinks({ documents: docs, targetId });
}

export {
  build as buildSiteDocumentation,
  build as buildDocumentation,
  createSiteContext,
  initializeDocumentation,
  issueFromError,
};

const invokedDirectly =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  build().catch((error) => {
    console.error("Falha no build da documentação:\n" + error.stack);
    process.exitCode = 1;
  });
}
