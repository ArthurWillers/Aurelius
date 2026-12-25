import readline from "node:readline";
import { loadSiteSnapshot } from "./build.mjs";
import { buildDocumentation } from "./versioning.mjs";
import { buildSearchIndex, lookupSearchIndex, normalizeQueryTerm } from "./search-index.mjs";
import { estimateTokens, CHARS_PER_TOKEN } from "./tokens.mjs";
import { resolvePageTypes } from "./schema-types.mjs";
import { stripAudienceBlocks } from "./content.mjs";
import { buildTreeMap } from "./tree-map.mjs";

const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze(["2025-06-18", "2025-03-26", "2024-11-05"]);
const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

const READ_ONLY_ANNOTATIONS = Object.freeze({
  readOnlyHint: true,
  idempotentHint: true,
  destructiveHint: false,
  openWorldHint: false,
});

function invalidParams(message) {
  const error = new Error(message);
  error.code = -32602;
  return error;
}

function isValidRequestId(id) {
  return typeof id === "string" || (typeof id === "number" && Number.isInteger(id));
}

export const MCP_TOOLS = Object.freeze([
  {
    name: "aurelius_tree",
    description: "Return the documentation tree (pages and sections) with type, status, translation status, and estimated token cost per node.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        locale: { type: "string", description: "Locale code (defaults to site default locale)." },
        response_format: { type: "string", enum: ["concise", "detailed"], default: "concise" },
        max_tokens: { type: "integer", description: "Maximum estimated token budget for the response." },
      },
    },
  },
  {
    name: "aurelius_search",
    description: "Search the compact inverted index with diacritic folding, aliases/glossary synonyms, and return ranked document/section matches with token cost.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string", description: "Search query." },
        locale: { type: "string", description: "Locale code." },
        limit: { type: "integer", default: 10 },
        response_format: { type: "string", enum: ["concise", "detailed"], default: "concise" },
      },
    },
  },
  {
    name: "aurelius_read",
    description: "Read 1 to 8 documents or specific sections in clean agent Markdown with fallback metadata and max_tokens truncation.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      required: ["ids"],
      properties: {
        ids: {
          oneOf: [
            { type: "string" },
            { type: "array", items: { type: "string" }, minItems: 1, maxItems: 8 },
          ],
          description: "Document ID or array of 1–8 document IDs.",
        },
        section: { type: "string", description: "Optional section ID to read instead of the full page." },
        locale: { type: "string", description: "Locale code." },
        max_tokens: { type: "integer", default: 4000 },
      },
    },
  },
  {
    name: "aurelius_schema",
    description: "Return declared page types, fields, states, transitions, declarative rules, views, i18n config, and glossary.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "aurelius_check",
    description: "Run deterministic validation and translation parity checks and return structured diagnostics.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        strict: { type: "boolean", default: false },
      },
    },
  },
]);

function truncateWithHint(payload, maxTokens, hint) {
  const serialized = JSON.stringify(payload, null, 2);
  if (!maxTokens || estimateTokens(serialized) <= maxTokens) {
    return payload;
  }
  const maxChars = Math.max(200, maxTokens * CHARS_PER_TOKEN - 160);
  return {
    truncated: true,
    estimatedTokens: estimateTokens(serialized),
    maxTokens,
    hint,
    preview: serialized.slice(0, maxChars) + "\n…",
  };
}

export async function queryTree({ siteRoot, locale = null, responseFormat = "concise", maxTokens = null }) {
  const snap = await loadSiteSnapshot({ siteArgument: siteRoot, locale });
  const result = buildTreeMap({
    documents: snap.documents,
    config: snap.config,
    locale: snap.locale,
    detailed: responseFormat === "detailed",
  });
  return truncateWithHint(result, maxTokens, "Use response_format='concise' or read a single document via aurelius_read.");
}

