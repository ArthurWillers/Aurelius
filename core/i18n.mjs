import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createValidationIssue } from "./validation.mjs";

export const I18N_LOCK_RELATIVE_PATH = ".aurelius/i18n-lock.json";

export function normalizeSourceForHash(text) {
  return String(text || "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n")
    .trim();
}

export function hashSourceContent(text) {
  return createHash("sha256")
    .update(normalizeSourceForHash(text), "utf8")
    .digest("hex");
}

export function i18nLockPath(siteRoot) {
  return path.join(siteRoot, ".aurelius", "i18n-lock.json");
}

export function emptyI18nLock(defaultLocale) {
  return {
    version: 1,
    defaultLocale: defaultLocale || null,
    pages: {},
  };
}

export async function readI18nLock(siteRoot, defaultLocale = null) {
  try {
    const raw = JSON.parse(await readFile(i18nLockPath(siteRoot), "utf8"));
    return {
      version: 1,
      defaultLocale: raw.defaultLocale || defaultLocale,
      pages: raw.pages && typeof raw.pages === "object" ? raw.pages : {},
    };
  } catch (error) {
    if (error?.code === "ENOENT") return emptyI18nLock(defaultLocale);
    throw error;
  }
}

export async function writeI18nLock(siteRoot, lock) {
  const file = i18nLockPath(siteRoot);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(lock, null, 2) + "\n", "utf8");
  return file;
}

function explicitHeadingIds(doc) {
  return (doc.sections || [])
    .map((section) => section.explicitId)
    .filter(Boolean);
}

/**
 * Check translation parity across locales using the `.aurelius/i18n-lock.json`
 * manifest (page-level source hashes; extensible to section hashes in v1).
 */
export function checkI18nParity({ documentsByLocale, config, lock }) {
  const issues = [];
  const defaultLocale = config.i18n.defaultLocale;
  const targetLocales = config.i18n.locales.filter((locale) => locale !== defaultLocale);
  const sourceDocs = documentsByLocale.get(defaultLocale) || [];
  const sourceById = new Map(sourceDocs.map((doc) => [doc.id, doc]));
  const pages = lock?.pages || {};

  const missing = [];
  const stale = [];
  const orphan = [];
  const draftTranslations = [];
  const headingMismatches = [];

  for (const sourceDoc of sourceDocs) {
    if (sourceDoc.i18n === "source-only") continue;
    const currentHash = hashSourceContent(sourceDoc.body);
    const lockEntry = pages[sourceDoc.id];
    const sourceExplicitIds = explicitHeadingIds(sourceDoc);

    for (const locale of targetLocales) {
      const targetDocs = documentsByLocale.get(locale) || [];
      const targetDoc = targetDocs.find((doc) => doc.id === sourceDoc.id);

      if (!targetDoc) {
        missing.push({ id: sourceDoc.id, locale, sourcePath: sourceDoc.sourcePath });
        issues.push(
          createValidationIssue({
            code: "i18n-missing-translation",
            file: sourceDoc.sourcePath,
            line: 1,
            message: `Missing ${locale} translation for "${sourceDoc.id}".`,
            expected: `content/${locale}/... file with id "${sourceDoc.id}" (or i18n: source-only).`,
            suggestion: `Translate "${sourceDoc.id}" into ${locale} or mark the source page with "i18n: source-only".`,
          }),
        );
        continue;
      }

      if (targetDoc.draft) {
        draftTranslations.push({ id: targetDoc.id, locale, sourcePath: targetDoc.sourcePath });
        issues.push(
          createValidationIssue({
            code: "i18n-draft-translation",
            file: targetDoc.sourcePath,
            line: 1,
            message: `Translation "${targetDoc.id}" (${locale}) cannot use draft: true.`,
            expected: "Translated pages must omit draft: true or set draft: false (missing pages fall back automatically).",
            suggestion: "Remove draft: true or delete the unfinished translation file so fallback applies.",
          }),
        );
      }

      const syncedSourceHash = lockEntry?.translations?.[locale]?.syncedSourceHash || null;
      if (!syncedSourceHash || syncedSourceHash !== currentHash) {
        stale.push({
          id: sourceDoc.id,
          locale,
          sourcePath: targetDoc.sourcePath,
          reason: syncedSourceHash ? "source-changed" : "untracked",
        });
        issues.push(
          createValidationIssue({
            code: "i18n-stale-translation",
            file: targetDoc.sourcePath,
            line: 1,
            message: syncedSourceHash
              ? `Translation "${sourceDoc.id}" (${locale}) is out of sync with ${defaultLocale} source.`
              : `Translation "${sourceDoc.id}" (${locale}) is not yet recorded in ${I18N_LOCK_RELATIVE_PATH}.`,
            expected: `syncedSourceHash matching ${defaultLocale} (${currentHash.slice(0, 12)}…).`,
            suggestion: `Update the translation and run \`aurelius i18n sync --site . --doc ${sourceDoc.id} --locale ${locale}\` (or \`aurelius i18n ack --site . --doc ${sourceDoc.id}\` for minor source edits).`,
          }),
        );
      }

      const targetExplicitIds = explicitHeadingIds(targetDoc);
      const sourceIdSet = new Set(sourceExplicitIds);
      const targetIdSet = new Set(targetExplicitIds);
      const missingIds = sourceExplicitIds.filter((id) => !targetIdSet.has(id));
      const extraIds = targetExplicitIds.filter((id) => !sourceIdSet.has(id));
      if (missingIds.length || extraIds.length) {
        headingMismatches.push({ id: sourceDoc.id, locale, missingIds, extraIds });
        issues.push(
          createValidationIssue({
            code: "i18n-heading-id-mismatch",
            file: targetDoc.sourcePath,
            line: 1,
            message: `Explicit heading IDs in "${sourceDoc.id}" (${locale}) do not match ${defaultLocale}.` +
              (missingIds.length ? ` Missing: ${missingIds.map((id) => "#" + id).join(", ")}.` : "") +
              (extraIds.length ? ` Extra: ${extraIds.map((id) => "#" + id).join(", ")}.` : ""),
            expected: `Identical explicit {#id} anchors between ${defaultLocale} and ${locale}.`,
            suggestion: "Keep the same {#id} anchor markers in headings across both languages.",
          }),
        );
      }
    }
  }

  for (const locale of targetLocales) {
    const targetDocs = documentsByLocale.get(locale) || [];
    for (const targetDoc of targetDocs) {
      if (!sourceById.has(targetDoc.id)) {
        orphan.push({ id: targetDoc.id, locale, sourcePath: targetDoc.sourcePath });
        issues.push(
          createValidationIssue({
            code: "i18n-orphan-translation",
            file: targetDoc.sourcePath,
            line: 1,
            message: `Orphan translation "${targetDoc.id}" (${locale}) has no ${defaultLocale} source page.`,
            expected: `Matching source page in ${defaultLocale} with id "${targetDoc.id}".`,
            suggestion: `Add the source page in ${defaultLocale} or remove this orphan file.`,
          }),
        );
      }
    }
  }

  return {
    issues,
    report: {
      defaultLocale,
      locales: config.i18n.locales,
      lockFile: I18N_LOCK_RELATIVE_PATH,
      missing,
      stale,
      orphan,
      draftTranslations,
      headingMismatches,
    },
  };
}

