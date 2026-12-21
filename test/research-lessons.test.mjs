import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const bilingualExample = path.join(projectRoot, "examples", "bilingual-docs");

function runCli(...args) {
  return spawnSync(process.execPath, ["cli.mjs", ...args], {
    cwd: projectRoot,
    encoding: "utf8",
  });
}

async function makeTempSite(config, docs, { views = {}, bilingual = false } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "aurelius-p2-"));
  await mkdir(path.join(dir, "assets"), { recursive: true });
  await mkdir(path.join(dir, "diagrams"), { recursive: true });
  await writeFile(
    path.join(dir, "assets", "logo.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>',
  );
  await writeFile(
    path.join(dir, "site.config.json"),
    JSON.stringify({
      siteTitle: "Test Site",
      language: "en",
      outputDirectory: "dist",
      brand: { title: "Test", logoSource: "assets/logo.svg", logoAlt: "Logo" },
      navigation: { primary: ["home"], sections: [{ label: "Docs", items: ["home"] }] },
      ...config,
    }),
  );
  if (bilingual) {
    for (const [relPath, content] of Object.entries(docs)) {
      const full = path.join(dir, "content", relPath);
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, content, "utf8");
    }
  } else {
    await mkdir(path.join(dir, "content"), { recursive: true });
    for (const [name, content] of Object.entries(docs)) {
      await writeFile(path.join(dir, "content", name), content, "utf8");
    }
  }
  if (Object.keys(views).length) {
    await mkdir(path.join(dir, "views"), { recursive: true });
    for (const [name, content] of Object.entries(views)) {
      await writeFile(path.join(dir, "views", name), JSON.stringify(content), "utf8");
    }
  }
  return dir;
}

test("check diagnostics report severity, support --strict, and backlinks finds references", async () => {
  const siteDir = await makeTempSite({}, {
    "home.md": "---\nid: home\ntitle: Home\ndescription: Home.\ntype: overview\nstatus: active\nvisibility: public\nrelated: draft-page\n---\n\nSee [draft](doc:draft-page) and [bad](http://invalid).\n",
    "draft-page.md": "---\nid: draft-page\ntitle: Draft Page\ndescription: Draft.\ntype: guide\nstatus: draft\nvisibility: public\n---\n\nWIP\n",
  });
  try {
    const normal = runCli("check", "--site", siteDir, "--json");
    assert.equal(normal.status, 0);
    const json = JSON.parse(normal.stdout);
    assert.equal(json.ok, true);
    assert.ok(json.issues.some((i) => i.code === "unlisted-in-nav" && i.severity === "warning"));
    assert.ok(json.issues.some((i) => i.code === "link-to-unpublished" && i.severity === "warning"));
    assert.ok(json.issues.some((i) => i.code === "invalid-external-link" && i.severity === "warning"));

    const strict = runCli("check", "--site", siteDir, "--json", "--strict");
    assert.equal(strict.status, 1);
    const strictJson = JSON.parse(strict.stdout);
    assert.equal(strictJson.ok, false);
    assert.ok(strictJson.issues.every((i) => i.severity === "error"));

    const backlinks = runCli("backlinks", "draft-page", "--site", siteDir, "--json");
    assert.equal(backlinks.status, 0);
    const bl = JSON.parse(backlinks.stdout);
    assert.ok(bl.referencedBy.some((r) => r.id === "home" && r.kind === "related"));
    assert.ok(bl.referencedBy.some((r) => r.id === "home" && r.kind === "link"));
  } finally {
    await rm(siteDir, { recursive: true, force: true });
  }
});

