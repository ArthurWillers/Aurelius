import { documentOutputPath } from "./projections.mjs";
import { stripAudienceBlocks } from "./content.mjs";

export const STOPWORDS = Object.freeze([
  // pt-BR
  "a", "as", "o", "os", "ao", "aos", "à", "às",
  "de", "do", "da", "dos", "das",
  "em", "no", "na", "nos", "nas",
  "um", "uma", "uns", "umas",
  "e", "ou", "mas", "se", "que", "por", "para", "com", "sem", "sob", "sobre",
  "entre", "até", "ate", "como", "mais", "menos", "não", "nao", "sim",
  "seu", "sua", "seus", "suas", "ele", "ela", "eles", "elas", "isso", "isto",
  "este", "esta", "esse", "essa", "é", "sao", "são", "foi", "ser", "ter",
  // en
  "the", "an", "and", "or", "but", "if", "of", "to", "in", "on", "at", "by",
  "for", "with", "from", "as", "is", "are", "was", "were", "be", "been", "being",
  "this", "that", "these", "those", "it", "its", "not", "no", "can", "will",
]);

const NORMALIZED_STOPWORDS = new Set(STOPWORDS.map(stripDiacriticsLower));

export const SEARCH_INDEX_WEIGHTS = Object.freeze({
  title: 8,
  tag: 6,
  heading: 5,
  description: 4,
  preamble: 2,
  body: 1,
});

const BODY_WEIGHT_CAP = 3;

function stripDiacriticsLower(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("pt-BR");
}

function splitIdentifierParts(rawToken) {
  return rawToken
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[_-]+|\s+/)
    .map(stripDiacriticsLower)
    .filter(Boolean);
}

/**
 * Normalize a single query term the same way index keys are built.
 */
export function normalizeQueryTerm(term) {
  return stripDiacriticsLower(term)
    .trim()
    .replace(/^[^\p{L}\p{N}_-]+|[^\p{L}\p{N}_-]+$/gu, "");
}

/**
 * Tokenize text into normalized index terms.
 * Code identifiers (camelCase, PascalCase, snake_case, kebab-case) emit both
 * their full normalized form and their individual split parts.
 */
export function tokenizeText(text) {
  const source = String(text || "");
  const matches = source.match(/[\p{L}\p{N}]+(?:[_-][\p{L}\p{N}]+)*/gu) || [];
  const tokens = [];

  for (const raw of matches) {
    const full = stripDiacriticsLower(raw);
    const hasSeparator = /[_-]/.test(raw);
    const hasCamelCase = /[a-z0-9][A-Z]/.test(raw) || /[A-Z]{2,}[a-z]/.test(raw);

    if (full.length >= 2 && !NORMALIZED_STOPWORDS.has(full)) {
      tokens.push(full);
    }

    if (hasSeparator || hasCamelCase) {
      for (const part of splitIdentifierParts(raw)) {
        if (part.length >= 2 && part !== full && !NORMALIZED_STOPWORDS.has(part)) {
          tokens.push(part);
        }
      }
    }
  }

  return tokens;
}

function addWeightedTerms(termMap, docId, sectionId, tokens, weightPerToken, cap = Infinity, boost = 1) {
  const counts = new Map();
  for (const token of tokens) {
    counts.set(token, (counts.get(token) || 0) + 1);
  }
  for (const [token, count] of counts.entries()) {
    const delta = Math.round(Math.min(count * weightPerToken, cap) * boost * 100) / 100;
    if (delta <= 0) continue;
    let postings = termMap.get(token);
    if (!postings) {
      postings = new Map();
      termMap.set(token, postings);
    }
    const key = docId + "\0" + (sectionId || "");
    const existing = postings.get(key);
    if (existing) {
      existing.weight += delta;
    } else {
      postings.set(key, {
        doc: docId,
        section: sectionId || null,
        weight: delta,
      });
    }
  }
}