export async function updateI18nLock({ siteRoot, config, documentsByLocale, docId = null, locale = null, ack = false }) {
  const defaultLocale = config.i18n.defaultLocale;
  const targetLocales = locale
    ? [locale]
    : config.i18n.locales.filter((item) => item !== defaultLocale);
  const sourceDocs = documentsByLocale.get(defaultLocale) || [];
  const lock = await readI18nLock(siteRoot, defaultLocale);
  lock.defaultLocale = defaultLocale;
  const now = new Date().toISOString();
  let updated = 0;

  for (const sourceDoc of sourceDocs) {
    if (docId && sourceDoc.id !== docId) continue;
    if (sourceDoc.i18n === "source-only") continue;
    const sourceHash = hashSourceContent(sourceDoc.body);
    if (!lock.pages[sourceDoc.id]) {
      lock.pages[sourceDoc.id] = { sourceHash, translations: {} };
    }
    lock.pages[sourceDoc.id].sourceHash = sourceHash;
    if (!lock.pages[sourceDoc.id].translations) {
      lock.pages[sourceDoc.id].translations = {};
    }

    for (const targetLocale of targetLocales) {
      const targetDocs = documentsByLocale.get(targetLocale) || [];
      const exists = targetDocs.some((doc) => doc.id === sourceDoc.id);
      if (!exists) continue;
      if (ack && !lock.pages[sourceDoc.id].translations[targetLocale]) {
        // ack still records the current hash when the translation exists
      }
      lock.pages[sourceDoc.id].translations[targetLocale] = {
        syncedSourceHash: sourceHash,
        updatedAt: now,
      };
      updated += 1;
    }
  }

  const file = await writeI18nLock(siteRoot, lock);
  return { file, updated, lock };
}
