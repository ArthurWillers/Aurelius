import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export const CACHE_VERSION = 1;
export const INDEX_CACHE_RELATIVE_PATH = ".aurelius/index-cache.json";

export function indexCachePath(siteRoot) {
  return path.join(siteRoot, ".aurelius", "index-cache.json");
}

export function hashDocumentsForCache(documents, config = null) {
  const hash = createHash("sha256");
  hash.update(String(CACHE_VERSION) + "\n");
  hash.update(JSON.stringify(config?.glossary || {}) + "\n");
  const sorted = [...documents].sort((a, b) => a.id.localeCompare(b.id, "en"));
  for (const doc of sorted) {
    hash.update(
      JSON.stringify([
        doc.id,
        doc.title,
        doc.description,
        doc.tags || [],
        doc.aliases || [],
        doc.synonyms || [],
        doc.searchExclude || false,
        doc.searchBoost || 1,
        doc.body || "",
      ]) + "\n",
    );
  }
  return hash.digest("hex");
}

export async function readIndexCache(siteRoot) {
  try {
    const raw = JSON.parse(await readFile(indexCachePath(siteRoot), "utf8"));
    if (!raw || raw.version !== CACHE_VERSION || typeof raw.entries !== "object" || !raw.entries) {
      return { version: CACHE_VERSION, entries: {}, invalidated: true };
    }
    return { version: CACHE_VERSION, entries: raw.entries, invalidated: false };
  } catch (error) {
    if (error?.code === "ENOENT") {
      return { version: CACHE_VERSION, entries: {}, invalidated: false };
    }
    // Corrupt JSON or unreadable cache: discard safely and rebuild.
    return { version: CACHE_VERSION, entries: {}, invalidated: true };
  }
}

export async function writeIndexCache(siteRoot, cache) {
  const file = indexCachePath(siteRoot);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ version: CACHE_VERSION, entries: cache.entries }, null, 2) + "\n", "utf8");
  return file;
}

export async function loadOrBuildCachedIndex({ siteRoot, cacheKey, documents, config, buildFn }) {
  const cache = await readIndexCache(siteRoot);
  const hash = hashDocumentsForCache(documents, config);
  const entry = cache.entries[cacheKey];
  if (!cache.invalidated && entry && entry.hash === hash && entry.data) {
    return { data: entry.data, cached: true, reindexed: 0, invalidated: false };
  }
  const data = buildFn();
  cache.entries[cacheKey] = { hash, updatedAt: new Date().toISOString(), data };
  await writeIndexCache(siteRoot, cache);
  return { data, cached: false, reindexed: documents.length, invalidated: cache.invalidated };
}
