import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CHARS_PER_TOKEN, LARGE_INLINE_DIAGRAM_CHARS, analyzeTokenCost, estimateTokens } from "../core/tokens.mjs";

const projectRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const exampleSite = path.join(projectRoot, "examples", "product-docs");

function runCli(...args) {
  return spawnSync(process.execPath, ["cli.mjs", ...args], {
    cwd: projectRoot,
    encoding: "utf8",
  });
}

test("token report on examples/product-docs matches built files exactly", async () => {
  const distDir = path.join(exampleSite, "dist");
  try {
    const checkJson = runCli("check", "--site", exampleSite, "--json");
    assert.equal(checkJson.status, 0, checkJson.stderr);
    const payload = JSON.parse(checkJson.stdout);
    assert.equal(payload.ok, true);
    assert.ok(payload.tokens);
    assert.equal(payload.tokens.heuristic, "chars / " + CHARS_PER_TOKEN + " (rounded up)");

    const buildResult = runCli("build", "--site", exampleSite);
    assert.equal(buildResult.status, 0, buildResult.stderr);

    let expectedDocsBytes = 0;
    let expectedDocsChars = 0;
    let expectedDocsTokens = 0;

    for (const doc of payload.tokens.documents) {
      const content = await readFile(path.join(distDir, doc.file), "utf8");
      const bytes = Buffer.byteLength(content, "utf8");
      const chars = content.length;
      const estimatedTokens = estimateTokens(content);
      assert.equal(doc.bytes, bytes, "bytes mismatch for " + doc.file);
      assert.equal(doc.chars, chars, "chars mismatch for " + doc.file);
      assert.equal(doc.estimatedTokens, estimatedTokens, "tokens mismatch for " + doc.file);
      expectedDocsBytes += bytes;
      expectedDocsChars += chars;
      expectedDocsTokens += estimatedTokens;
    }

    const llmsTxt = await readFile(path.join(distDir, "llms.txt"), "utf8");
    const manifestJson = await readFile(path.join(distDir, "api", "manifest.json"), "utf8");

    assert.equal(payload.tokens.artifacts.llmsTxt.bytes, Buffer.byteLength(llmsTxt, "utf8"));
    assert.equal(payload.tokens.artifacts.llmsTxt.chars, llmsTxt.length);
    assert.equal(payload.tokens.artifacts.llmsTxt.estimatedTokens, estimateTokens(llmsTxt));

    assert.equal(payload.tokens.artifacts.manifestJson.bytes, Buffer.byteLength(manifestJson, "utf8"));
    assert.equal(payload.tokens.artifacts.manifestJson.chars, manifestJson.length);
    assert.equal(payload.tokens.artifacts.manifestJson.estimatedTokens, estimateTokens(manifestJson));

    assert.equal(payload.tokens.totals.documentsBytes, expectedDocsBytes);
    assert.equal(payload.tokens.totals.documentsChars, expectedDocsChars);
    assert.equal(payload.tokens.totals.documentsEstimatedTokens, expectedDocsTokens);

    assert.equal(
      payload.tokens.totals.siteBytes,
      expectedDocsBytes + Buffer.byteLength(llmsTxt, "utf8") + Buffer.byteLength(manifestJson, "utf8"),
    );
    assert.equal(
      payload.tokens.totals.siteChars,
      expectedDocsChars + llmsTxt.length + manifestJson.length,
    );
    assert.equal(
      payload.tokens.totals.siteEstimatedTokens,
      expectedDocsTokens + estimateTokens(llmsTxt) + estimateTokens(manifestJson),
    );

    assert.ok(payload.tokens.topConsumers.length > 0);
    assert.deepEqual(
      payload.tokens.waste.filter((item) => item.kind === "repeated-frontmatter"),
      [],
    );

    const checkHuman = runCli("check", "--site", exampleSite);
    assert.equal(checkHuman.status, 0, checkHuman.stderr);
    assert.match(checkHuman.stdout, /Custo estimado de tokens/);
    assert.match(checkHuman.stdout, /Total do site:/);
    assert.match(checkHuman.stdout, /Maiores consumidores:/);
  } finally {
    await rm(distDir, { recursive: true, force: true });
  }
});

test("token report detects repeated frontmatter, embedded navigation, and large inline diagrams", async () => {
  const site = await mkdtemp(path.join(os.tmpdir(), "aurelius-tokens-waste-"));
  try {
    await Promise.all([
      mkdir(path.join(site, "assets")),
      mkdir(path.join(site, "content")),
      mkdir(path.join(site, "diagrams")),
    ]);
    const bigMermaid = [
      "flowchart TD",
      ...Array.from({ length: 120 }, (_, i) => "  n" + i + "[Node number " + i + "] --> n" + (i + 1) + "[Node number " + (i + 1) + "]"),
    ].join("\n");
    assert.ok(bigMermaid.length >= LARGE_INLINE_DIAGRAM_CHARS);

    await Promise.all([
      writeFile(path.join(site, "assets", "logo.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8"/></svg>'),
      writeFile(path.join(site, "site.config.json"), JSON.stringify({
        siteTitle: "Waste Test",
        siteDescription: "Detect obvious token waste.",
        navigation: { primary: ["home"], sections: [{ label: "Docs", items: ["home"] }] },
        brand: { logoSource: "assets/logo.svg" },
      }, null, 2)),
      writeFile(path.join(site, "content", "home.md"), [
        "---",
        "id: home",
        "title: Home",
        "description: Page with waste patterns.",
        "type: overview",
        "status: draft",
        "visibility: public",
        "tags: waste",
        "related:",
        "source_refs:",
        "---",
        "",
        '<nav><a href="#a">A</a> <a href="#b">B</a></nav>',
        "",
        "{{diagram:big-flow}}",
        "",
      ].join("\n")),
      writeFile(path.join(site, "diagrams", "big-flow.json"), JSON.stringify({
        id: "big-flow",
        kind: "flowchart",
        title: "Big inline flow",
        description: "A large inline Mermaid diagram.",
        summary: "A generated flowchart with many nodes to test large inline source detection.",
        source: { language: "mermaid", code: bigMermaid },
      }, null, 2)),
    ]);

    const result = runCli("check", "--site", site, "--json");
    assert.equal(result.status, 0, result.stderr);
    const payload = JSON.parse(result.stdout);
    const kinds = new Set(payload.tokens.waste.map((item) => item.kind));
    assert.ok(!kinds.has("repeated-frontmatter"));
    assert.ok(kinds.has("embedded-navigation"));
    assert.ok(kinds.has("large-inline-diagram"));

    const detectorReport = analyzeTokenCost({
      documents: [{ id: "home", title: "Home", sourcePath: "content/home.md", body: "Hello" }],
      diagrams: [],
      config: {},
      context: {},
      markdownForCopy: () => "---\nid: home\ntitle: Home\n---\n\nHello\n",
      renderLlmsIndex: () => "",
      renderManifestJson: () => "{}",
    });
    assert.ok(detectorReport.waste.some((item) => item.kind === "repeated-frontmatter"));
  } finally {
    await rm(site, { recursive: true, force: true });
  }
});
