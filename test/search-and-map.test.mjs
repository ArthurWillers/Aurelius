import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildSearchIndex, lookupSearchIndex } from "../core/search-index.mjs";
import { loadOrBuildCachedIndex } from "../core/cache.mjs";
import { buildTreeMap } from "../core/tree-map.mjs";

const projectRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const productDocsExample = path.join(projectRoot, "examples", "product-docs");
const bilingualExample = path.join(projectRoot, "examples", "bilingual-docs");

function runCli(...args) {
  return spawnSync(process.execPath, ["cli.mjs", ...args], {
    cwd: projectRoot,
    encoding: "utf8",
  });
}

test("api/tree.json, CLI tree, and buildTreeMap share identical node counts and token costs", async () => {
  const distDir = path.join(productDocsExample, "dist");
  const cacheFile = path.join(productDocsExample, ".aurelius", "index-cache.json");
  try {
    const buildRes = runCli("build", "--site", productDocsExample);
    assert.equal(buildRes.status, 0, buildRes.stderr || buildRes.stdout);

    const builtTree = JSON.parse(await readFile(path.join(distDir, "api", "tree.json"), "utf8"));
    const cliTree = JSON.parse(runCli("tree", "--site", productDocsExample, "--json").stdout);
    assert.equal(builtTree.documentCount, cliTree.documentCount);
    assert.equal(builtTree.totalEstimatedTokens, cliTree.totalEstimatedTokens);
    assert.deepEqual(
      builtTree.nodes.map((n) => [n.id, n.estimatedTokens]),
      cliTree.nodes.map((n) => [n.id, n.estimatedTokens]),
    );

    const manifest = JSON.parse(await readFile(path.join(distDir, "api", "manifest.json"), "utf8"));
    assert.equal(manifest.entrypoints.tree, "api/tree.json");
  } finally {
    await rm(distDir, { recursive: true, force: true });
    await rm(path.join(productDocsExample, ".aurelius"), { recursive: true, force: true });
  }
});

test("buildTreeMap derives one-line summary when description is missing", () => {
  const map = buildTreeMap({
    config: { siteTitle: "Test", language: "en" },
    documents: [
      {
        id: "no-desc",
        title: "No Description",
        description: "",
        type: "guide",
        status: "active",
        body: "## Heading\n\nFirst derived paragraph here.",
        sections: [{ id: "heading", title: "Heading", level: 2, markdown: "First derived paragraph here." }],
      },
    ],
  });
  assert.equal(map.nodes[0].summaryDerived, true);
  assert.match(map.nodes[0].summary, /First derived paragraph/);
});

test("cross-locale glossary search, snippet, empty suggestions, and cost per section", () => {
  const index = buildSearchIndex(
    [
      {
        id: "billing",
        title: "Billing",
        description: "Billing rules.",
        tags: [],
        sections: [{ id: "payout", level: 2, title: "Payout flow", markdown: "Settlement runs daily.", headingPath: ["Payout flow"] }],
      },
    ],
    {
      locale: "en",
      glossary: {
        settlement: { translations: { "pt-BR": "acerto" }, synonyms: ["liquidacao"] },
      },
    },
  );
  const hits = lookupSearchIndex(index, "acerto");
  assert.ok(hits.some((h) => h.doc === "billing" && h.section === "payout"));

  const cliSearch = JSON.parse(runCli("search", "acerto", "--site", bilingualExample, "--locale", "pt-BR", "--json").stdout);
  assert.ok(cliSearch.results.length > 0);
  assert.ok(cliSearch.results[0].snippet);
  assert.ok(cliSearch.results[0].sectionEstimatedTokens <= cliSearch.results[0].pageEstimatedTokens);

  const emptySearch = JSON.parse(runCli("search", "zzzznohitzzzz", "--site", bilingualExample, "--json").stdout);
  assert.equal(emptySearch.resultCount, 0);
  assert.ok(emptySearch.suggestions?.hint);
});

test("budget audit classifies fits/tight/exceeds, detects blind nodes, and agents-index stays under 4 KB", () => {
  const res = JSON.parse(runCli("check", "--site", productDocsExample, "--json").stdout);
  assert.ok(res.tokens.budget);
  assert.ok(["fits", "tight", "exceeds"].includes(res.tokens.budget.site.band));
  assert.ok(Array.isArray(res.tokens.budget.blindNodes));

  const idx = runCli("agents-index", "--site", productDocsExample);
  assert.equal(idx.status, 0);
  assert.ok(Buffer.byteLength(idx.stdout, "utf8") < 4096);
  assert.match(idx.stdout, /aurelius_tree/);
});

test("incremental index cache hits on unchanged docs and recovers from corrupt cache", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "aurelius-cache-"));
  try {
    const docs = [{ id: "home", title: "Home", description: "H", body: "Hello world" }];
    let calls = 0;
    const first = await loadOrBuildCachedIndex({
      siteRoot: dir,
      cacheKey: "search-index:default",
      documents: docs,
      config: {},
      buildFn: () => { calls += 1; return { ok: true }; },
    });
    assert.equal(first.cached, false);
    assert.equal(calls, 1);

    const second = await loadOrBuildCachedIndex({
      siteRoot: dir,
      cacheKey: "search-index:default",
      documents: docs,
      config: {},
      buildFn: () => { calls += 1; return { ok: true }; },
    });
    assert.equal(second.cached, true);
    assert.equal(second.reindexed, 0);
    assert.equal(calls, 1);

    // Corrupt cache -> recovers cleanly and rebuilds
    await writeFile(path.join(dir, ".aurelius", "index-cache.json"), "{not-valid-json", "utf8");
    const recovered = await loadOrBuildCachedIndex({
      siteRoot: dir,
      cacheKey: "search-index:default",
      documents: docs,
      config: {},
      buildFn: () => { calls += 1; return { ok: true, rebuilt: true }; },
    });
    assert.equal(recovered.invalidated, true);
    assert.equal(recovered.cached, false);
    assert.equal(recovered.data.rebuilt, true);
    assert.equal(calls, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
