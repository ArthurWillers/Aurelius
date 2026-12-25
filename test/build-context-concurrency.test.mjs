import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  backlinksForDocument,
  buildSiteDocumentation,
  createSiteContext,
  loadSiteSnapshot,
} from "../core/build.mjs";

async function makeIsolatedSite(prefix, { title, outputDirectory, marker, diagramId }) {
  const root = await mkdtemp(path.join(os.tmpdir(), `aurelius-${prefix}-`));
  await mkdir(path.join(root, "assets"), { recursive: true });
  await mkdir(path.join(root, "content"), { recursive: true });
  await mkdir(path.join(root, "diagrams"), { recursive: true });

  await writeFile(
    path.join(root, "assets", "logo.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" role="img" aria-label="Logo"><rect width="16" height="16"/></svg>',
  );

  await writeFile(
    path.join(root, "site.config.json"),
    JSON.stringify(
      {
        siteTitle: title,
        siteDescription: `Description for ${marker}`,
        language: "en",
        outputDirectory,
        brand: {
          title,
          name: title,
          logoSource: "assets/logo.svg",
          logoAlt: "Logo",
        },
        navigation: {
          primary: ["home", "guide"],
          sections: [{ label: "Docs", items: ["home", "guide"] }],
        },
      },
      null,
      2,
    ),
  );

  await writeFile(
    path.join(root, "content", "home.md"),
    [
      "---",
      "id: home",
      `title: ${title} Home`,
      `description: Home page for ${marker}`,
      "type: overview",
      "status: active",
      "visibility: public",
      "tags: home",
      "related: guide",
      "source_refs:",
      `diagram: ${diagramId}`,
      "---",
      "",
      `## Overview ${marker}`,
      "",
      `Unique body token: ${marker}.`,
      "",
      `{{diagram:${diagramId}}}`,
      "",
    ].join("\n"),
  );

  await writeFile(
    path.join(root, "content", "guide.md"),
    [
      "---",
      "id: guide",
      `title: ${title} Guide`,
      `description: Guide for ${marker}`,
      "type: guide",
      "status: active",
      "visibility: public",
      "tags: guide",
      "related: home",
      "source_refs:",
      "---",
      "",
      `## Details ${marker}`,
      "",
      `See [the home page](doc:home) for ${marker}.`,
      "",
    ].join("\n"),
  );

  await writeFile(
    path.join(root, "diagrams", `${diagramId}.json`),
    JSON.stringify(
      {
        id: diagramId,
        kind: "architecture",
        title: `Architecture ${marker}`,
        description: `Diagram description for ${marker}`,
        zones: [{ label: "CORE", x: 20, y: 20, width: 320, height: 180 }],
        nodes: [
          { id: "a", kind: "input", tag: "INPUT", label: `Input ${marker}`, detail: "entry", x: 40, y: 60, width: 120, height: 80 },
          { id: "b", kind: "focal", tag: "CORE", label: `Core ${marker}`, detail: "engine", x: 200, y: 60, width: 120, height: 80 },
        ],
        edges: [{ id: "e1", from: "a", to: "b", label: "FLOW" }],
      },
      null,
      2,
    ),
  );

  return root;
}

test("createSiteContext produces an immutable context and build does not retain previous siteRoot", async () => {
  const siteA = await makeIsolatedSite("ctx-a", {
    title: "Site Alpha",
    outputDirectory: "out-alpha",
    marker: "ALPHA_ONLY_TOKEN",
    diagramId: "alpha-arch",
  });
  try {
    const ctx = createSiteContext(siteA);
    assert.equal(Object.isFrozen(ctx), true);
    assert.equal(ctx.siteRoot, path.resolve(siteA));
    assert.equal(ctx.contentDirectory, path.join(path.resolve(siteA), "content"));
    assert.equal(ctx.diagramsDirectory, path.join(path.resolve(siteA), "diagrams"));

    const report = await buildSiteDocumentation({ siteRoot: siteA, checkOnly: true, json: true, runHooks: false });
    assert.equal(report.ok, true);

    await assert.rejects(
      () => buildSiteDocumentation({ checkOnly: true, json: true, runHooks: false }),
      /Specify a site to build/,
    );
  } finally {
    await rm(siteA, { recursive: true, force: true });
  }
});

test("concurrent builds, checks, snapshots, and backlinks across distinct sites stay fully isolated", async () => {
  const siteA = await makeIsolatedSite("conc-a", {
    title: "Site Alpha",
    outputDirectory: "dist-alpha",
    marker: "ALPHA_MARKER_111",
    diagramId: "alpha-map",
  });
  const siteB = await makeIsolatedSite("conc-b", {
    title: "Site Beta",
    outputDirectory: "dist-beta",
    marker: "BETA_MARKER_222",
    diagramId: "beta-map",
  });

  try {
    const [checkA, checkB, snapA, snapB, linksA, linksB] = await Promise.all([
      buildSiteDocumentation({ siteRoot: siteA, checkOnly: true, json: true, runHooks: false }),
      buildSiteDocumentation({ siteRoot: siteB, checkOnly: true, json: true, runHooks: false }),
      loadSiteSnapshot({ siteArgument: siteA }),
      loadSiteSnapshot({ siteArgument: siteB }),
      backlinksForDocument({ siteArgument: siteA, targetId: "home" }),
      backlinksForDocument({ siteArgument: siteB, targetId: "home" }),
      buildSiteDocumentation({ siteRoot: siteA, runHooks: false }),
      buildSiteDocumentation({ siteRoot: siteB, runHooks: false }),
    ]);

    assert.equal(checkA.ok, true);
    assert.equal(checkB.ok, true);
    assert.equal(snapA.config.siteTitle, "Site Alpha");
    assert.equal(snapB.config.siteTitle, "Site Beta");
    assert.ok(snapA.documents.every((d) => d.sourcePath.startsWith("content")));
    assert.ok(snapB.documents.every((d) => d.sourcePath.startsWith("content")));
    assert.ok(linksA.referencedBy.some((r) => r.id === "guide" && r.title === "Site Alpha Guide"));
    assert.ok(linksB.referencedBy.some((r) => r.id === "guide" && r.title === "Site Beta Guide"));

    const [htmlA, htmlB, apiIndexA, apiIndexB, llmsA, llmsB] = await Promise.all([
      readFile(path.join(siteA, "dist-alpha", "index.html"), "utf8"),
      readFile(path.join(siteB, "dist-beta", "index.html"), "utf8"),
      readFile(path.join(siteA, "dist-alpha", "api", "index.json"), "utf8"),
      readFile(path.join(siteB, "dist-beta", "api", "index.json"), "utf8"),
      readFile(path.join(siteA, "dist-alpha", "llms.txt"), "utf8"),
      readFile(path.join(siteB, "dist-beta", "llms.txt"), "utf8"),
    ]);

    assert.match(htmlA, /ALPHA_MARKER_111/);
    assert.doesNotMatch(htmlA, /BETA_MARKER_222/);
    assert.match(htmlB, /BETA_MARKER_222/);
    assert.doesNotMatch(htmlB, /ALPHA_MARKER_111/);

    const parsedIndexA = JSON.parse(apiIndexA);
    const parsedIndexB = JSON.parse(apiIndexB);
    assert.equal(parsedIndexA.title, "Site Alpha");
    assert.deepEqual(parsedIndexA.diagrams.map((d) => d.id), ["alpha-map"]);
    assert.equal(parsedIndexB.title, "Site Beta");
    assert.deepEqual(parsedIndexB.diagrams.map((d) => d.id), ["beta-map"]);

    assert.match(llmsA, /Site Alpha/);
    assert.doesNotMatch(llmsA, /Site Beta/);
    assert.match(llmsB, /Site Beta/);
    assert.doesNotMatch(llmsB, /Site Alpha/);
  } finally {
    await rm(siteA, { recursive: true, force: true });
    await rm(siteB, { recursive: true, force: true });
  }
});
