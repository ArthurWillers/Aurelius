import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { loadSiteSnapshot } from "./build.mjs";
import { buildDocumentation } from "./versioning.mjs";
import { buildSearchIndex, lookupSearchIndex, normalizeQueryTerm } from "./search-index.mjs";
import { estimateTokens, CHARS_PER_TOKEN } from "./tokens.mjs";
import { resolvePageTypes } from "./schema-types.mjs";
import { stripAudienceBlocks } from "./content.mjs";
import { buildTreeMap } from "./tree-map.mjs";

const { version: SERVER_VERSION } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);

const MODERN_PROTOCOL_VERSION = "2026-07-28";
const LEGACY_PROTOCOL_VERSIONS = Object.freeze(["2025-06-18", "2025-03-26", "2024-11-05"]);
const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([MODERN_PROTOCOL_VERSION, ...LEGACY_PROTOCOL_VERSIONS]);
const LATEST_LEGACY_PROTOCOL_VERSION = LEGACY_PROTOCOL_VERSIONS[0];
const META_PROTOCOL_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";
const SERVER_INFO = Object.freeze({ name: "aurelius", version: SERVER_VERSION });
const STATIC_CACHE_TTL_MS = 300000;
const MAX_LINE_BYTES = 1024 * 1024;

function modernMeta() {
  return {
    [META_PROTOCOL_VERSION]: MODERN_PROTOCOL_VERSION,
    [META_SERVER_INFO]: SERVER_INFO,
  };
}
const MAX_TOKENS_MIN = 1;
const MAX_TOKENS_MAX = 200000;
const SEARCH_LIMIT_MIN = 1;
const SEARCH_LIMIT_MAX = 50;
const READ_IDS_MAX = 8;
const RESPONSE_FORMATS = Object.freeze(["concise", "detailed"]);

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

function sanitizeErrorMessage(error, siteRoot) {
  let text = String(error?.message || error);
  if (!siteRoot) return text;
  const resolved = path.resolve(siteRoot);
  const candidates = new Set([resolved]);
  try {
    candidates.add(realpathSync(resolved));
  } catch {}
  for (const root of candidates) {
    const withSep = root.endsWith(path.sep) ? root : root + path.sep;
    text = text.replaceAll(withSep, "").replaceAll(root, ".");
  }
  return text;
}

function assertOptionalNonEmptyString(args, field) {
  const value = args[field];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim()) {
    throw invalidParams(`Invalid argument '${field}': expected a non-empty string.`);
  }
  return value;
}

function assertRequiredNonEmptyString(args, field) {
  const value = args[field];
  if (typeof value !== "string" || !value.trim()) {
    throw invalidParams(`Invalid argument '${field}': expected a non-empty string.`);
  }
  return value;
}

function assertOptionalEnum(args, field, allowed) {
  const value = args[field];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !allowed.includes(value)) {
    throw invalidParams(`Invalid argument '${field}': expected one of ${allowed.map((item) => `"${item}"`).join(", ")}.`);
  }
  return value;
}

function assertOptionalIntRange(args, field, min, max) {
  const value = args[field];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw invalidParams(`Invalid argument '${field}': expected an integer between ${min} and ${max}.`);
  }
  return value;
}

function assertOptionalBoolean(args, field) {
  const value = args[field];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") {
    throw invalidParams(`Invalid argument '${field}': expected a boolean.`);
  }
  return value;
}

function assertReadIds(args) {
  const value = args.ids;
  if (typeof value === "string") {
    if (!value.trim()) {
      throw invalidParams("Invalid argument 'ids': expected a non-empty string or an array of 1 to 8 non-empty strings.");
    }
    return value;
  }
  if (!Array.isArray(value) || value.length < 1 || value.length > READ_IDS_MAX) {
    throw invalidParams(`Invalid argument 'ids': expected a non-empty string or an array of 1 to ${READ_IDS_MAX} non-empty strings.`);
  }
  if (value.some((item) => typeof item !== "string" || !item.trim())) {
    throw invalidParams(`Invalid argument 'ids': expected every item to be a non-empty string.`);
  }
  return value;
}

