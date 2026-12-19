import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const lines = (...items) => items.join("\n");

function runCheck(site, ...extraArgs) {
  return spawnSync(process.execPath, ["cli.mjs", "check", "--site", site, ...extraArgs], {
    cwd: projectRoot,
    encoding: "utf8",
  });
}

async function createMinimalSite() {
  const site = await mkdtemp(path.join(os.tmpdir(), "aurelius-check-json-"));
  await Promise.all([
    mkdir(path.join(site, "assets")),
    mkdir(path.join(site, "content")),
    mkdir(path.join(site, "diagrams")),
  ]);
  await Promise.all([
    writeFile(path.join(site, "assets", "logo.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8"/></svg>'),
    writeFile(path.join(site, "site.config.json"), JSON.stringify({
      siteTitle: "Check JSON Test",
      siteDescription: "Site mínimo para testar check --json.",
      navigation: { primary: ["home"], sections: [{ label: "Docs", items: ["home"] }] },
      brand: { logoSource: "assets/logo.svg" },
    }, null, 2)),
    writeFile(path.join(site, "content", "home.md"), lines(
      "---",
      "id: home",
      "title: Home",
      "description: Página inicial.",
      "type: overview",
      "status: observed",
      "visibility: public",
      "tags: start",
      "related:",
      "source_refs:",
      "---",
      "",
      "## Visão geral",
      "",
      "Conteúdo inicial.",
      "",
    )),
  ]);
  return site;
}

test("check --json returns empty issues array for a valid site", async () => {
  const site = await createMinimalSite();
  try {
    const result = runCheck(site, "--json");
    assert.equal(result.status, 0, result.stderr);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.ok, true);
    assert.deepEqual(payload.issues, []);
    assert.equal(payload.summary.documents, 1);
    assert.equal(payload.summary.diagrams, 0);
    assert.equal(payload.summary.issueCount, 0);
  } finally {
    await rm(site, { recursive: true, force: true });
  }
});

test("check --json reports known error codes with file, line, expected, and suggestion", async () => {
  const site = await createMinimalSite();
  try {
    await writeFile(path.join(site, "content", "home.md"), lines(
      "---",
      "id: home",
      "title: Home",
      "description: Página inicial.",
      "type: overview",
      "status: observed",
      "visibility: public",
      "tags: start",
      "related: missing-doc",
      "source_refs:",
      "---",
      "",
      "## Visão geral",
      "",
      "![Quebrada](asset:missing-image.png)",
      "",
      "{{diagram:broken-arch}}",
      "",
    ));
    await writeFile(path.join(site, "diagrams", "broken-arch.json"), JSON.stringify({
      id: "broken-arch",
      kind: "architecture",
      title: "",
      description: "Diagrama sem título.",
      zones: [],
      nodes: [
        { id: "a", kind: "backend", tag: "API", label: "A", x: 40, y: 40, width: 120, height: 80 },
      ],
      edges: [],
    }, null, 2));

    const result = runCheck(site, "--json");
    assert.equal(result.status, 1);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.ok, false);
    assert.ok(payload.issues.length >= 3, "expected at least 3 issues, got " + payload.issues.length);

    const brokenRelated = payload.issues.find((issue) => issue.code === "broken-related");
    assert.ok(brokenRelated, "missing broken-related issue");
    assert.equal(brokenRelated.file, "content/home.md");
    assert.equal(brokenRelated.line, 9);
    assert.ok(brokenRelated.expected);
    assert.ok(brokenRelated.suggestion);

    const missingAsset = payload.issues.find((issue) => issue.code === "missing-asset");
    assert.ok(missingAsset, "missing missing-asset issue");
    assert.equal(missingAsset.file, "content/home.md");
    assert.equal(missingAsset.line, 15);
    assert.ok(missingAsset.expected);
    assert.ok(missingAsset.suggestion);

    const invalidDiagram = payload.issues.find((issue) => issue.code === "invalid-diagram");
    assert.ok(invalidDiagram, "missing invalid-diagram issue");
    assert.equal(invalidDiagram.file, "diagrams/broken-arch.json");
    assert.ok(invalidDiagram.expected);
  } finally {
    await rm(site, { recursive: true, force: true });
  }
});

test("check without --json keeps human-readable output and exit codes", async () => {
  const site = await createMinimalSite();
  try {
    const valid = runCheck(site);
    assert.equal(valid.status, 0);
    assert.match(valid.stdout, /Documentation is valid:/);

    await writeFile(path.join(site, "content", "home.md"), lines(
      "---",
      "id: home",
      "title: Home",
      "description: Página inicial.",
      "type: overview",
      "status: observed",
      "visibility: public",
      "related: nope",
      "---",
      "",
      "## Visão geral",
      "",
    ));
    const invalid = runCheck(site);
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /Relação inexistente em home: nope|Unknown related document in home: nope/);
  } finally {
    await rm(site, { recursive: true, force: true });
  }
});