export function buildSearchIndex(documents, options = {}) {
  const locale = options?.locale || null;
  const glossary = options?.glossary || null;
  const termMap = new Map();
  const sortedDocs = [...documents]
    .filter((document) => !document.searchExclude)
    .sort((left, right) => left.id.localeCompare(right.id, "en"));
  const docEntries = sortedDocs.map((document) => ({
    id: document.id,
    api: "api/documents/" + document.id + ".json",
    href: documentOutputPath(document),
  }));
  const docIndexById = new Map(docEntries.map((entry, idx) => [entry.id, idx]));

  const sectionSet = new Set();
  const sectionPaths = {};
  for (const document of sortedDocs) {
    const boost = Number.isFinite(document.searchBoost) && document.searchBoost > 0 ? document.searchBoost : 1;
    for (const section of document.sections || []) {
      if (section.id) {
        sectionSet.add(section.id);
        if (section.headingPath?.length && !sectionPaths[section.id]) {
          sectionPaths[section.id] = section.headingPath;
        }
      }
    }

    addWeightedTerms(termMap, document.id, null, new Set(tokenizeText(document.title)), SEARCH_INDEX_WEIGHTS.title, Infinity, boost);
    for (const tag of document.tags || []) {
      addWeightedTerms(termMap, document.id, null, new Set(tokenizeText(tag)), SEARCH_INDEX_WEIGHTS.tag, Infinity, boost);
    }
    const pageAliases = [...(document.aliases || []), ...(document.synonyms || [])];
    for (const alias of pageAliases) {
      addWeightedTerms(termMap, document.id, null, new Set(tokenizeText(alias)), SEARCH_INDEX_WEIGHTS.tag, Infinity, boost);
    }
    addWeightedTerms(
      termMap,
      document.id,
      null,
      new Set(tokenizeText(document.description)),
      SEARCH_INDEX_WEIGHTS.description,
      Infinity,
      boost,
    );
    if (document.preamble) {
      addWeightedTerms(
        termMap,
        document.id,
        null,
        tokenizeText(stripAudienceBlocks(document.preamble, "agent")),
        SEARCH_INDEX_WEIGHTS.preamble,
        BODY_WEIGHT_CAP,
        boost,
      );
    }

    for (const section of document.sections || []) {
      const sectionBody = stripAudienceBlocks(section.markdown || section.text || "", "agent");
      addWeightedTerms(
        termMap,
        document.id,
        section.id,
        new Set(tokenizeText(section.title)),
        SEARCH_INDEX_WEIGHTS.heading,
        Infinity,
        boost,
      );
      addWeightedTerms(
        termMap,
        document.id,
        section.id,
        tokenizeText(sectionBody),
        SEARCH_INDEX_WEIGHTS.body,
        BODY_WEIGHT_CAP,
        boost,
      );
      if (glossary && typeof glossary === "object") {
        const sectionTextNorm = stripDiacriticsLower((section.title || "") + " " + sectionBody);
        for (const [canonical, def] of Object.entries(glossary)) {
          const synonyms = Array.isArray(def) ? def : Array.isArray(def?.synonyms) ? def.synonyms : [];
          const translatedTerms = !Array.isArray(def) && def?.translations && typeof def.translations === "object"
            ? Object.values(def.translations).filter((v) => typeof v === "string")
            : [];
          const group = [canonical, ...synonyms, ...translatedTerms];
          const groupNorm = group.map(stripDiacriticsLower).filter(Boolean);
          if (groupNorm.some((term) => sectionTextNorm.includes(term))) {
            addWeightedTerms(
              termMap,
              document.id,
              section.id,
              groupNorm.flatMap(tokenizeText),
              SEARCH_INDEX_WEIGHTS.heading,
              SEARCH_INDEX_WEIGHTS.heading,
              boost,
            );
          }
        }
      }
    }
  }

  const sections = [...sectionSet].sort((left, right) => left.localeCompare(right, "en"));
  const sectionIndexById = new Map(sections.map((id, idx) => [id, idx]));

  const terms = {};
  const sortedTerms = [...termMap.keys()].sort((left, right) => left.localeCompare(right, "en"));
  for (const term of sortedTerms) {
    const postings = [...termMap.get(term).values()].sort(
      (left, right) =>
        right.weight - left.weight ||
        left.doc.localeCompare(right.doc, "en") ||
        String(left.section || "").localeCompare(String(right.section || ""), "en"),
    );
    terms[term] = postings.map((posting) => [
      docIndexById.get(posting.doc),
      posting.section ? sectionIndexById.get(posting.section) : -1,
      posting.weight,
    ]);
  }

  return {
    apiVersion: 1,
    ...(locale ? { locale } : {}),
    normalization: {
      diacritics: "stripped",
      case: "lower",
      identifiers: "full-and-split (camelCase, snake_case, kebab-case)",
      stopwords: [...STOPWORDS],
    },
    weights: { ...SEARCH_INDEX_WEIGHTS },
    postingFormat: "[docIndex, sectionIndex (-1 = document), weight]",
    documents: docEntries,
    sections,
    sectionPaths,
    terms,
  };
}

/**
 * Look up a query term in a compact search index and resolve tuple postings
 * back to document and section references.
 */
export function lookupSearchIndex(index, term) {
  const key = normalizeQueryTerm(term);
  if (!key || !index?.terms?.[key]) return [];
  return index.terms[key].map(([docIndex, sectionIndex, weight]) => {
    const document = index.documents[docIndex];
    const section = sectionIndex >= 0 ? index.sections[sectionIndex] : null;
    const headingPath = section && index.sectionPaths?.[section] ? index.sectionPaths[section] : null;
    return {
      doc: document.id,
      api: document.api,
      href: document.href,
      section,
      ...(headingPath ? { headingPath } : {}),
      weight,
    };
  });
}