export async function querySearch({ siteRoot, query, locale = null, limit = 10, responseFormat = "concise" }) {
  const snap = await loadSiteSnapshot({ siteArgument: siteRoot, locale });
  const index = buildSearchIndex(snap.documents, {
    locale: snap.config.i18n ? snap.locale : null,
    glossary: snap.config.glossary || null,
  });
  const docById = new Map(snap.documents.map((doc) => [doc.id, doc]));
  const tokens = String(query || "").split(/\s+/).map(normalizeQueryTerm).filter(Boolean);
  const agg = new Map();

  for (const term of tokens) {
    for (const hit of lookupSearchIndex(index, term)) {
      const key = hit.doc + "\0" + (hit.section || "");
      const existing = agg.get(key);
      if (existing) {
        existing.score += hit.weight;
      } else {
        const doc = docById.get(hit.doc);
        const section = hit.section ? (doc?.sections || []).find((s) => s.id === hit.section) : null;
        const pageTokens = estimateTokens(stripAudienceBlocks(doc?.body || "", "agent"));
        const sectionTokens = section
          ? estimateTokens(stripAudienceBlocks(section.markdown || section.text || "", "agent"))
          : pageTokens;
        const sectionText = section
          ? stripAudienceBlocks(section.markdown || section.text || "", "agent").replace(/\s+/g, " ").trim()
          : stripAudienceBlocks(doc?.description || "", "agent").trim();
        const snippet = sectionText.slice(0, 140) + (sectionText.length > 140 ? "…" : "");
        agg.set(key, {
          doc: hit.doc,
          title: doc?.title || hit.doc,
          locale: snap.locale,
          section: hit.section,
          sectionTitle: section?.title || null,
          headingPath: hit.headingPath || null,
          snippet,
          score: hit.weight,
          sectionEstimatedTokens: sectionTokens,
          pageEstimatedTokens: pageTokens,
          is_fallback: Boolean(doc?.fallback),
          ...(responseFormat === "detailed" ? { href: hit.href, api: hit.api, description: doc?.description || "" } : {}),
        });
      }
    }
  }

  const results = [...agg.values()]
    .sort((a, b) => b.score - a.score || a.doc.localeCompare(b.doc, "en"))
    .slice(0, Math.max(1, Math.min(50, Number(limit) || 10)));

  const suggestions = results.length === 0
    ? {
        hint: "No exact match. Inspect aurelius_tree or llms.txt to browse available pages, or try a glossary alias.",
        aliases: Object.keys(snap.config.glossary || {}).slice(0, 10),
      }
    : undefined;

  return {
    query,
    locale: snap.locale,
    ranking: "weighted inverted index (title=8, tag/alias=6, heading/glossary=5, description=4, preamble=2, body=1) * search_boost",
    resultCount: results.length,
    results,
    ...(suggestions ? { suggestions } : {}),
  };
}

export async function queryRead({ siteRoot, ids, section = null, locale = null, maxTokens = 4000 }) {
  const snap = await loadSiteSnapshot({ siteArgument: siteRoot, locale });
  const docById = new Map(snap.documents.map((doc) => [doc.id, doc]));
  const requestedIds = (Array.isArray(ids) ? ids : [ids]).filter(Boolean).slice(0, 8);
  const documents = [];
  let usedTokens = 0;
  let truncated = false;
  const cap = Number(maxTokens) > 0 ? Number(maxTokens) : 4000;

  for (const id of requestedIds) {
    const doc = docById.get(id);
    if (!doc) {
      documents.push({ id, found: false, error: `Document "${id}" not found in locale "${snap.locale}".` });
      continue;
    }
    let content = stripAudienceBlocks(doc.body || "", "agent").trim();
    let sectionTitle = null;
    if (section) {
      const match = (doc.sections || []).find((s) => s.id === section);
      if (!match) {
        documents.push({ id, section, found: false, error: `Section "${section}" not found in "${id}".` });
        continue;
      }
      sectionTitle = match.title;
      content = stripAudienceBlocks(match.markdown || match.text || "", "agent").trim();
    }
    const cost = estimateTokens(content);
    if (usedTokens + cost > cap && documents.length > 0) {
      truncated = true;
      break;
    }
    if (cost > cap) {
      content = content.slice(0, cap * CHARS_PER_TOKEN) + "\n…";
      truncated = true;
    }
    usedTokens += Math.min(cost, cap);
    documents.push({
      id: doc.id,
      title: doc.title,
      locale: snap.locale,
      type: doc.type,
      status: doc.status,
      is_fallback: Boolean(doc.fallback),
      ...(section ? { section, sectionTitle } : {}),
      estimatedTokens: cost,
      markdown: content,
    });
  }

  return {
    locale: snap.locale,
    estimatedTokens: usedTokens,
    truncated,
    ...(truncated ? { hint: "Response hit max_tokens cap. Request fewer IDs or pass `section` to read a specific section." } : {}),
    documents,
  };
}