export const MCP_TOOLS = Object.freeze([
  {
    name: "aurelius_tree",
    description: "Return the documentation tree (pages and sections) with type, status, translation status, and estimated token cost per node.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        locale: { type: "string", minLength: 1, description: "Locale code (defaults to site default locale)." },
        response_format: { type: "string", enum: ["concise", "detailed"], default: "concise" },
        max_tokens: { type: "integer", minimum: MAX_TOKENS_MIN, maximum: MAX_TOKENS_MAX, description: "Maximum estimated token budget for the response." },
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
        query: { type: "string", minLength: 1, description: "Search query." },
        locale: { type: "string", minLength: 1, description: "Locale code." },
        limit: { type: "integer", minimum: SEARCH_LIMIT_MIN, maximum: SEARCH_LIMIT_MAX, default: 10 },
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
            { type: "string", minLength: 1 },
            { type: "array", items: { type: "string", minLength: 1 }, minItems: 1, maxItems: READ_IDS_MAX },
          ],
          description: "Document ID or array of 1–8 document IDs.",
        },
        section: { type: "string", minLength: 1, description: "Optional section ID to read instead of the full page." },
        locale: { type: "string", minLength: 1, description: "Locale code." },
        max_tokens: { type: "integer", minimum: MAX_TOKENS_MIN, maximum: MAX_TOKENS_MAX, default: 4000 },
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
  if (!Number.isFinite(maxTokens) || maxTokens <= 0 || estimateTokens(serialized) <= maxTokens) {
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

function isReadableDocument(doc) {
  if (!doc || doc.draft) return false;
  if (String(doc.visibility || "").toLowerCase() !== "public") return false;
  const segments = String(doc.sourcePath || "").split(/[/\\]/);
  return !segments.some((segment) => segment.startsWith("."));
}

export async function queryTree({ siteRoot, locale = null, responseFormat = "concise", maxTokens = null }) {
  const snap = await loadSiteSnapshot({ siteArgument: siteRoot, locale });
  const readableDocs = snap.documents.filter(isReadableDocument);
  const result = buildTreeMap({
    documents: readableDocs,
    config: snap.config,
    locale: snap.locale,
    detailed: responseFormat === "detailed",
  });
  return truncateWithHint(result, maxTokens, "Use response_format='concise' or read a single document via aurelius_read.");
}

export async function querySearch({ siteRoot, query, locale = null, limit = 10, responseFormat = "concise" }) {
  const snap = await loadSiteSnapshot({ siteArgument: siteRoot, locale });
  const readableDocs = snap.documents.filter(isReadableDocument);
  const index = buildSearchIndex(readableDocs, {
    locale: snap.config.i18n ? snap.locale : null,
    glossary: snap.config.glossary || null,
  });
  const docById = new Map(readableDocs.map((doc) => [doc.id, doc]));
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
  const readableDocs = snap.documents.filter(isReadableDocument);
  const docById = new Map(readableDocs.map((doc) => [doc.id, doc]));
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
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw invalidParams("Invalid params: 'arguments' must be an object.");
  }
  switch (name) {
    case "aurelius_tree": {
      const locale = assertOptionalNonEmptyString(args, "locale") ?? null;
      const responseFormat = assertOptionalEnum(args, "response_format", RESPONSE_FORMATS) ?? "concise";
      const maxTokens = assertOptionalIntRange(args, "max_tokens", MAX_TOKENS_MIN, MAX_TOKENS_MAX) ?? null;
      return queryTree({ siteRoot, locale, responseFormat, maxTokens });
    }
    case "aurelius_search": {
      const query = assertRequiredNonEmptyString(args, "query");
      const locale = assertOptionalNonEmptyString(args, "locale") ?? null;
      const limit = assertOptionalIntRange(args, "limit", SEARCH_LIMIT_MIN, SEARCH_LIMIT_MAX) ?? 10;
      const responseFormat = assertOptionalEnum(args, "response_format", RESPONSE_FORMATS) ?? "concise";
      return querySearch({ siteRoot, query, locale, limit, responseFormat });
    }
    case "aurelius_read": {
      const ids = assertReadIds(args);
      const section = assertOptionalNonEmptyString(args, "section") ?? null;
      const locale = assertOptionalNonEmptyString(args, "locale") ?? null;
      const maxTokens = assertOptionalIntRange(args, "max_tokens", MAX_TOKENS_MIN, MAX_TOKENS_MAX) ?? 4000;
      return queryRead({ siteRoot, ids, section, locale, maxTokens });
    }
    case "aurelius_schema":
      return querySchema({ siteRoot });
    case "aurelius_check": {
      const strict = assertOptionalBoolean(args, "strict") ?? false;
      return queryCheck({ siteRoot, strict });
    }
    default:
      throw invalidParams(`Unknown MCP tool: ${name}`);
  }
}

export function startMcpServer({ siteRoot }) {
  let legacyInitialized = false;
  const cancelledIds = new Set();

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

    if (params && Object.hasOwn(params, "_meta")) {
      const meta = params._meta;
      if (meta === null || typeof meta !== "object" || Array.isArray(meta)) {
        send({
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: "Invalid params: '_meta' must be an object." },
        });
        return;
      }
    }

    let era = "legacy";
    if (params?._meta && Object.hasOwn(params._meta, META_PROTOCOL_VERSION)) {
      const requested = params._meta[META_PROTOCOL_VERSION];
      if (requested === MODERN_PROTOCOL_VERSION) {
        era = "modern";
      } else {
        send({
          jsonrpc: "2.0",
          id,
          error: {
            code: -32022,
            message: `Unsupported protocol version. Supported modern version: ${MODERN_PROTOCOL_VERSION}.`,
            data: { supported: [MODERN_PROTOCOL_VERSION], requested },
          },
        });
        return;
      }
    } else if (method === "server/discover") {
      era = "modern";
    }

    if (method === "server/discover") {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          resultType: "complete",
          supportedVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
          tools: MCP_TOOLS,
          ttlMs: STATIC_CACHE_TTL_MS,
          cacheScope: "private",
          _meta: modernMeta(),
        },
      });
      return;
    }

    if (method === "initialize") {
      if (era === "modern") {
        send({
          jsonrpc: "2.0",
          id,
          error: {
            code: -32601,
            message: "Method not found: 'initialize' is only for legacy MCP; use 'server/discover' or stateless requests with _meta.",
          },
        });
        return;
      }
      let protocolVersion = LATEST_LEGACY_PROTOCOL_VERSION;
      if (params && Object.hasOwn(params, "protocolVersion") && params.protocolVersion !== undefined) {
        const requestedVersion = params.protocolVersion;
        if (typeof requestedVersion !== "string" || !LEGACY_PROTOCOL_VERSIONS.includes(requestedVersion)) {
          send({
            jsonrpc: "2.0",
            id,
            error: {
              code: -32602,
              message: `Unsupported protocol version. Supported legacy versions: ${LEGACY_PROTOCOL_VERSIONS.join(", ")} (or use ${MODERN_PROTOCOL_VERSION} stateless via params._meta['${META_PROTOCOL_VERSION}']).`,
              data: { supported: [...LEGACY_PROTOCOL_VERSIONS], requested: requestedVersion },
            },
          });
          return;
        }
        protocolVersion = requestedVersion;
      }
      legacyInitialized = true;
      send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      });
      return;
    }

    if (method === "ping") {
      if (era === "modern") {
        send({
          jsonrpc: "2.0",
          id,
          error: {
            code: -32601,
            message: `Method not found: ping is not supported in protocol version ${MODERN_PROTOCOL_VERSION}.`,
          },
        });
        return;
      }
      send({ jsonrpc: "2.0", id, result: {} });
      return;
    }

    if (era === "legacy" && !legacyInitialized) {
      send({
        jsonrpc: "2.0",
        id,
        error: {
          code: -32002,
          message: `Server not initialized. Call 'initialize' for legacy MCP (${LEGACY_PROTOCOL_VERSIONS.join(", ")}), or pass params._meta['${META_PROTOCOL_VERSION}'] = '${MODERN_PROTOCOL_VERSION}' for stateless MCP (call 'server/discover' to inspect capabilities).`,
          data: { supportedVersions: [...SUPPORTED_PROTOCOL_VERSIONS] },
        },
      });
      return;
    }

    if (method === "tools/list") {
      const result = era === "modern"
        ? {
            resultType: "complete",
            tools: MCP_TOOLS,
            ttlMs: STATIC_CACHE_TTL_MS,
            cacheScope: "private",
            _meta: modernMeta(),
          }
        : { tools: MCP_TOOLS };
      send({ jsonrpc: "2.0", id, result });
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
        const result = {
          content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
          isError: false,
          ...(era === "modern" ? { resultType: "complete", _meta: modernMeta() } : {}),
        };
        send({
          jsonrpc: "2.0",
          id,
          result,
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
              content: [{ type: "text", text: sanitizeErrorMessage(error, siteRoot) }],
              isError: true,
              ...(era === "modern" ? { resultType: "complete", _meta: modernMeta() } : {}),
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
    const id = msg && !Array.isArray(msg) && isValidRequestId(msg.id) ? msg.id : undefined;
    if (id !== undefined && cancelledIds.has(id)) {
      cancelledIds.delete(id);
      return;
    }
    try {
      await handleMessage(msg);
    } finally {
      if (id !== undefined) cancelledIds.delete(id);
    }
  };

  const isCancelNotification = (msg) =>
    Boolean(
      msg &&
      typeof msg === "object" &&
      !Array.isArray(msg) &&
      msg.jsonrpc === "2.0" &&
      msg.method === "notifications/cancelled" &&
      (!Object.hasOwn(msg, "id") || msg.id === undefined),
    );

  const enqueueLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const peek = JSON.parse(trimmed);
      if (isCancelNotification(peek)) {
        if (isValidRequestId(peek.params?.requestId)) {
          cancelledIds.add(peek.params.requestId);
        }
        return;
      }
    } catch {
      // Fall through so processLine emits the -32700 parse error in queue order.
    }
    queue = queue.then(() => processLine(trimmed)).catch((err) => {
      process.stderr.write("[aurelius-mcp] " + (err?.stack || err) + "\n");
    });
  };

  const enqueueOversizedError = () => {
    queue = queue.then(() => {
      send({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32600,
          message: `Invalid Request: message exceeds maximum line size of ${MAX_LINE_BYTES} bytes.`,
        },
      });
    }).catch((err) => {
      process.stderr.write("[aurelius-mcp] " + (err?.stack || err) + "\n");
    });
  };

  let pending = Buffer.alloc(0);
  let discardingOversizedLine = false;

  process.stdin.on("data", (chunk) => {
    let data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
    let offset = 0;

    while (offset < data.length) {
      const newlineIndex = data.indexOf(0x0a, offset);

      if (discardingOversizedLine) {
        if (newlineIndex === -1) return;
        discardingOversizedLine = false;
        offset = newlineIndex + 1;
        continue;
      }

      if (newlineIndex === -1) {
        const rest = data.subarray(offset);
        if (pending.length + rest.length > MAX_LINE_BYTES) {
          pending = Buffer.alloc(0);
          discardingOversizedLine = true;
          enqueueOversizedError();
          return;
        }
        pending = pending.length === 0 ? Buffer.from(rest) : Buffer.concat([pending, rest]);
        return;
      }

      const slice = data.subarray(offset, newlineIndex);
      if (pending.length + slice.length > MAX_LINE_BYTES) {
        pending = Buffer.alloc(0);
        enqueueOversizedError();
      } else {
        const lineBuf = pending.length === 0 ? slice : Buffer.concat([pending, slice]);
        pending = Buffer.alloc(0);
        enqueueLine(lineBuf.toString("utf8"));
      }
      offset = newlineIndex + 1;
    }
  });

  process.stdin.on("end", () => {
    if (!discardingOversizedLine && pending.length > 0) {
      const tail = pending.toString("utf8");
      pending = Buffer.alloc(0);
      enqueueLine(tail);
    }
  });
}
