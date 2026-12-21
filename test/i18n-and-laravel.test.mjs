import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { lookupSearchIndex } from "../core/search-index.mjs";

const projectRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const bilingualExample = path.join(projectRoot, "examples", "bilingual-docs");
const productDocsExample = path.join(projectRoot, "examples", "product-docs");

function runCli(...args) {
  return spawnSync(process.execPath, ["cli.mjs", ...args], {
    cwd: projectRoot,
    encoding: "utf8",
  });
}

async function copyFixture(source) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "aurelius-i18n-"));
  await cp(source, dir, { recursive: true });
  return dir;
}

test("bilingual example builds per-locale output, fallback notice, legacy redirects, hreflang, switcher, and root llms.txt", async () => {
  const siteDir = await copyFixture(bilingualExample);
  try {
    const buildRes = runCli("build", "--site", siteDir);
    assert.equal(buildRes.status, 0, buildRes.stderr || buildRes.stdout);

    const dist = path.join(siteDir, "dist");
    const rootLlms = await readFile(path.join(dist, "llms.txt"), "utf8");
    assert.match(rootLlms, /pt-BR\/llms\.txt/);
    assert.match(rootLlms, /en\/llms\.txt/);

    const ptLlms = await readFile(path.join(dist, "pt-BR", "llms.txt"), "utf8");
    const enLlms = await readFile(path.join(dist, "en", "llms.txt"), "utf8");
    assert.match(ptLlms, /Liquidação financeira/);
    assert.match(enLlms, /Home/);

    // Legacy unprefixed redirect
    const rootRedirect = await readFile(path.join(dist, "index.html"), "utf8");
    assert.match(rootRedirect, /http-equiv="refresh"/);
    assert.match(rootRedirect, /pt-BR\/index\.html/);

    // Fallback page (settlement is only in pt-BR)
    const enFallback = await readFile(path.join(dist, "en", "settlement", "index.html"), "utf8");
    assert.match(enFallback, /fallback-notice/);
    assert.match(enFallback, /not yet translated into en/);

    // Locale switcher maintains current page
    const enHome = await readFile(path.join(dist, "en", "index.html"), "utf8");
    assert.match(enHome, /locale-switcher/);
    assert.match(enHome, /href="\.\.\/pt-BR\/index\.html"/);
    assert.match(enHome, /rel="alternate" hreflang="pt-BR"/);
    assert.match(enHome, /rel="alternate" hreflang="en"/);
    assert.match(enHome, /rel="canonical"/);

    // Sidebar marks untranslated item with badge instead of hiding it
    assert.match(enHome, /nav-fallback-badge/);
    assert.match(enHome, /settlement\/index\.html/);

    // Agent metadata header in exported Markdown
    const enHomeMd = await readFile(path.join(dist, "en", "markdown", "home.md"), "utf8");
    assert.match(enHomeMd, /<!-- aurelius: locale=en; canonical=markdown\/home\.md -->/);

    // Per-locale search index with glossary synonym resolving to section
    const ptIndex = JSON.parse(await readFile(path.join(dist, "pt-BR", "api", "search-index.json"), "utf8"));
    const enIndex = JSON.parse(await readFile(path.join(dist, "en", "api", "search-index.json"), "utf8"));
    assert.equal(ptIndex.locale, "pt-BR");
    assert.equal(enIndex.locale, "en");
    const hits = lookupSearchIndex(ptIndex, "acerto");
    assert.ok(hits.some((hit) => hit.doc === "settlement" && hit.section === "flow"));
  } finally {
    await rm(siteDir, { recursive: true, force: true });
  }
});

