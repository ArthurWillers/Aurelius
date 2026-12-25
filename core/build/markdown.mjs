import path from "node:path";
import { messages } from "../config.mjs";
import {
  createHeadingSlugger,
  parseHeadingTextAndId,
  plainHeading,
  safeAssetPath,
  stripAudienceBlocks,
} from "../content.mjs";
import {
  renderRendererGallery,
  rendererGalleryMarkdown,
} from "../diagrams/gallery.mjs";
import { projectDiagramMarkdown } from "../projections.mjs";
import { escapeAttribute, escapeHtml, slugify } from "../shared.mjs";
import {
  evaluateView,
  renderViewHtml,
  renderViewMarkdown,
  resolveLiveRef,
} from "../views.mjs";
import { outputHref, pageHref } from "./context.mjs";
import { renderArchitectureFigure, renderCanvasFigure } from "./diagrams.mjs";
import { mermaidSourceLabel } from "./diagrams-mermaid.mjs";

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
          tag +
          ">",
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

export function renderMarkdown(document, context) {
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
      if (!diagram) {
        throw new Error("Token aponta para diagrama ausente: " + token[2]);
      }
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

export function markdownForCopy(document, context) {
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
