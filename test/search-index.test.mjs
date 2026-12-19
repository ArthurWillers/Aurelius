import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  STOPWORDS,
  buildSearchIndex,
  lookupSearchIndex,
  normalizeQueryTerm,
  tokenizeText,
} from "../core/search-index.mjs";
import { extractPreamble, extractSections, parseMarkdown } from "../core/content.mjs";
import { searchProjection } from "../core/projections.mjs";
import { estimateTokens } from "../core/tokens.mjs";
import { buildDocumentation } from "../core/versioning.mjs";
import { readdir } from "node:fs/promises";

test("tokenizeText strips diacritics, filters stopwords, and splits code identifiers", () => {
  assert.equal(normalizeQueryTerm("Atenção!"), "atencao");
  assert.ok(STOPWORDS.includes("the"));
  assert.ok(STOPWORDS.includes("de"));

  const tokens = tokenizeText("Função de extractSections com source_refs e product-docs");
  assert.ok(tokens.includes("funcao"));
  assert.ok(!tokens.includes("de"));

  // Full and split forms for camelCase, snake_case, and kebab-case.
  assert.ok(tokens.includes("extractsections"));
  assert.ok(tokens.includes("extract"));
  assert.ok(tokens.includes("sections"));
  assert.ok(tokens.includes("source_refs"));
  assert.ok(tokens.includes("source"));
  assert.ok(tokens.includes("refs"));
  assert.ok(tokens.includes("product-docs"));
  assert.ok(tokens.includes("product"));
  assert.ok(tokens.includes("docs"));
});

test("buildSearchIndex ranks title and heading above body and handles missing terms", () => {
  const docs = [
    {
      id: "guide",
      title: "Configuração inicial",
      description: "Como preparar o ambiente.",
      tags: ["setup"],
      preamble: "Introdução rápida.",
      sections: [
        {
          id: "instalar",
          title: "Instalação",
          text: "Execute npm ci e rode extractSections.",
          markdown: "Execute `npm ci` e rode `extractSections`.",
        },
        {
          id: "notas",
          title: "Notas",
          text: "Configuração aparece só no corpo aqui.",
          markdown: "Configuração aparece só no corpo aqui.",
        },
      ],
    },
  ];

  const index = buildSearchIndex(docs);
  assert.equal(index.postingFormat, "[docIndex, sectionIndex (-1 = document), weight]");
  assert.ok(Array.isArray(index.documents));
  assert.ok(Array.isArray(index.sections));

  const configHits = lookupSearchIndex(index, "CONFIGURAÇÃO");
  assert.equal(configHits.length, 2);
  assert.equal(configHits[0].doc, "guide");
  assert.equal(configHits[0].section, null);
  assert.ok(configHits[0].weight > configHits[1].weight);

  const installHits = lookupSearchIndex(index, "instalacao");
  assert.equal(installHits[0].doc, "guide");
  assert.equal(installHits[0].section, "instalar");
  assert.equal(installHits[0].weight, index.weights.heading);

  assert.equal(lookupSearchIndex(index, "extractSections")[0].section, "instalar");
  assert.deepEqual(lookupSearchIndex(index, "termoinexistente"), []);
});

