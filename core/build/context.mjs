import {
  access,
  cp,
  mkdir,
  readdir,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { documentOutputPath } from "../projections.mjs";

export const frameworkRoot = path.resolve(
  fileURLToPath(new URL("../..", import.meta.url)),
);

export const mermaidBrowserBundle = fileURLToPath(
  import.meta.resolve("mermaid/dist/mermaid.min.js"),
);

export function optionValue(name, argv = process.argv) {
  const position = argv.indexOf(name);
  return position >= 0 ? argv[position + 1] : null;
}

/**
 * Immutable per-operation site context carrying all resolved filesystem paths.
 * Passing this explicitly eliminates shared module-level mutable state and
 * prevents race conditions across concurrent builds, MCP calls, and tests.
 */
export function createSiteContext(siteRootInput, { outputDirectory = null, cwd = process.cwd() } = {}) {
  if (!siteRootInput) {
    throw new Error("Specify a site to build: aurelius build --site path/to/site");
  }
  const siteRoot = path.resolve(cwd, siteRootInput);
  const resolvedOutput = outputDirectory
    ? path.resolve(siteRoot, outputDirectory)
    : null;
  return Object.freeze({
    siteRoot,
    contentDirectory: path.join(siteRoot, "content"),
    diagramsDirectory: path.join(siteRoot, "diagrams"),
    assetsDirectory: path.join(siteRoot, "assets"),
    configPath: path.join(siteRoot, "site.config.json"),
    outputDirectory: resolvedOutput,
  });
}

export function withOutputDirectory(ctx, outputDirectory) {
  return Object.freeze({
    ...ctx,
    outputDirectory: path.resolve(ctx.siteRoot, outputDirectory || "dist"),
  });
}

export async function readJson(file) {
  return JSON.parse(await readFile(file, "utf8"));
}

export async function ensureExists(file, message) {
  try {
    await access(file);
  } catch {
    throw new Error(message || "Missing file: " + file);
  }
}

export function logoMimeType(file) {
  const extension = path.extname(file).toLocaleLowerCase("en-US");
  return (
    {
      ".avif": "image/avif",
      ".gif": "image/gif",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".png": "image/png",
      ".svg": "image/svg+xml",
      ".webp": "image/webp",
    }[extension] || "application/octet-stream"
  );
}

export async function isEmptyOrMissing(directory) {
  try {
    return (await readdir(directory)).length === 0;
  } catch (error) {
    if (error && error.code === "ENOENT") return true;
    throw error;
  }
}

export async function collectFiles(directory, extension) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(file, extension)));
    } else if (entry.isFile() && entry.name.endsWith(extension)) {
      files.push(file);
    }
  }

  return files.sort();
}

export function resolveSiteSource(ctx, reference, label) {
  const absolute = path.resolve(ctx.siteRoot, String(reference || ""));
  const relative = path.relative(ctx.siteRoot, absolute);
  if (!reference || !relative || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
    throw new Error(label + " must point to a file inside the site: " + reference);
  }
  return absolute;
}

export async function writeOutput(baseDirectory, relativeFile, content) {
  if (!baseDirectory) {
    throw new Error("writeOutput requires an explicit baseDirectory.");
  }
  const file = path.join(baseDirectory, relativeFile);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content, "utf8");
}

export async function copyPublicAssets(ctx, baseDirectory = ctx.outputDirectory) {
  try {
    await cp(ctx.assetsDirectory, path.join(baseDirectory, "assets"), {
      recursive: true,
      force: true,
    });
  } catch (error) {
    if (error && error.code === "ENOENT") return;
    throw error;
  }
}

export async function copyMermaidRuntime(baseDirectory) {
  const target = path.join(baseDirectory, "assets", "aurelius", "mermaid.min.js");
  await mkdir(path.dirname(target), { recursive: true });
  await cp(mermaidBrowserBundle, target, { force: true });
}

function pathsOverlap(left, right) {
  const relative = path.relative(left, right);
  return !relative || (!relative.startsWith(".." + path.sep) && !path.isAbsolute(relative));
}

async function canonicalDestination(target) {
  const missing = [];
  let current = target;
  while (true) {
    try {
      return path.join(await realpath(current), ...missing.reverse());
    } catch (error) {
      if (!error || error.code !== "ENOENT") throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

export async function assertSafeOutputDirectory(ctx, runtimeDirectory) {
  const { siteRoot, outputDirectory, contentDirectory, diagramsDirectory, assetsDirectory } = ctx;
  const relative = path.relative(siteRoot, outputDirectory);
  if (!relative || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
    throw new Error("outputDirectory must be a subdirectory of the site: " + outputDirectory);
  }
  const protectedPaths = [
    path.join(siteRoot, "site.config.json"),
    contentDirectory,
    diagramsDirectory,
    assetsDirectory,
  ];
  if (pathsOverlap(siteRoot, runtimeDirectory)) protectedPaths.push(runtimeDirectory);
  const canonicalOutput = await canonicalDestination(outputDirectory);
  const canonicalSources = await Promise.all(protectedPaths.map(canonicalDestination));
  const conflictIndex = canonicalSources.findIndex(
    (source) => pathsOverlap(canonicalOutput, source) || pathsOverlap(source, canonicalOutput),
  );
  const conflict = conflictIndex >= 0 ? protectedPaths[conflictIndex] : null;
  if (conflict) {
    throw new Error(
      "outputDirectory cannot match or sit inside a site source path: " +
        path.relative(siteRoot, conflict) + ". Use a dedicated folder such as `dist`.",
    );
  }
}

export function relativeOutputHref(fromOutput, targetOutput) {
  const relative = path.posix.relative(
    path.posix.dirname(fromOutput),
    targetOutput,
  );
  return relative || "index.html";
}

export function relativeHref(fromId, targetOutput) {
  return relativeOutputHref(documentOutputPath({ id: fromId }), targetOutput);
}

export function pageHref(fromId, targetId) {
  return relativeHref(fromId, documentOutputPath({ id: targetId }));
}

export function outputHref(fromId, outputPath) {
  return relativeHref(fromId, outputPath);
}

export function renderRootVariables(colors) {
  return [
    ":root {",
    "  --paper: " + colors.paper + ";",
    "  --paper-2: " + colors.paper2 + ";",
    "  --ink: " + colors.ink + ";",
    "  --muted: " + colors.muted + ";",
    "  --soft: " + colors.soft + ";",
    "  --rule: " + colors.rule + ";",
    "  --accent: " + colors.accent + ";",
    "  --accent-tint: " + colors.accentTint + ";",
    "  --link: " + colors.link + ";",
    "}",
  ].join("\n");
}
