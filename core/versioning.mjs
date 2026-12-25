import { access, cp, mkdir, readFile, readdir, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { normalizedConfig } from "./config.mjs";
import { buildSiteDocumentation } from "./build.mjs";

const optionValue = (name) => {
  const position = process.argv.indexOf(name);
  return position >= 0 ? process.argv[position + 1] : null;
};

async function readSiteConfig(siteRoot) {
  const configPath = path.join(siteRoot, "site.config.json");
  try {
    return normalizedConfig(JSON.parse(await readFile(configPath, "utf8")));
  } catch (error) {
    if (error?.code === "ENOENT") {
      throw new Error("Missing config: " + configPath);
    }
    throw error;
  }
}
function isWithin(parent, child) {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith(".." + path.sep) && !path.isAbsolute(relative));
}

function pathsOverlap(left, right) {
  return isWithin(left, right) || isWithin(right, left);
}

async function canonicalDestination(target) {
  const missing = [];
  let current = target;
  while (true) {
    try {
      return path.join(await realpath(current), ...missing.reverse());
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

async function assertExists(file, label) {
  try {
    await access(file);
  } catch {
    throw new Error(label + " not found: " + file);
  }
}

export async function loadVersionedSite(siteArgument) {
  const siteRoot = path.resolve(siteArgument || optionValue("--site") || "");
  const config = await readSiteConfig(siteRoot);
  if (!config.versioning) return { siteRoot, config, versions: [] };
  const canonicalRoot = await realpath(siteRoot);

  const versions = [];
  for (const version of config.versioning.versions) {
    const versionSiteRoot = path.resolve(siteRoot, version.site);
    if (!isWithin(siteRoot, versionSiteRoot) || versionSiteRoot === siteRoot) {
      throw new Error("Version site must stay inside the root in its own folder: " + version.site);
    }
    await assertExists(path.join(versionSiteRoot, "site.config.json"), "site.config.json for version " + version.id);
    const canonicalVersionRoot = await realpath(versionSiteRoot);
    if (!isWithin(canonicalRoot, canonicalVersionRoot)) {
      throw new Error("Version site cannot escape the catalog root through symlinks: " + version.site);
    }
    const siteConfig = await readSiteConfig(versionSiteRoot);
    if (siteConfig.versioning) {
      throw new Error("Nested version catalogs are not supported: " + version.site);
    }
    const outputDirectory = path.resolve(versionSiteRoot, siteConfig.outputDirectory);
    if (!isWithin(versionSiteRoot, outputDirectory) || outputDirectory === versionSiteRoot) {
      throw new Error("Version outputDirectory must be a dedicated folder inside the site: " + version.id);
    }
    versions.push({ ...version, siteRoot: versionSiteRoot, canonicalSiteRoot: canonicalVersionRoot, siteConfig, outputDirectory });
  }

  for (let index = 0; index < versions.length; index += 1) {
    for (let otherIndex = index + 1; otherIndex < versions.length; otherIndex += 1) {
      if (pathsOverlap(versions[index].canonicalSiteRoot, versions[otherIndex].canonicalSiteRoot)) {
        throw new Error("Version source sites cannot overlap: " + versions[index].id + " and " + versions[otherIndex].id);
      }
    }
  }

  const rootOutputDirectory = path.resolve(siteRoot, config.outputDirectory);
  if (!isWithin(siteRoot, rootOutputDirectory) || rootOutputDirectory === siteRoot) {
    throw new Error("Catalog outputDirectory must be a dedicated folder inside the root.");
  }
  const canonicalOutputDirectory = await canonicalDestination(rootOutputDirectory);
  if (!isWithin(canonicalRoot, canonicalOutputDirectory) || canonicalOutputDirectory === canonicalRoot) {
    throw new Error("Catalog outputDirectory cannot escape the site root through symlinks.");
  }
  for (const version of versions) {
    if (pathsOverlap(canonicalOutputDirectory, version.canonicalSiteRoot)) {
      throw new Error("Catalog outputDirectory cannot overlap source sites: " + version.id);
    }
  }

  return { siteRoot, config, versions, rootOutputDirectory };
}

export async function resolveCurrentVersionSite(siteArgument) {
  const site = await loadVersionedSite(siteArgument);
  if (!site.config.versioning) return site.siteRoot;
  return site.versions.find((version) => version.id === site.config.versioning.current).siteRoot;
}

async function copyDirectoryContents(source, destination) {
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    await cp(path.join(source, entry.name), path.join(destination, entry.name), { recursive: true });
  }
}

async function collectVersionDocIds(versionSiteRoot, siteConfig) {
  const baseDir = siteConfig.i18n
    ? path.join(versionSiteRoot, "content", siteConfig.i18n.defaultLocale)
    : path.join(versionSiteRoot, "content");
  const ids = [];
  async function walk(dir) {
    let entries = [];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (error?.code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && entry.name.endsWith(".md")) {
        const raw = await readFile(full, "utf8");
        const match = raw.match(/^---\r?\n[\s\S]*?^id\s*:\s*["']?([^\r\n"']+?)["']?\s*$[\s\S]*?\r?\n---/m);
        if (match) ids.push(match[1].trim());
      }
    }
  }
  await walk(baseDir);
  return ids;
}

export async function buildDocumentation({ site: siteArgument, checkOnly = process.argv.includes("--check"), json = false, strict = false, runHooks: shouldRunHooks = true } = {}) {
  const site = await loadVersionedSite(siteArgument);
  if (!site.config.versioning) {
    return buildSiteDocumentation({ siteRoot: site.siteRoot, checkOnly, json, strict, runHooks: shouldRunHooks });
  }

  const docIdsByVersion = {};
  for (const version of site.versions) {
    docIdsByVersion[version.id] = await collectVersionDocIds(version.siteRoot, version.siteConfig);
  }
  const latestVersion = site.versions.find((version) => version.id === site.config.versioning.current);

  const versionReports = [];
  for (const version of site.versions) {
    const report = await buildSiteDocumentation({
      siteRoot: version.siteRoot,
      checkOnly,
      json: checkOnly && json,
      strict,
      runHooks: shouldRunHooks,
      versionNavigation: {
        current: version,
        latestId: site.config.versioning.current,
        latestLabel: latestVersion?.label || site.config.versioning.current,
        docIdsByVersion,
        language: site.config.language,
        versions: site.versions,
      },
    });
    if (checkOnly && json && report) {
      versionReports.push({ version, report });
    }
  }

  if (checkOnly && json) {
    const issues = versionReports.flatMap(({ version, report }) =>
      report.issues.map((issue) => ({
        ...issue,
        file: issue.file ? path.posix.join(version.site, issue.file) : version.site,
      })),
    );
    const errorCount = issues.filter((issue) => issue.severity !== "warning").length;
    const warningCount = issues.filter((issue) => issue.severity === "warning").length;
    return {
      ok: errorCount === 0,
      issues,
      summary: {
        versions: site.versions.length,
        documents: versionReports.reduce((sum, entry) => sum + entry.report.summary.documents, 0),
        diagrams: versionReports.reduce((sum, entry) => sum + entry.report.summary.diagrams, 0),
        issueCount: issues.length,
        errorCount,
        warningCount,
      },
    };
  }

  if (checkOnly) {
    console.log("Version catalog is valid: " + site.versions.length + " complete sites.");
    return;
  }

  await rm(site.rootOutputDirectory, { recursive: true, force: true });
  for (const version of site.versions) {
    const destination = version.path
      ? path.join(site.rootOutputDirectory, ...version.path.split("/"))
      : site.rootOutputDirectory;
    await copyDirectoryContents(version.outputDirectory, destination);
  }
  console.log("Version catalog built in " + path.relative(process.cwd(), site.rootOutputDirectory));
}
