import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createHeadingSlugger, extractPreamble, extractSections } from "../core/content.mjs";
import { documentSchema } from "../core/schemas.mjs";
import { buildDocumentation } from "../core/versioning.mjs";

test("extractPreamble preserves markdown before first heading outside code fences", () => {
  const body = [
    "Intro paragraph.",
    "",
    "```md",
    "# Not a heading",
    "```",
    "",
    "Still preamble.",
    "",
    "## First section",
    "Section content.",
  ].join("\n");

  assert.equal(
    extractPreamble(body),
    ["Intro paragraph.", "", "```md", "# Not a heading", "```", "", "Still preamble."].join("\n"),
  );
  assert.equal(extractPreamble("## Only section\nBody"), "");
});

test("extractSections keeps full markdown, headingPath, anchor href, and diagram refs", () => {
  const body = [
    "Preamble line before headings.",
    "",
    "## Overview",
    "Summary line.",
    "",
    "| Col A | Col B |",
    "| --- | --- |",
    "| 1 | 2 |",
    "",
    "- item one",
    "- item two",
    "",
    "```js",
    "# Fake heading inside code",
    "const value = 42;",
    "```",
    "",
    "{{diagram:flow-overview}}",
    "{{diagram:flow-overview}}",
    "",
    "### Details",
    "Child body.",
    "",
    "{{canvas:lifecycle-map}}",
    "",
    "## Overview",
    "Duplicate heading section.",
  ].join("\n");

  const nextSlug = createHeadingSlugger();
  const sections = extractSections(body, { documentPath: "guide/index.html" });

  assert.equal(sections.length, 3);
  assert.deepEqual(
    sections.map((section) => section.id),
    [nextSlug("Overview"), nextSlug("Details"), nextSlug("Overview")],
  );
  assert.deepEqual(
    sections.map((section) => section.href),
    ["guide/index.html#overview", "guide/index.html#details", "guide/index.html#overview-2"],
  );
  assert.deepEqual(
    sections.map((section) => section.headingPath),
    [["Overview"], ["Overview", "Details"], ["Overview"]],
  );

  // Parent section keeps its own code, table, list, and diagram directive, without child body.
  assert.match(sections[0].markdown, /\| Col A \| Col B \|/);
  assert.match(sections[0].markdown, /- item one/);
  assert.match(sections[0].markdown, /```js\n# Fake heading inside code\nconst value = 42;\n```/);
  assert.match(sections[0].markdown, /\{\{diagram:flow-overview\}\}/);
  assert.doesNotMatch(sections[0].markdown, /Child body\./);
  assert.deepEqual(sections[0].diagrams, [
    { id: "flow-overview", api: "api/diagrams/flow-overview.json" },
  ]);

  // Existing flat text still omits fenced code and directive lines.
  assert.doesNotMatch(sections[0].text, /Fake heading inside code/);
  assert.doesNotMatch(sections[0].text, /flow-overview/);

  // Child section holds canvas reference and its own markdown.
  assert.match(sections[1].markdown, /Child body\./);
  assert.match(sections[1].markdown, /\{\{canvas:lifecycle-map\}\}/);
  assert.deepEqual(sections[1].diagrams, [
    { id: "lifecycle-map", api: "api/diagrams/lifecycle-map.json" },
  ]);

  // Duplicate heading section keeps unique slug and its own content.
  assert.equal(sections[2].id, "overview-2");
  assert.equal(sections[2].markdown, "Duplicate heading section.");
  assert.deepEqual(sections[2].diagrams, []);
});

test("build emits document preamble, enriched sections, updated schema, and keeps search.json lean", async () => {
  const siteRoot = await mkdtemp(path.join(os.tmpdir(), "aurelius-sections-"));
  try {
    await mkdir(path.join(siteRoot, "content"), { recursive: true });
    await mkdir(path.join(siteRoot, "diagrams"), { recursive: true });
    await mkdir(path.join(siteRoot, "assets"), { recursive: true });
    await writeFile(
      path.join(siteRoot, "assets", "logo.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" fill="#111"/></svg>\n',
    );
    await writeFile(
      path.join(siteRoot, "site.config.json"),
      JSON.stringify({
        siteTitle: "Sections Test",
        siteDescription: "Verifies recoverable section markdown.",
        language: "en",
        brand: { title: "Sections", kicker: "Test", logoSource: "assets/logo.svg" },
        navigation: { primary: ["home"], sections: [{ label: "Docs", items: ["home"] }] },
      }),
    );
    await writeFile(
      path.join(siteRoot, "diagrams", "sample-flow.json"),
      JSON.stringify({
        id: "sample-flow",
        kind: "architecture",
        title: "Sample flow",
        description: "Minimal diagram.",
        nodes: [{ id: "a", kind: "input", tag: "INPUT", label: "A", detail: "start", x: 40, y: 40, width: 120, height: 80 }],
        edges: [],
      }),
    );
    await writeFile(
      path.join(siteRoot, "content", "home.md"),
      [
        "---",
        "id: home",
        "title: Home",
        "description: Home description.",
        "type: guide",
        "status: observed",
        "visibility: public",
        "tags: docs",
        "---",
        "",
        "Intro before the first heading.",
        "",
        "## Architecture",
        "Body line.",
        "",
        "```sh",
        "echo hello",
        "```",
        "",
        "{{diagram:sample-flow}}",
        "",
        "### Notes",
        "Nested note.",
      ].join("\n"),
    );

    await buildDocumentation({ site: siteRoot, checkOnly: false });

    const docJson = JSON.parse(await readFile(path.join(siteRoot, "dist", "api", "documents", "home.json"), "utf8"));
    const searchJson = JSON.parse(await readFile(path.join(siteRoot, "dist", "api", "search.json"), "utf8"));
    const schema = documentSchema();

    assert.equal(docJson.preamble, "Intro before the first heading.");
    assert.equal(docJson.sections.length, 2);
    assert.equal(docJson.sections[0].href, "index.html#architecture");
    assert.deepEqual(docJson.sections[0].headingPath, ["Architecture"]);
    assert.match(docJson.sections[0].markdown, /echo hello/);
    assert.deepEqual(docJson.sections[0].diagrams, [{ id: "sample-flow", api: "api/diagrams/sample-flow.json" }]);
    assert.deepEqual(docJson.sections[1].headingPath, ["Architecture", "Notes"]);
    assert.equal(docJson.sections[1].href, "index.html#notes");

    // api/search.json keeps the legacy section shape.
    assert.deepEqual(Object.keys(searchJson[0].sections[0]).sort(), ["id", "level", "line", "text", "title"]);

    // Schema documents preamble and enriched section properties.
    assert.ok(schema.required.includes("preamble"));
    assert.ok(schema.$defs.section.required.includes("markdown"));
    assert.ok(schema.$defs.section.required.includes("headingPath"));
    assert.ok(schema.$defs.section.required.includes("href"));
    assert.ok(schema.$defs.section.required.includes("diagrams"));
    assert.ok(schema.$defs.sectionDiagramReference);
  } finally {
    await rm(siteRoot, { recursive: true, force: true });
  }
});
