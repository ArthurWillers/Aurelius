import assert from "node:assert/strict";
import { watch } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import {
  collectWatchTargets,
  createRebuildScheduler,
  mimeType,
} from "../core/dev.mjs";

const projectRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function createSiteSearchHarness(searchIndex) {
  const source = await readFile(path.join(projectRoot, "runtime", "site.js"), "utf8");
  const inputListeners = {};
  const input = {
    value: "",
    attributes: {},
    addEventListener(event, handler) {
      inputListeners[event] = handler;
    },
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    focus() {},
    select() {},
    blur() {},
  };
  const results = {
    innerHTML: "",
    dataset: {},
    querySelectorAll() {
      return [];
    },
  };
  const document = {
    documentElement: { dataset: {}, scrollHeight: 1000 },
    activeElement: null,
    fonts: { ready: Promise.resolve() },
    querySelector(selector) {
      if (selector === "[data-search-input]") return input;
      if (selector === "[data-search-results]") return results;
      return null;
    },
    querySelectorAll() {
      return [];
    },
    getElementById() {
      return null;
    },
    addEventListener() {},
  };
  const window = {
    __SEARCH_INDEX__: searchIndex,
    __AURELIUS_MESSAGES__: {},
    innerHeight: 800,
    scrollY: 0,
    location: { href: "http://localhost/" },
    addEventListener() {},
    setTimeout,
  };
  const context = vm.createContext({
    window,
    document,
    navigator: {},
    Map,
    Promise,
    RegExp,
    Array,
    String,
    Math,
    JSON,
  });
  vm.runInContext(source, context, { filename: "runtime/site.js" });

  return {
    search(query) {
      input.value = query;
      inputListeners.input();
      return results.innerHTML;
    },
  };
}

test("mimeType serves .js and .mjs with text/javascript charset utf-8", () => {
  assert.equal(mimeType("assets/aurelius/mermaid.min.js"), "text/javascript; charset=utf-8");
  assert.equal(mimeType("assets/module.mjs"), "text/javascript; charset=utf-8");
  assert.equal(mimeType("assets/APP.JS"), "text/javascript; charset=utf-8");
  assert.equal(mimeType("assets/APP.MJS"), "text/javascript; charset=utf-8");
  assert.equal(mimeType("index.html"), "text/html; charset=utf-8");
  assert.equal(mimeType("styles/site.css"), "text/css; charset=utf-8");
  assert.equal(mimeType("archive.bin"), "application/octet-stream");
});

test("createRebuildScheduler queues edits arriving during an active build instead of discarding them", async () => {
  const firstStarted = deferred();
  const releaseFirst = deferred();
  const secondFinished = deferred();
  let runs = 0;

  const scheduler = createRebuildScheduler(
    async () => {
      runs += 1;
      if (runs === 1) {
        firstStarted.resolve();
        await releaseFirst.promise;
      } else if (runs === 2) {
        secondFinished.resolve();
      }
    },
    { debounceMs: 15 },
  );

  // Coalesce rapid burst into first build.
  scheduler.schedule();
  scheduler.schedule();
  scheduler.schedule();
  await firstStarted.promise;
  assert.equal(runs, 1);

  // Trigger an edit while build #1 is still running and let its debounce expire before build #1 finishes.
  scheduler.schedule();
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(runs, 1);

  // Finishing build #1 must immediately run queued build #2.
  releaseFirst.resolve();
  await secondFinished.promise;
  assert.equal(runs, 2);

  scheduler.cancel();
});

test("createRebuildScheduler runs a queued rebuild even if the previous build threw and respects cancel()", async () => {
  const firstStarted = deferred();
  const releaseFirst = deferred();
  const secondFinished = deferred();
  const errors = [];
  let runs = 0;

  const scheduler = createRebuildScheduler(
    async () => {
      runs += 1;
      if (runs === 1) {
        firstStarted.resolve();
        await releaseFirst.promise;
        throw new Error("boom");
      }
      if (runs === 2) {
        secondFinished.resolve();
      }
    },
    {
      debounceMs: 15,
      onError(error) {
        errors.push(error.message);
      },
    },
  );

  scheduler.schedule();
  await firstStarted.promise;

  // Edit arrives near the end of build #1, whose debounce expires after build #1 rejects.
  scheduler.schedule();
  releaseFirst.resolve();

  await secondFinished.promise;
  assert.equal(runs, 2);
  assert.deepEqual(errors, ["boom"]);

  // After cancel, new schedules are ignored.
  scheduler.cancel();
  scheduler.schedule();
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(runs, 2);
});