test("versioned catalog emits api/search-index.json per version and registers it in manifest and llms.txt", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "aurelius-search-index-"));
  const createVersion = async (dir, title, body) => {
    await mkdir(path.join(dir, "content"), { recursive: true });
    await mkdir(path.join(dir, "diagrams"), { recursive: true });
    await mkdir(path.join(dir, "assets"), { recursive: true });
    await writeFile(
      path.join(dir, "assets", "logo.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" fill="#111"/></svg>\n',
    );
    await writeFile(
      path.join(dir, "site.config.json"),
      JSON.stringify({
        siteTitle: title,
        siteDescription: "Version description.",
        language: "pt-BR",
        brand: { title, kicker: "Docs", logoSource: "assets/logo.svg" },
        navigation: { primary: ["home"], sections: [{ label: "Docs", items: ["home"] }] },
      }),
    );
    await writeFile(
      path.join(dir, "content", "home.md"),
      [
        "---",
        "id: home",
        "title: " + title,
        "description: Descrição.",
        "type: guide",
        "status: observed",
        "visibility: public",
        "tags: docs",
        "---",
        "",
        "## Seção principal",
        body,
      ].join("\n"),
    );
  };

  try {
    await writeFile(
      path.join(root, "site.config.json"),
      JSON.stringify({
        siteTitle: "Catalog",
        outputDirectory: "dist",
        language: "pt-BR",
        versioning: {
          current: "2.0",
          versions: [
            { id: "2.0", label: "2.0", site: "versions/2.0", path: "" },
            { id: "1.0", label: "1.0", site: "versions/1.0", path: "versions/1.0" },
          ],
        },
      }),
    );
    await createVersion(path.join(root, "versions/2.0"), "Docs v2", "Recurso exclusivo_v2.");
    await createVersion(path.join(root, "versions/1.0"), "Docs v1", "Recurso legado_v1.");

    await buildDocumentation({ site: root, checkOnly: false });

    const manifestV2 = JSON.parse(await readFile(path.join(root, "dist", "api", "manifest.json"), "utf8"));
    const llmsV2 = await readFile(path.join(root, "dist", "llms.txt"), "utf8");
    const indexV2 = JSON.parse(await readFile(path.join(root, "dist", "api", "search-index.json"), "utf8"));
    const indexV1 = JSON.parse(await readFile(path.join(root, "dist", "versions", "1.0", "api", "search-index.json"), "utf8"));

    assert.equal(manifestV2.entrypoints.searchIndex, "api/search-index.json");
    assert.match(llmsV2, /api\/search-index\.json/);
    assert.equal(lookupSearchIndex(indexV2, "exclusivo_v2").length, 1);
    assert.equal(lookupSearchIndex(indexV2, "legado_v1").length, 0);
    assert.equal(lookupSearchIndex(indexV1, "legado_v1").length, 1);
    assert.equal(lookupSearchIndex(indexV1, "exclusivo_v2").length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("examples/product-docs search-index.json is smaller than search.json and resolves terms to sections", async () => {
  const contentDir = path.resolve("examples/product-docs/content");
  const files = (await readdir(contentDir)).filter((name) => name.endsWith(".md")).sort();
  const documents = [];
  for (const name of files) {
    const raw = await readFile(path.join(contentDir, name), "utf8");
    const parsed = parseMarkdown(raw, name);
    const fm = parsed.frontmatter;
    documents.push({
      id: fm.id,
      title: fm.title,
      description: fm.description,
      tags: fm.tags,
      diagram: fm.diagram || null,
      body: parsed.body,
      preamble: extractPreamble(parsed.body),
      sections: extractSections(parsed.body, {
        documentPath: fm.id === "home" ? "index.html" : fm.id + "/index.html",
      }),
    });
  }

  const diagramsDir = path.resolve("examples/product-docs/diagrams");
  const diagramFiles = (await readdir(diagramsDir)).filter((name) => name.endsWith(".json")).sort();
  const diagrams = [];
  for (const name of diagramFiles) {
    diagrams.push(JSON.parse(await readFile(path.join(diagramsDir, name), "utf8")));
  }

  const searchRaw = JSON.stringify(documents.map((doc) => searchProjection(doc, diagrams)), null, 2) + "\n";
  const index = buildSearchIndex(documents);
  const indexRaw = JSON.stringify(index) + "\n";

  const hits = lookupSearchIndex(index, "source_refs");
  assert.ok(hits.length > 0);
  assert.ok(Buffer.byteLength(indexRaw, "utf8") < Buffer.byteLength(searchRaw, "utf8"));
  assert.ok(estimateTokens(indexRaw) < estimateTokens(searchRaw));
});
