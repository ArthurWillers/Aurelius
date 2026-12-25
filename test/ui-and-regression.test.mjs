import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const productDocsExample = path.join(projectRoot, "examples", "product-docs");
const bilingualExample = path.join(projectRoot, "examples", "bilingual-docs");

function runCli(...args) {
  return spawnSync(process.execPath, ["cli.mjs", ...args], {
    cwd: projectRoot,
    encoding: "utf8",
  });
}

test("built HTML includes dark theme, theme toggle, breadcrumbs, a11y, mobile, and search highlighting", async () => {
  const distDir = path.join(productDocsExample, "dist");
  try {
    const buildRes = runCli("build", "--site", productDocsExample);
    assert.equal(buildRes.status, 0, buildRes.stderr || buildRes.stdout);

    const gettingStarted = await readFile(path.join(distDir, "getting-started", "index.html"), "utf8");
    assert.match(gettingStarted, /aurelius-theme/);
    assert.match(gettingStarted, /data-theme-toggle/);
    assert.match(gettingStarted, /class="breadcrumb"/);
    assert.match(gettingStarted, /:root\[data-theme="dark"\]/);
    assert.match(gettingStarted, /:focus-visible/);
    assert.match(gettingStarted, /prefers-reduced-motion:\s*reduce/);
    assert.match(gettingStarted, /<mark>" \+ escapeHtml\(match\[0\]\) \+ "<\/mark>/);
    assert.match(gettingStarted, /search-empty/);
    assert.match(gettingStarted, /max-width:\s*68ch/);
  } finally {
    await rm(distDir, { recursive: true, force: true });
  }
});

test("UI changes do not regress token totals, llms.txt, or Markdown exports", () => {
  const checkJson = runCli("check", "--site", productDocsExample, "--json");
  assert.equal(checkJson.status, 0, checkJson.stderr || checkJson.stdout);
  const payload = JSON.parse(checkJson.stdout);
  assert.equal(payload.ok, true);
  assert.equal(payload.tokens.totals.documentsBytes, 46583);
  assert.equal(payload.tokens.totals.documentsEstimatedTokens, 11602);
  // manifest.json includes api/tree.json (+29 bytes added in Prompt 05)
  assert.equal(payload.tokens.totals.siteBytes, 52405);

  const biCheck = runCli("check", "--site", bilingualExample, "--json");
  const biPayload = JSON.parse(biCheck.stdout);
  assert.ok(biPayload.tokens.byLocale["pt-BR"]);
  assert.ok(biPayload.tokens.byLocale.en);
});
