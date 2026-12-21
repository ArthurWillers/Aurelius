import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { escapeAttribute, escapeHtml } from "./shared.mjs";

export async function readViews(siteRoot) {
  const viewsDir = path.join(siteRoot, "views");
  const viewMap = new Map();
  let entries;
  try {
    entries = await readdir(viewsDir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return viewMap;
    throw error;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const raw = JSON.parse(await readFile(path.join(viewsDir, entry.name), "utf8"));
    const id = raw.id || path.basename(entry.name, ".json");
    viewMap.set(id, { ...raw, id });
  }
  return viewMap;
}

function deriveStatus(doc, spec) {
  if (!spec || typeof spec !== "object") return doc.status || "";
  const rules = Array.isArray(spec.rules) ? spec.rules : [];
  for (const rule of rules) {
    if (!rule?.when || typeof rule.when !== "object") continue;
    const matches = Object.entries(rule.when).every(([key, expected]) => {
      const actual = doc[key];
      if (Array.isArray(actual)) return actual.includes(expected);
      return String(actual ?? "") === String(expected);
    });
    if (matches) return rule.value;
  }
  return spec.default ?? doc.status ?? "";
}

export function evaluateView(view, documents) {
  const filter = view.filter && typeof view.filter === "object" ? view.filter : {};
  let rows = documents.filter((doc) =>
    Object.entries(filter).every(([key, expected]) => {
      const actual = doc[key];
      if (Array.isArray(actual)) return actual.includes(expected);
      return String(actual ?? "") === String(expected);
    }),
  );

  rows = rows.map((doc) => ({
    ...doc,
    derivedStatus: deriveStatus(doc, view.deriveStatus),
  }));

  if (view.sort?.field) {
    const field = view.sort.field;
    const dir = String(view.sort.order || "asc").toLowerCase() === "desc" ? -1 : 1;
    rows.sort((left, right) => {
      const a = String(left[field] ?? "");
      const b = String(right[field] ?? "");
      return a.localeCompare(b, "en") * dir;
    });
  }

  return rows;
}

export function renderViewHtml(view, rows, fromDocId, pageHref) {
  const columns = Array.isArray(view.columns) && view.columns.length
    ? view.columns
    : ["id", "title", "status", "derivedStatus"];
  const headerCells = columns.map((col) => "<th>" + escapeHtml(col) + "</th>").join("");
  const bodyRows = rows.map((row) => {
    const cells = columns.map((col) => {
      const value = Array.isArray(row[col]) ? row[col].join(", ") : String(row[col] ?? "");
      if (col === "title" || col === "id") {
        return '<td><a href="' + escapeAttribute(pageHref(fromDocId, row.id)) + '">' + escapeHtml(value) + "</a></td>";
      }
      return "<td>" + escapeHtml(value) + "</td>";
    }).join("");
    return "<tr>" + cells + "</tr>";
  }).join("");
  const caption = view.title ? "<caption>" + escapeHtml(view.title) + "</caption>" : "";
  return '<div class="table-wrap"><table class="aurelius-view">' + caption +
    "<thead><tr>" + headerCells + "</tr></thead><tbody>" + bodyRows + "</tbody></table></div>";
}

export function renderViewMarkdown(view, rows) {
  const columns = Array.isArray(view.columns) && view.columns.length
    ? view.columns
    : ["id", "title", "status", "derivedStatus"];
  const lines = [];
  if (view.title) lines.push("### " + view.title, "");
  lines.push("| " + columns.join(" | ") + " |");
  lines.push("| " + columns.map(() => "---").join(" | ") + " |");
  for (const row of rows) {
    const cells = columns.map((col) => {
      const value = Array.isArray(row[col]) ? row[col].join(", ") : String(row[col] ?? "");
      if (col === "title") return `[${value}](doc:${row.id})`;
      return value.replace(/\|/g, "\\|");
    });
    lines.push("| " + cells.join(" | ") + " |");
  }
  return lines.join("\n");
}

export function resolveLiveRef(refExpr, documentMap, { format = "html", fromDocId = null, pageHref = null } = {}) {
  const dot = String(refExpr || "").indexOf(".");
  if (dot < 1) return null;
  const docId = refExpr.slice(0, dot).trim();
  const field = refExpr.slice(dot + 1).trim();
  const doc = documentMap?.get(docId);
  if (!doc) return null;
  const raw = doc[field];
  if (raw === undefined || raw === null) return null;
  const value = Array.isArray(raw) ? raw.join(", ") : String(raw);
  if (format === "markdown") {
    return `[${doc.title} (${field}: ${value})](doc:${doc.id})`;
  }
  const href = fromDocId && pageHref ? pageHref(fromDocId, doc.id) : doc.id;
  return '<a class="live-ref" href="' + escapeAttribute(href) + '" title="' +
    escapeAttribute(doc.title + " · " + field) + '">' + escapeHtml(value) + "</a>";
}
