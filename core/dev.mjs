import { createServer } from "node:http";
import { watch } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { buildDocumentation, loadVersionedSite } from "./versioning.mjs";
import { normalizedConfig } from "./config.mjs";

const optionValue = (name) => {
  const position = process.argv.indexOf(name);
  return position >= 0 ? process.argv[position + 1] : null;
};

export const mimeType = (file) =>
  ({
    ".css": "text/css; charset=utf-8",
    ".gif": "image/gif",
    ".html": "text/html; charset=utf-8",
    ".jpeg": "image/jpeg",
    ".jpg": "image/jpeg",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".txt": "text/plain; charset=utf-8",
    ".webp": "image/webp",
  })[path.extname(file).toLocaleLowerCase("en-US")] ||
  "application/octet-stream";

export function createRebuildScheduler(runBuild, { debounceMs = 120, onError = () => {} } = {}) {
  let timer = null;
  let running = false;
  let pending = false;
  let closed = false;

  const run = async () => {
    if (closed || running || !pending) return;
    running = true;
    try {
      while (pending && !timer && !closed) {
        pending = false;
        try {
          await runBuild();
        } catch (error) {
          onError(error);
        }
      }
    } finally {
      running = false;
    }
  };

  const schedule = () => {
    if (closed) return;
    pending = true;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void run();
    }, debounceMs);
  };

  const cancel = () => {
    closed = true;
    pending = false;
    clearTimeout(timer);
    timer = null;
  };

  return { schedule, cancel };
}

export function collectWatchTargets({ siteRoot, config, versions = [] }) {
  const sourceRoots = versions.length
    ? versions
    : [{ siteRoot, siteConfig: config }];
  const targets = new Map();
  const addTarget = (targetPath, recursive) => {
    const resolved = path.resolve(targetPath);
    const existing = targets.get(resolved);
    if (!existing) {
      targets.set(resolved, { path: resolved, recursive });
    } else if (recursive && !existing.recursive) {
      existing.recursive = true;
    }
  };

  addTarget(path.join(siteRoot, "site.config.json"), false);
  for (const version of sourceRoots) {
    addTarget(path.join(version.siteRoot, "site.config.json"), false);
    addTarget(path.join(version.siteRoot, "content"), true);
    addTarget(path.join(version.siteRoot, "diagrams"), true);
    addTarget(path.join(version.siteRoot, "assets"), true);
    if (version.siteConfig?.framework?.runtime) {
      addTarget(path.resolve(version.siteRoot, version.siteConfig.framework.runtime), true);
    }
  }
  return [...targets.values()];
}

const reloadClient =
  '<script>(function(){var e=new EventSource("/__aurelius/events");e.addEventListener("reload",function(){location.reload()})})();</script>';

async function configuredOutputDirectory(siteRoot) {
  const config = normalizedConfig(JSON.parse(await readFile(path.join(siteRoot, "site.config.json"), "utf8")));
  return { config, outputDirectory: path.resolve(siteRoot, config.outputDirectory) };
}

export function previewFilePath(outputDirectory, pathname) {
  const requested = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const cleanRequested = pathname !== "/" && (pathname.endsWith("/") || !path.posix.extname(requested))
    ? path.posix.join(requested, "index.html")
    : requested;
  const file = path.resolve(outputDirectory, cleanRequested);
  const relative = path.relative(outputDirectory, file);
  if (!relative || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) return null;
  return file;
}

export async function developDocumentation() {
  const siteArgument = optionValue("--site");
  if (!siteArgument) {
    throw new Error("Specify a site: aurelius dev --site path/to/site");
  }

  const siteRoot = path.resolve(process.cwd(), siteArgument);
  let { config, outputDirectory } = await configuredOutputDirectory(siteRoot);
  const port = Number(optionValue("--port") || 4173);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("--port must be between 1 and 65535.");
  }

  const versionedSite = await loadVersionedSite(siteRoot);
  await buildDocumentation({ site: siteRoot });

  const clients = new Set();
  const server = createServer(async (request, response) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url || "/", "http://localhost").pathname);
    } catch {
      response.writeHead(400).end("Bad request");
      return;
    }
    if (pathname === "/__aurelius/events") {
      response.writeHead(200, {
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        "Content-Type": "text/event-stream",
      });
      response.write("event: ready\ndata: connected\n\n");
      clients.add(response);
      request.on("close", () => clients.delete(response));
      return;
    }

    const file = previewFilePath(outputDirectory, pathname);
    if (!file) {
      response.writeHead(403).end("Forbidden");
      return;
    }

    try {
      let content = await readFile(file);
      if (path.extname(file) === ".html") {
        content = Buffer.from(
          content.toString("utf8").replace("</body>", reloadClient + "</body>"),
        );
      }
      response.writeHead(200, {
        "Cache-Control": "no-store",
        "Content-Type": mimeType(file),
      });
      response.end(content);
    } catch {
      response.writeHead(404).end("Not found");
    }
  });

  const publishReload = () => {
    for (const client of clients) client.write("event: reload\ndata: changed\n\n");
  };
  const rebuilder = createRebuildScheduler(
    async () => {
      await buildDocumentation({ site: siteRoot });
      ({ config, outputDirectory } = await configuredOutputDirectory(siteRoot));
      publishReload();
      console.log("Documentation rebuilt.");
    },
    {
      debounceMs: 120,
      onError: (error) => {
        console.error("Rebuild failed:\n" + error.message);
      },
    },
  );
  const rebuild = () => rebuilder.schedule();

  const watchTargets = collectWatchTargets({
    siteRoot,
    config,
    versions: versionedSite.versions,
  });
  const watchers = [];
  for (const target of watchTargets) {
    try {
      watchers.push(
        watch(
          target.path,
          { recursive: target.recursive },
          rebuild,
        ),
      );
    } catch (error) {
      if (!error || error.code !== "ENOENT") throw error;
    }
  }

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once("error", onError);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", onError);
      resolve();
    });
  });
  console.log("Aurelius running at http://127.0.0.1:" + port + " (Ctrl+C to stop)");

  const close = () => {
    rebuilder.cancel();
    watchers.forEach((watcher) => watcher.close());
    clients.forEach((client) => client.end());
    server.close();
  };
  process.once("SIGINT", close);
  process.once("SIGTERM", close);
}
