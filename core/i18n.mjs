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

/**
 * Reflow-insensitive hash normalization for section-level parity tracking:
 * collapses consecutive whitespace so wrapping/reflow edits don't falsely mark
 * a translation section stale.
 */
export function normalizeSectionForHash(text) {
  return String(text || "")
    .replace(/\r\n/g, "\n")
    .replace(/\s+/g, " ")
    .trim();
}

export function hashSourceContent(text) {
  return createHash("sha256")
    .update(normalizeSourceForHash(text), "utf8")
    .digest("hex");
}

export function hashSectionContent(text) {
  return createHash("sha256")
    .update(normalizeSectionForHash(text), "utf8")
    .digest("hex");
}

export function sectionHashesForDoc(doc) {
  const result = {};
  for (const section of doc.sections || []) {
    result[section.id] = hashSectionContent((section.title || "") + "\n" + (section.markdown || section.text || ""));
  }
  return result;
}

export function i18nLockPath(siteRoot) {
  return path.join(siteRoot, ".aurelius", "i18n-lock.json");
}

export function emptyI18nLock(defaultLocale) {
  return {
    version: 2,
    defaultLocale: defaultLocale || null,
    pages: {},
  };
}

export async function readI18nLock(siteRoot, defaultLocale = null) {
  try {
    const raw = JSON.parse(await readFile(i18nLockPath(siteRoot), "utf8"));
    return {
      version: raw.version === 2 ? 2 : 1,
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
  await writeFile(file, JSON.stringify({ ...lock, version: 2 }, null, 2) + "\n", "utf8");
  return file;
}

function explicitHeadingIds(doc) {
  return (doc.sections || [])
    .map((section) => section.explicitId)
    .filter(Boolean);
}

/**
 * Check translation parity across locales using `.aurelius/i18n-lock.json`.
 * Supports v2 section-level hashes and auto-migrates v1 page-level entries.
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
  const staleSections = [];
  const orphan = [];
  const draftTranslations = [];
  const headingMismatches = [];
  const glossaryMismatches = [];

  for (const sourceDoc of sourceDocs) {
    if (sourceDoc.i18n === "source-only") continue;
    const currentHash = hashSourceContent(sourceDoc.body);
    const currentSections = sectionHashesForDoc(sourceDoc);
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
            locale,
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
            locale,
            message: `Translation "${targetDoc.id}" (${locale}) cannot use draft: true.`,
            expected: "Translated pages must omit draft: true or set draft: false (missing pages fall back automatically).",
            suggestion: "Remove draft: true or delete the unfinished translation file so fallback applies.",
          }),
        );
      }

      const translationLock = lockEntry?.translations?.[locale] || null;
      const syncedSourceHash = translationLock?.syncedSourceHash || null;
      const lockedSections = translationLock?.sections || null;

      if (lockedSections && typeof lockedSections === "object" && (sourceDoc.sections || []).length) {
        const changedSections = [];
        for (const section of sourceDoc.sections || []) {
          const secLock = lockedSections[section.id];
          const syncedSecHash = typeof secLock === "string" ? secLock : secLock?.syncedSourceHash || null;
          if (!syncedSecHash || syncedSecHash !== currentSections[section.id]) {
            changedSections.push(section);
          }
        }
        if (changedSections.length) {
          for (const section of changedSections) {
            staleSections.push({
              id: sourceDoc.id,
              sectionId: section.id,
              title: section.title,
              locale,
              sourcePath: targetDoc.sourcePath,
            });
            issues.push(
              createValidationIssue({
                code: "i18n-stale-section",
                file: targetDoc.sourcePath,
                line: section.line || 1,
                locale,
                message: `Section "${section.id}" (${section.title}) in "${sourceDoc.id}" (${locale}) is out of sync with ${defaultLocale}.`,
                expected: `syncedSourceHash matching ${defaultLocale} section "${section.id}".`,
                suggestion: `Update section "${section.id}" in ${locale} and run \`aurelius i18n sync --site . --doc ${sourceDoc.id} --locale ${locale} --section ${section.id}\` (or \`aurelius i18n ack\` for typo edits).`,
              }),
            );
          }
        }
      } else if (!syncedSourceHash || syncedSourceHash !== currentHash) {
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
            locale,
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
            locale,
            message: `Explicit heading IDs in "${sourceDoc.id}" (${locale}) do not match ${defaultLocale}.` +
              (missingIds.length ? ` Missing: ${missingIds.map((id) => "#" + id).join(", ")}.` : "") +
              (extraIds.length ? ` Extra: ${extraIds.map((id) => "#" + id).join(", ")}.` : ""),
            expected: `Identical explicit {#id} anchors between ${defaultLocale} and ${locale}.`,
            suggestion: "Keep the same {#id} anchor markers in headings across both languages.",
          }),
        );
      }

      // Optional required glossary term check
      if (config.glossary && typeof config.glossary === "object") {
        const sourceNorm = String(sourceDoc.body || "").toLocaleLowerCase("pt-BR");
        const targetNorm = String(targetDoc.body || "").toLocaleLowerCase("pt-BR");
        for (const [term, def] of Object.entries(config.glossary)) {
          if (!def || Array.isArray(def) || !def.required || !def.translations?.[locale]) continue;
          const expectedTerm = String(def.translations[locale]).toLocaleLowerCase("pt-BR");
          if (sourceNorm.includes(term.toLocaleLowerCase("pt-BR")) && !targetNorm.includes(expectedTerm)) {
            glossaryMismatches.push({ id: sourceDoc.id, locale, term, expected: def.translations[locale] });
            issues.push(
              createValidationIssue({
                code: "i18n-glossary-mismatch",
                severity: "warning",
                file: targetDoc.sourcePath,
                line: 1,
                locale,
                message: `Translation "${sourceDoc.id}" (${locale}) omits required glossary term "${def.translations[locale]}" for "${term}".`,
                expected: `Use "${def.translations[locale]}" when translating "${term}".`,
                suggestion: `Update "${sourceDoc.id}" (${locale}) to include "${def.translations[locale]}".`,
              }),
            );
          }
        }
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
            locale,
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
      lockVersion: 2,
      missing,
      stale,
      staleSections,
      orphan,
      draftTranslations,
      headingMismatches,
      glossaryMismatches,
    },
  };
}

export async function updateI18nLock({
  siteRoot,
  config,
  documentsByLocale,
  docId = null,
  locale = null,
  sectionId = null,
  ack = false,
}) {
  const defaultLocale = config.i18n.defaultLocale;
  const targetLocales = locale
    ? [locale]
    : config.i18n.locales.filter((item) => item !== defaultLocale);
  const sourceDocs = documentsByLocale.get(defaultLocale) || [];
  const lock = await readI18nLock(siteRoot, defaultLocale);
  lock.version = 2;
  lock.defaultLocale = defaultLocale;
  const now = new Date().toISOString();
  let updated = 0;

  for (const sourceDoc of sourceDocs) {
    if (docId && sourceDoc.id !== docId) continue;
    if (sourceDoc.i18n === "source-only") continue;
    const sourceHash = hashSourceContent(sourceDoc.body);
    const currentSections = sectionHashesForDoc(sourceDoc);
    if (!lock.pages[sourceDoc.id]) {
      lock.pages[sourceDoc.id] = { sourceHash, sections: currentSections, translations: {} };
    }
    lock.pages[sourceDoc.id].sourceHash = sourceHash;
    lock.pages[sourceDoc.id].sections = currentSections;
    if (!lock.pages[sourceDoc.id].translations) {
      lock.pages[sourceDoc.id].translations = {};
    }

    for (const targetLocale of targetLocales) {
      const targetDocs = documentsByLocale.get(targetLocale) || [];
      const exists = targetDocs.some((doc) => doc.id === sourceDoc.id);
      if (!exists) continue;
      const prev = lock.pages[sourceDoc.id].translations[targetLocale] || {};
      const nextSections = { ...(prev.sections || {}) };
      const state = ack ? "patched" : "synced";

      if (sectionId) {
        if (currentSections[sectionId]) {
          nextSections[sectionId] = {
            syncedSourceHash: currentSections[sectionId],
            state,
            updatedAt: now,
          };
          updated += 1;
        }
      } else {
        for (const [secId, secHash] of Object.entries(currentSections)) {
          nextSections[secId] = {
            syncedSourceHash: secHash,
            state,
            updatedAt: now,
          };
        }
        updated += 1;
      }

      lock.pages[sourceDoc.id].translations[targetLocale] = {
        syncedSourceHash: sourceHash,
        sections: nextSections,
        updatedAt: now,
      };
    }
  }

  const file = await writeI18nLock(siteRoot, lock);
  return { file, updated, lock };
}
