import path from "node:path";
import { messages, navigationItemIds } from "../config.mjs";
import { documentUsesDiagram } from "../content.mjs";
import { documentOutputPath } from "../projections.mjs";
import { escapeAttribute, escapeHtml, scriptSafeJson } from "../shared.mjs";
import {
  outputHref,
  pageHref,
  relativeOutputHref,
  renderRootVariables,
} from "./context.mjs";
import { mermaidScripts } from "./diagrams-mermaid.mjs";
import { markdownForCopy, renderMarkdown } from "./markdown.mjs";

const awaitReadPlaceholder = "__SITE_CSS__";
const siteJsPlaceholder = "__SITE_JS__";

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

function renderNavigation(currentDocument, documents, config, logoDataUrl) {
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

export function renderHtmlDocument(document, documents, config, context) {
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
    renderNavigation(document, documents, config, context.logoDataUrl),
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

export function replacePlaceholders(html, siteCss, siteJs) {
  return html
    .replace(awaitReadPlaceholder, siteCss)
    .replace(siteJsPlaceholder, "<script>" + siteJs + "</script>");
}

export function renderRedirectHtml(targetHref, title) {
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