test("collectWatchTargets deduplicates site.config.json and disables recursive watching on config files", async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "aurelius-watch-"));
  context.after(async () => rm(root, { recursive: true, force: true }));

  // Non-versioned site: site.config.json must not be duplicated and must have recursive: false.
  const singleTargets = collectWatchTargets({
    siteRoot: root,
    config: { framework: { runtime: "./custom-runtime" } },
    versions: [],
  });
  const singleConfigTargets = singleTargets.filter((target) => target.path.endsWith("site.config.json"));
  assert.equal(singleConfigTargets.length, 1);
  assert.equal(singleConfigTargets[0].path, path.join(root, "site.config.json"));
  assert.equal(singleConfigTargets[0].recursive, false);
  assert.equal(
    singleTargets.find((target) => target.path === path.join(root, "content"))?.recursive,
    true,
  );
  assert.equal(
    singleTargets.find((target) => target.path === path.join(root, "custom-runtime"))?.recursive,
    true,
  );

  // Versioned site: root and every version site.config.json must have recursive: false, and shared runtime is deduplicated.
  const v1Root = path.join(root, "versions", "v1");
  const v2Root = path.join(root, "versions", "v2");
  const versionedTargets = collectWatchTargets({
    siteRoot: root,
    config: {},
    versions: [
      { siteRoot: v1Root, siteConfig: { framework: { runtime: "../../shared-runtime" } } },
      { siteRoot: v2Root, siteConfig: { framework: { runtime: "../../shared-runtime" } } },
    ],
  });
  const configTargets = versionedTargets.filter((target) => target.path.endsWith("site.config.json"));
  assert.deepEqual(
    configTargets,
    [
      { path: path.join(root, "site.config.json"), recursive: false },
      { path: path.join(v1Root, "site.config.json"), recursive: false },
      { path: path.join(v2Root, "site.config.json"), recursive: false },
    ],
  );
  const sharedRuntimeTargets = versionedTargets.filter(
    (target) => target.path === path.join(root, "shared-runtime"),
  );
  assert.equal(sharedRuntimeTargets.length, 1);
  assert.equal(sharedRuntimeTargets[0].recursive, true);

  // Verify real fs.watch succeeds for every existing file/directory target in a versioned layout.
  await mkdir(path.join(v1Root, "content"), { recursive: true });
  await mkdir(path.join(v2Root, "content"), { recursive: true });
  await mkdir(path.join(root, "shared-runtime"), { recursive: true });
  await writeFile(path.join(root, "site.config.json"), "{}\n", "utf8");
  await writeFile(path.join(v1Root, "site.config.json"), "{}\n", "utf8");
  await writeFile(path.join(v2Root, "site.config.json"), "{}\n", "utf8");

  const watchers = [];
  try {
    for (const target of versionedTargets) {
      try {
        watchers.push(watch(target.path, { recursive: target.recursive }, () => {}));
      } catch (error) {
        if (!error || error.code !== "ENOENT") throw error;
      }
    }
    assert.equal(watchers.length, 6);
  } finally {
    watchers.forEach((watcher) => watcher.close());
  }
});

test("runtime highlightText matches raw text and escapes HTML per segment without corrupting entities", async () => {
  const harness = await createSiteSearchHarness([
    {
      title: "Tom & Jerry",
      description: 'Amp example for R&D <script> & "quotes" and \'apos\'',
      href: "/tom-and-jerry",
      type: "guide",
      tags: [],
      search: 'tom & jerry amp example for r&d <script> & "quotes" and \'apos\' quot lt gt 39',
      sections: [],
    },
  ]);

  // Searching "amp" must not corrupt &amp; into &<mark>amp</mark>;
  const ampHtml = harness.search("amp");
  assert.match(ampHtml, /<strong>Tom &amp; Jerry<\/strong>/);
  assert.match(
    ampHtml,
    /<span><mark>Amp<\/mark> ex<mark>amp<\/mark>le for R&amp;D &lt;script&gt; &amp; &quot;quotes&quot; and &#39;apos&#39;<\/span>/,
  );
  assert.doesNotMatch(ampHtml, /&<mark>amp<\/mark>;/);

  // Searching entity fragments ("quot", "lt", "gt", "39") must not corrupt HTML entities.
  const entityHtml = harness.search("quot lt gt 39");
  assert.match(
    entityHtml,
    /<span>Amp example for R&amp;D &lt;script&gt; &amp; &quot;<mark>quot<\/mark>es&quot; and &#39;apos&#39;<\/span>/,
  );
  assert.doesNotMatch(entityHtml, /&<mark>/);

  // Searching with "&" must match raw text and escape the highlighted segment.
  const ampersandHtml = harness.search("r&d");
  assert.match(ampersandHtml, /for <mark>R&amp;D<\/mark> &lt;script&gt;/);

  // Searching HTML syntax must escape both matched and unmatched segments (no raw HTML injection).
  const xssHtml = harness.search("<script>");
  assert.match(xssHtml, /<mark>&lt;script&gt;<\/mark>/);
  assert.doesNotMatch(xssHtml, /<script>/);
});