export async function querySchema({ siteRoot }) {
  const snap = await loadSiteSnapshot({ siteArgument: siteRoot });
  return {
    apiVersion: 1,
    siteTitle: snap.config.siteTitle,
    language: snap.config.language,
    i18n: snap.config.i18n,
    types: resolvePageTypes(snap.config),
    rules: snap.config.rules || [],
    views: [...snap.views.values()],
    glossary: snap.config.glossary || {},
  };
}

export async function queryCheck({ siteRoot, strict = false }) {
  return buildDocumentation({ site: siteRoot, checkOnly: true, json: true, strict: Boolean(strict), runHooks: false });
}

export async function callMcpTool({ siteRoot, name, args = {} }) {
  switch (name) {
    case "aurelius_tree":
      return queryTree({
        siteRoot,
        locale: args.locale || null,
        responseFormat: args.response_format || "concise",
        maxTokens: args.max_tokens || null,
      });
    case "aurelius_search":
      return querySearch({
        siteRoot,
        query: args.query || "",
        locale: args.locale || null,
        limit: args.limit || 10,
        responseFormat: args.response_format || "concise",
      });
    case "aurelius_read":
      return queryRead({
        siteRoot,
        ids: args.ids,
        section: args.section || null,
        locale: args.locale || null,
        maxTokens: args.max_tokens || 4000,
      });
    case "aurelius_schema":
      return querySchema({ siteRoot });
    case "aurelius_check":
      return queryCheck({ siteRoot, strict: args.strict });
    default:
      throw invalidParams(`Unknown MCP tool: ${name}`);
  }
}

export function startMcpServer({ siteRoot }) {
  const send = (message) => {
    process.stdout.write(JSON.stringify(message) + "\n");
  };

  const handleMessage = async (msg) => {
    if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
      send({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32600,
          message: Array.isArray(msg)
            ? "Invalid Request: batch requests are not supported."
            : "Invalid Request: message must be a JSON object.",
        },
      });
      return;
    }

    if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string" || !msg.method) {
      send({
        jsonrpc: "2.0",
        id: Object.hasOwn(msg, "id") && isValidRequestId(msg.id) ? msg.id : null,
        error: { code: -32600, message: "Invalid Request: expected jsonrpc '2.0' and non-empty string method." },
      });
      return;
    }

    if (!Object.hasOwn(msg, "id") || msg.id === undefined) {
      return;
    }

    if (!isValidRequestId(msg.id)) {
      send({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid Request: request id must be a string or integer, not null." },
      });
      return;
    }

    const { id, method, params } = msg;

    if (params !== undefined && (params === null || typeof params !== "object" || Array.isArray(params))) {
      send({
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: "Invalid params: params must be an object." },
      });
      return;
    }

    if (method === "initialize") {
      const requestedVersion = params?.protocolVersion;
      const protocolVersion =
        typeof requestedVersion === "string" && SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVersion)
          ? requestedVersion
          : LATEST_PROTOCOL_VERSION;
      send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "aurelius", version: "1.0.0" },
        },
      });
      return;
    }

    if (method === "ping") {
      send({ jsonrpc: "2.0", id, result: {} });
      return;
    }

    if (method === "tools/list") {
      send({ jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } });
      return;
    }

    if (method === "tools/call") {
      if (!params || typeof params.name !== "string" || !params.name.trim()) {
        send({
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: "Invalid params: tools/call requires a non-empty string 'name'." },
        });
        return;
      }
      if (params.arguments !== undefined && (params.arguments === null || typeof params.arguments !== "object" || Array.isArray(params.arguments))) {
        send({
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: "Invalid params: 'arguments' must be an object." },
        });
        return;
      }
      try {
        const data = await callMcpTool({
          siteRoot,
          name: params.name,
          args: params.arguments || {},
        });
        send({
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
            isError: false,
          },
        });
      } catch (error) {
        if (error?.code === -32602) {
          send({
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: error.message },
          });
        } else {
          send({
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: String(error?.message || error) }],
              isError: true,
            },
          });
        }
      }
      return;
    }

    send({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  };

  // shortcut: serializes dispatch to avoid racing on build.mjs module globals, upgrade to explicit site context if parallel MCP calls are needed
  let queue = Promise.resolve();

  const processLine = async (trimmed) => {
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch (error) {
      process.stderr.write("[aurelius-mcp] Invalid JSON: " + error.message + "\n");
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error: invalid JSON." } });
      return;
    }
    await handleMessage(msg);
  };

  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    queue = queue.then(() => processLine(trimmed)).catch((err) => {
      process.stderr.write("[aurelius-mcp] " + (err?.stack || err) + "\n");
    });
  });
}