test("section-level i18n parity flags only the modified section and ignores reflow", async () => {
  const siteDir = await mkdtemp(path.join(os.tmpdir(), "aurelius-sec-parity-"));
  try {
    await cp(bilingualExample, siteDir, { recursive: true });
    // Sync a second section into home.md
    const ptHomePath = path.join(siteDir, "content", "pt-BR", "home.md");
    const enHomePath = path.join(siteDir, "content", "en", "home.md");
    await writeFile(ptHomePath, "---\nid: home\ntitle: Início\ndescription: Home.\ntype: overview\nstatus: active\nvisibility: public\n---\n\n## Visão geral {#overview}\n\nTexto inicial.\n\n## Detalhes {#details}\n\nSegundo bloco.\n");
    await writeFile(enHomePath, "---\nid: home\ntitle: Home\ndescription: Home.\ntype: overview\nstatus: active\nvisibility: public\n---\n\n## Overview {#overview}\n\nInitial text.\n\n## Details {#details}\n\nSecond block.\n");

    const syncRes = runCli("i18n", "sync", "--site", siteDir, "--doc", "home", "--locale", "en");
    assert.equal(syncRes.status, 0, syncRes.stderr);

    // Reflow whitespace only -> should NOT trigger stale section
    await writeFile(ptHomePath, "---\nid: home\ntitle: Início\ndescription: Home.\ntype: overview\nstatus: active\nvisibility: public\n---\n\n## Visão geral {#overview}\n\nTexto   inicial.\n\n## Detalhes {#details}\n\nSegundo\nbloco.\n");
    const afterReflow = JSON.parse(runCli("check", "--site", siteDir, "--json").stdout);
    assert.equal(afterReflow.issues.some((i) => i.code === "i18n-stale-section"), false);

    // Change only #details -> ONLY details section is reported
    await writeFile(ptHomePath, "---\nid: home\ntitle: Início\ndescription: Home.\ntype: overview\nstatus: active\nvisibility: public\n---\n\n## Visão geral {#overview}\n\nTexto inicial.\n\n## Detalhes {#details}\n\nSegundo bloco atualizado agora.\n");
    const afterEdit = JSON.parse(runCli("check", "--site", siteDir, "--json").stdout);
    const staleSections = afterEdit.issues.filter((i) => i.code === "i18n-stale-section");
    assert.equal(staleSections.length, 1);
    assert.match(staleSections[0].message, /details/);

    // Section ack resolves it
    const ackRes = runCli("i18n", "ack", "--site", siteDir, "--doc", "home", "--section", "details");
    assert.equal(ackRes.status, 0, ackRes.stderr);
    const afterAck = JSON.parse(runCli("check", "--site", siteDir, "--json").stdout);
    assert.equal(afterAck.issues.some((i) => i.code === "i18n-stale-section"), false);
  } finally {
    await rm(siteDir, { recursive: true, force: true });
  }
});

test("agent surface supports audience blocks, token-annotated/sliced llms.txt, 404.md, and search boost/exclude", async () => {
  const siteDir = await makeTempSite({
    agent: { llmsMaxChars: 200 },
    navigation: { primary: ["home", "secret"], sections: [{ label: "Docs", items: ["home", "secret"] }] },
  }, {
    "home.md": "---\nid: home\ntitle: Home\ndescription: Home page.\ntype: overview\nstatus: active\nvisibility: public\nsearch_boost: 3\n---\n\n## Main\n\n<!-- aurelius:human-only -->\nHuman-only paragraph.\n<!-- /aurelius:human-only -->\n\n<!-- aurelius:agent-only -->\nAgent-only instruction.\n<!-- /aurelius:agent-only -->\n",
    "secret.md": "---\nid: secret\ntitle: Hidden from index\ndescription: Excluded page.\ntype: guide\nstatus: active\nvisibility: public\nsearch_exclude: true\n---\n\n## Hidden\n\nuniquetermxyz\n",
  });
  try {
    const buildRes = runCli("build", "--site", siteDir);
    assert.equal(buildRes.status, 0, buildRes.stderr || buildRes.stdout);

    const dist = path.join(siteDir, "dist");
    const homeHtml = await readFile(path.join(dist, "index.html"), "utf8");
    const proseMatch = homeHtml.match(/<div class="prose">([\s\S]*?)<\/div>\s*<aside class="document-sidebar">/);
    assert.ok(proseMatch);
    const homeProse = proseMatch[1];
    const homeMd = await readFile(path.join(dist, "markdown", "home.md"), "utf8");
    assert.match(homeProse, /Human-only paragraph/);
    assert.doesNotMatch(homeProse, /Agent-only instruction/);
    assert.match(homeMd, /Agent-only instruction/);
    assert.doesNotMatch(homeMd, /Human-only paragraph/);

    // Sliced llms.txt when over threshold
    const llms = await readFile(path.join(dist, "llms.txt"), "utf8");
    assert.match(llms, /llms\/overview\.txt/);
    const slice = await readFile(path.join(dist, "llms", "overview.txt"), "utf8");
    assert.match(slice, /tokens\)/);

    // 404.md exists with entry points
    const notFound = await readFile(path.join(dist, "404.md"), "utf8");
    assert.match(notFound, /llms\.txt/);

    // search_exclude skips document from inverted index
    const searchIndex = JSON.parse(await readFile(path.join(dist, "api", "search-index.json"), "utf8"));
    assert.equal(searchIndex.terms.uniquetermxyz, undefined);
  } finally {
    await rm(siteDir, { recursive: true, force: true });
  }
});