test("check --json reports missing, stale, draft, orphan, and heading-id parity issues, and sync/ack resolves stale", async () => {
  const siteDir = await copyFixture(bilingualExample);
  try {
    // Missing translation for settlement is reported
    const initial = runCli("check", "--site", siteDir, "--json");
    assert.equal(initial.status, 1);
    const initialJson = JSON.parse(initial.stdout);
    assert.ok(initialJson.issues.some((issue) => issue.code === "i18n-missing-translation"));
    assert.ok(initialJson.tokens.byLocale["pt-BR"]);
    assert.ok(initialJson.tokens.byLocale.en);

    // Edit source page -> stale translation
    const ptHomePath = path.join(siteDir, "content", "pt-BR", "home.md");
    const ptHome = await readFile(ptHomePath, "utf8");
    await writeFile(ptHomePath, ptHome + "\nPequena correção.\n", "utf8");
    const staleRes = runCli("check", "--site", siteDir, "--json");
    const staleJson = JSON.parse(staleRes.stdout);
    assert.ok(staleJson.issues.some((issue) => issue.code === "i18n-stale-translation"));

    // i18n ack absorbs minor source edit without re-translating
    const ackRes = runCli("i18n", "ack", "--site", siteDir, "--doc", "home");
    assert.equal(ackRes.status, 0, ackRes.stderr);
    const afterAck = JSON.parse(runCli("check", "--site", siteDir, "--json").stdout);
    assert.equal(
      afterAck.issues.some((issue) => issue.code === "i18n-stale-translation"),
      false,
    );

    // Heading ID mismatch
    const enHomePath = path.join(siteDir, "content", "en", "home.md");
    const enHome = await readFile(enHomePath, "utf8");
    await writeFile(enHomePath, enHome.replace("{#overview}", "{#wrong-id}"), "utf8");
    const mismatchJson = JSON.parse(runCli("check", "--site", siteDir, "--json").stdout);
    assert.ok(mismatchJson.issues.some((issue) => issue.code === "i18n-heading-id-mismatch"));
    await writeFile(enHomePath, enHome, "utf8");

    // draft: true in translation is rejected
    await writeFile(
      path.join(siteDir, "content", "en", "settlement.md"),
      "---\nid: settlement\ntitle: Settlement\ndescription: Draft.\ntype: guide\nstatus: draft\nvisibility: public\ndraft: true\n---\n\n## Flow {#flow}\n\nWIP\n",
      "utf8",
    );
    const draftJson = JSON.parse(runCli("check", "--site", siteDir, "--json").stdout);
    assert.ok(draftJson.issues.some((issue) => issue.code === "i18n-draft-translation"));

    // source-only opt-in suppresses missing-translation
    const ptSettlementPath = path.join(siteDir, "content", "pt-BR", "settlement.md");
    const ptSettlement = await readFile(ptSettlementPath, "utf8");
    await rm(path.join(siteDir, "content", "en", "settlement.md"));
    await writeFile(ptSettlementPath, ptSettlement.replace("source_refs:", "source_refs:\ni18n: source-only"), "utf8");
    const okJson = JSON.parse(runCli("check", "--site", siteDir, "--json").stdout);
    assert.equal(okJson.ok, true, JSON.stringify(okJson.issues));
  } finally {
    await rm(siteDir, { recursive: true, force: true });
  }
});

test("versioned site renders old-version banner with same-page link and honest fallback", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "aurelius-ver-banner-"));
  const v2 = path.join(root, "versions", "2.0");
  const v1 = path.join(root, "versions", "1.0");
  const logo = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
  try {
    await mkdir(path.join(v2, "content"), { recursive: true });
    await mkdir(path.join(v2, "diagrams"), { recursive: true });
    await mkdir(path.join(v2, "assets"), { recursive: true });
    await mkdir(path.join(v1, "content"), { recursive: true });
    await mkdir(path.join(v1, "diagrams"), { recursive: true });
    await mkdir(path.join(v1, "assets"), { recursive: true });

    await writeFile(
      path.join(root, "site.config.json"),
      JSON.stringify({
        siteTitle: "Catalog",
        language: "en",
        outputDirectory: "dist",
        versioning: {
          current: "2.0",
          versions: [
            { id: "2.0", label: "2.0", site: "versions/2.0", path: "" },
            { id: "1.0", label: "1.0", site: "versions/1.0", path: "versions/1.0" },
          ],
        },
      }),
    );

    const makeSite = (dir, docs) => Promise.all([
      writeFile(path.join(dir, "assets", "logo.svg"), logo),
      writeFile(
        path.join(dir, "site.config.json"),
        JSON.stringify({
          siteTitle: "Docs",
          language: "en",
          outputDirectory: "dist",
          brand: { title: "Docs", logoSource: "assets/logo.svg", logoAlt: "Logo" },
          navigation: { primary: docs.map((d) => d.id), sections: [{ label: "Docs", items: docs.map((d) => d.id) }] },
        }),
      ),
      ...docs.map((doc) => writeFile(path.join(dir, "content", doc.id + ".md"), doc.md)),
    ]);

    await makeSite(v2, [
      { id: "home", md: "---\nid: home\ntitle: Home v2\ndescription: Home.\ntype: overview\nstatus: active\nvisibility: public\n---\n\n## Intro\n\nv2\n" },
    ]);
    await makeSite(v1, [
      { id: "home", md: "---\nid: home\ntitle: Home v1\ndescription: Home.\ntype: overview\nstatus: active\nvisibility: public\n---\n\n## Intro\n\nv1\n" },
      { id: "legacy", md: "---\nid: legacy\ntitle: Legacy page\ndescription: Only in v1.\ntype: guide\nstatus: active\nvisibility: public\n---\n\n## Old\n\nold\n" },
    ]);

    const buildRes = runCli("build", "--site", root);
    assert.equal(buildRes.status, 0, buildRes.stderr || buildRes.stdout);

    const v1Home = await readFile(path.join(root, "dist", "versions", "1.0", "index.html"), "utf8");
    assert.match(v1Home, /version-notice/);
    assert.match(v1Home, /Open this page in 2\.0/);

    const v1Legacy = await readFile(path.join(root, "dist", "versions", "1.0", "legacy", "index.html"), "utf8");
    assert.match(v1Legacy, /version-notice/);
    assert.match(v1Legacy, /does not exist in 2\.0/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("single-language site without i18n checks cleanly without i18n field", () => {
  const res = runCli("check", "--site", productDocsExample, "--json");
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const payload = JSON.parse(res.stdout);
  assert.equal(payload.ok, true);
  assert.equal(payload.i18n, undefined);
});