test("aliases emit redirects in all locales, _redirects file, and collision error", async () => {
  const siteDir = await makeTempSite({
    i18n: { defaultLocale: "pt-BR", locales: ["pt-BR", "en"], labels: { "pt-BR": "PT", en: "EN" } },
    navigation: { primary: ["home", "guide"], sections: [{ label: "Docs", items: ["home", "guide"] }] },
  }, {
    "pt-BR/home.md": "---\nid: home\ntitle: Início\ndescription: Home.\ntype: overview\nstatus: active\nvisibility: public\n---\n\nOi\n",
    "pt-BR/guide.md": "---\nid: guide\ntitle: Guia\ndescription: Guide.\ntype: guide\nstatus: active\nvisibility: public\naliases: old-guide\n---\n\nCorpo\n",
    "en/home.md": "---\nid: home\ntitle: Home\ndescription: Home.\ntype: overview\nstatus: active\nvisibility: public\n---\n\nHi\n",
    "en/guide.md": "---\nid: guide\ntitle: Guide\ndescription: Guide.\ntype: guide\nstatus: active\nvisibility: public\naliases: old-guide\n---\n\nBody\n",
  }, { bilingual: true });
  try {
    const buildRes = runCli("build", "--site", siteDir);
    assert.equal(buildRes.status, 0, buildRes.stderr || buildRes.stdout);

    const dist = path.join(siteDir, "dist");
    const ptAlias = await readFile(path.join(dist, "pt-BR", "old-guide", "index.html"), "utf8");
    const enAlias = await readFile(path.join(dist, "en", "old-guide", "index.html"), "utf8");
    const redirects = await readFile(path.join(dist, "_redirects"), "utf8");
    assert.match(ptAlias, /guide\/index\.html/);
    assert.match(enAlias, /guide\/index\.html/);
    assert.match(redirects, /\/pt-BR\/old-guide \/pt-BR\/guide\/ 301/);
    assert.match(redirects, /\/en\/old-guide \/en\/guide\/ 301/);

    // Alias collision with real doc ID fails check
    const ptGuide = path.join(siteDir, "content", "pt-BR", "guide.md");
    await writeFile(ptGuide, (await readFile(ptGuide, "utf8")).replace("aliases: old-guide", "aliases: home"));
    const checkJson = JSON.parse(runCli("check", "--site", siteDir, "--json").stdout);
    assert.ok(checkJson.issues.some((i) => i.code === "alias-collision"));
  } finally {
    await rm(siteDir, { recursive: true, force: true });
  }
});

test("declarative views compute derived status and live references render in HTML and Markdown", async () => {
  const siteDir = await makeTempSite({
    navigation: { primary: ["home", "spec-a"], sections: [{ label: "Docs", items: ["home", "spec-a"] }] },
  }, {
    "home.md": "---\nid: home\ntitle: Home\ndescription: Home.\ntype: overview\nstatus: active\nvisibility: public\n---\n\nStatus of spec-a: {{ref:spec-a.status}}.\n\n{{view:specs}}\n",
    "spec-a.md": "---\nid: spec-a\ntitle: Spec A\ndescription: Spec.\ntype: spec\nstatus: approved\nvisibility: public\n---\n\nApproved.\n",
  }, {
    views: {
      "specs.json": {
        id: "specs",
        title: "Specifications",
        filter: { type: "spec" },
        columns: ["id", "title", "status", "derivedStatus"],
        deriveStatus: {
          rules: [{ when: { status: "approved" }, value: "ready" }],
          default: "open",
        },
      },
    },
  });
  try {
    const buildRes = runCli("build", "--site", siteDir);
    assert.equal(buildRes.status, 0, buildRes.stderr || buildRes.stdout);

    const homeHtml = await readFile(path.join(siteDir, "dist", "index.html"), "utf8");
    const homeMd = await readFile(path.join(siteDir, "dist", "markdown", "home.md"), "utf8");
    assert.match(homeHtml, /class="aurelius-view"/);
    assert.match(homeHtml, /<td>ready<\/td>/);
    assert.match(homeHtml, /class="live-ref"/);
    assert.match(homeMd, /\| spec-a \| \[Spec A\]\(doc:spec-a\) \| approved \| ready \|/);
    assert.match(homeMd, /\[Spec A \(status: approved\)\]\(doc:spec-a\)/);
  } finally {
    await rm(siteDir, { recursive: true, force: true });
  }
});
