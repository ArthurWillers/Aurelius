#!/usr/bin/env node

import { writeSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { backlinksForDocument, initializeDocumentation, issueFromError, syncI18n } from "./core/build.mjs";
import { resolvePageTypes, scaffoldPageFromSchema } from "./core/schema-types.mjs";
import { normalizedConfig } from "./core/config.mjs";
import { queryRead, querySchema, querySearch, queryTree, startMcpServer } from "./core/mcp.mjs";
import { installSkills, skillsStatus } from "./core/skills.mjs";
import { buildDocumentation, resolveCurrentVersionSite } from "./core/versioning.mjs";
import { developDocumentation } from "./core/dev.mjs";
import { initializeVisual, listVisualTypes } from "./core/scaffold.mjs";

const optionValue = (name) => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
};

function usage() {
  console.log(
    [
      "Aurelius — static documentation for people and agents.",
      "",
      "Commands:",
      "  aurelius init <pasta> [--title <titulo>] [--logo <marca.svg|marca.png|marca.jpeg|marca.jpg>]",
      "  aurelius new <type> <id> --site <pasta> [--title <titulo>]",
      "  aurelius check --site <pasta> [--json] [--strict]",
      "  aurelius backlinks <docId> --site <pasta> [--json]",
      "  aurelius tree --site <pasta> [--locale <loc>] [--json]",
      "  aurelius search <query> --site <pasta> [--locale <loc>] [--limit N] [--json]",
      "  aurelius read <id> --site <pasta> [--section <sec>] [--locale <loc>] [--max-tokens N] [--json]",
      "  aurelius schema --site <pasta> [--json]",
      "  aurelius mcp --site <pasta>",
      "  aurelius agents-index --site <pasta>",
      "  aurelius skills <install|status|update> --site <pasta> [--target <dir>] [--json]",
      "  aurelius build --site <pasta>",
      "  aurelius dev --site <pasta> [--port 4173]",
      "  aurelius i18n sync --site <pasta> [--doc <id>] [--locale <locale>] [--section <id>]",
      "  aurelius i18n ack --site <pasta> [--doc <id>] [--section <id>]",
      "  aurelius visual init <id> --site <pasta> --kind <tipo> [--format mermaid|html|svg]",
      "  aurelius visual types",
      "  aurelius help",
      "",
      "Inside the Aurelius repository, use: npm run aurelius -- <command>.",
    ].join("\n"),
  );
}

const command = process.argv[2];
const legacyBuild = command === "--site" || command === "--check";
const visualCommand = process.argv[3];
const jsonOutput = process.argv.includes("--json");
const strictMode = process.argv.includes("--strict");
const isJsonCheck = command === "check" && jsonOutput;

async function runCheckCommand() {
  const report = await buildDocumentation({ site: optionValue("--site"), checkOnly: true, json: jsonOutput, strict: strictMode });
  if (jsonOutput && report) {
    writeSync(1, JSON.stringify(report, null, 2) + "\n");
    if (!report.ok) process.exitCode = 1;
  }
}

async function runBacklinksCommand() {
  const targetId = process.argv[3];
  const site = await resolveCurrentVersionSite(optionValue("--site"));
  const result = await backlinksForDocument({ siteArgument: site, targetId });
  if (jsonOutput) {
    writeSync(1, JSON.stringify(result, null, 2) + "\n");
    return;
  }
  if (!result.referencedBy.length) {
    console.log(`No backlinks found for "${targetId}".`);
    return;
  }
  console.log(`Backlinks for "${targetId}" (${result.referencedBy.length}):`);
  for (const ref of result.referencedBy) {
    console.log(`  - [${ref.kind}] ${ref.id} (${ref.sourcePath}) — ${ref.title}`);
  }
}

async function runVisualCommand() {
  if (visualCommand === "init") {
    const site = await resolveCurrentVersionSite(optionValue("--site"));
    return initializeVisual({
      id: process.argv[4],
      site,
      kind: optionValue("--kind"),
      format: optionValue("--format"),
    });
  }
  if (visualCommand === "types") {
    // `visual types` is commonly consumed by agents through a piped child
    // process; write synchronously so a zero-work Promise cannot end before
    // the pipe is flushed.
    writeSync(1, listVisualTypes() + "\n");
    return Promise.resolve();
  }
  if (visualCommand === "help" || visualCommand === "--help" || !visualCommand) return Promise.resolve(usage());
  return Promise.reject(new Error("Unknown visual subcommand: " + visualCommand + "\n\nUse `aurelius visual types` to list types."));
}

async function runI18nCommand() {
  const subcommand = process.argv[3];
  if (subcommand !== "sync" && subcommand !== "ack") {
    return Promise.reject(new Error("Unknown i18n subcommand: " + (subcommand || "") + "\n\nUse `aurelius i18n sync` or `aurelius i18n ack`."));
  }
  const site = await resolveCurrentVersionSite(optionValue("--site"));
  const result = await syncI18n({
    siteArgument: site,
    docId: optionValue("--doc") || null,
    locale: optionValue("--locale") || null,
    sectionId: optionValue("--section") || null,
    ack: subcommand === "ack",
  });
  console.log(
    (subcommand === "ack" ? "i18n ack" : "i18n sync") +
      ": updated " + result.updated + " translation entr" + (result.updated === 1 ? "y" : "ies") +
      " in " + path.relative(process.cwd(), result.file),
  );
}

async function runNewCommand() {
  const typeName = process.argv[3];
  const id = process.argv[4];
  const siteArg = optionValue("--site");
  if (!typeName || !id || !siteArg) {
    return Promise.reject(new Error("Usage: aurelius new <type> <id> --site <dir> [--title <title>]"));
  }
  const site = await resolveCurrentVersionSite(siteArg);
  const config = normalizedConfig(JSON.parse(await readFile(path.join(site, "site.config.json"), "utf8")));
  const pageTypes = resolvePageTypes(config);
  const content = scaffoldPageFromSchema({ typeName, id, title: optionValue("--title") || id, pageTypes });
  const targetDir = config.i18n ? path.join(site, "content", config.i18n.defaultLocale) : path.join(site, "content");
  await mkdir(targetDir, { recursive: true });
  const outFile = path.join(targetDir, id + ".md");
  await writeFile(outFile, content, { flag: "wx", encoding: "utf8" });
  console.log("Created " + path.relative(process.cwd(), outFile));
}

async function runTreeCommand() {
  const site = await resolveCurrentVersionSite(optionValue("--site"));
  const data = await queryTree({
    siteRoot: site,
    locale: optionValue("--locale") || null,
    responseFormat: process.argv.includes("--detailed") ? "detailed" : "concise",
  });
  if (jsonOutput) {
    writeSync(1, JSON.stringify(data, null, 2) + "\n");
    return;
  }
  console.log(`${data.siteTitle} (${data.locale}) — ${data.documentCount} docs, ~${data.totalEstimatedTokens} tokens`);
  for (const node of data.nodes) {
    console.log(`  - ${node.id} [${node.type}/${node.status}] (~${node.estimatedTokens}t)${node.is_fallback ? " [fallback]" : ""}`);
    for (const sec of node.sections) {
      console.log(`      • #${sec.id} ${sec.title} (~${sec.estimatedTokens}t)`);
    }
  }
}

async function runSearchCommand() {
  const query = process.argv[3] || "";
  const site = await resolveCurrentVersionSite(optionValue("--site"));
  const data = await querySearch({
    siteRoot: site,
    query,
    locale: optionValue("--locale") || null,
    limit: Number(optionValue("--limit")) || 10,
    responseFormat: process.argv.includes("--detailed") ? "detailed" : "concise",
  });
  if (jsonOutput) {
    writeSync(1, JSON.stringify(data, null, 2) + "\n");
    return;
  }
  for (const r of data.results) {
    console.log(`- ${r.doc}${r.section ? "#" + r.section : ""} (score ${r.score}, ~${r.sectionEstimatedTokens}t / ~${r.pageEstimatedTokens}t page)`);
  }
}

async function runReadCommand() {
  const ids = (process.argv[3] || "").split(",").filter(Boolean);
  const site = await resolveCurrentVersionSite(optionValue("--site"));
  const data = await queryRead({
    siteRoot: site,
    ids,
    section: optionValue("--section") || null,
    locale: optionValue("--locale") || null,
    maxTokens: Number(optionValue("--max-tokens")) || 4000,
  });
  if (jsonOutput) {
    writeSync(1, JSON.stringify(data, null, 2) + "\n");
    return;
  }
  for (const doc of data.documents) {
    console.log(doc.markdown || doc.error);
  }
}

async function runSchemaCommand() {
  const site = await resolveCurrentVersionSite(optionValue("--site"));
  const data = await querySchema({ siteRoot: site });
  writeSync(1, JSON.stringify(data, null, 2) + "\n");
}

async function runAgentsIndexCommand() {
  const site = await resolveCurrentVersionSite(optionValue("--site"));
  const tree = await queryTree({ siteRoot: site, responseFormat: "concise" });
  const lines = [
    `<!-- aurelius:agents-index site="${tree.siteTitle}" locale="${tree.locale}" -->`,
    `Docs (${tree.documentCount} pages, ~${tree.totalEstimatedTokens} tokens). Prefer MCP tools (\`aurelius_tree\`, \`aurelius_search\`, \`aurelius_read\`) or \`dist/api/tree.json\` & \`dist/api/search-index.json\`.`,
    "",
    ...tree.nodes.slice(0, 40).map((n) => `- \`${n.id}\` (${n.type}/${n.status}, ~${n.estimatedTokens}t): ${n.summary || n.title}`),
  ];
  const output = lines.join("\n").slice(0, 3900) + "\n";
  writeSync(1, output);
}

async function runMcpCommand() {
  const site = await resolveCurrentVersionSite(optionValue("--site"));
  startMcpServer({ siteRoot: site });
  return new Promise(() => {});
}

async function runSkillsCommand() {
  const subcommand = process.argv[3] || "status";
  if (!["install", "status", "update"].includes(subcommand)) {
    return Promise.reject(new Error("Unknown skills subcommand: " + subcommand + "\n\nUse install, status, or update."));
  }
  const site = await resolveCurrentVersionSite(optionValue("--site"));
  const config = normalizedConfig(JSON.parse(await readFile(path.join(site, "site.config.json"), "utf8")));
  const targetDir = optionValue("--target") || null;
  const result = subcommand === "status"
    ? await skillsStatus({ siteRoot: site, targetDir, config })
    : await installSkills({ siteRoot: site, targetDir, config, updateOnly: subcommand === "update" });
  if (jsonOutput) {
    writeSync(1, JSON.stringify(result, null, 2) + "\n");
    return;
  }
  if (subcommand === "status") {
    for (const s of result.skills) console.log(`- ${s.name}: ${s.state} (${s.file})`);
  } else {
    for (const r of result.results) console.log(`- ${r.name}: ${r.action} (${r.file})`);
  }
}

const action =
  command === "init"
    ? initializeDocumentation(process.argv[3])
    : command === "new"
      ? runNewCommand()
      : command === "skills"
        ? runSkillsCommand()
        : command === "i18n"
        ? runI18nCommand()
        : command === "visual"
          ? runVisualCommand()
          : command === "check"
            ? runCheckCommand()
            : command === "backlinks"
              ? runBacklinksCommand()
              : command === "tree"
                ? runTreeCommand()
                : command === "search"
                  ? runSearchCommand()
                  : command === "read"
                    ? runReadCommand()
                    : command === "schema"
                      ? runSchemaCommand()
                      : command === "mcp"
                        ? runMcpCommand()
                        : command === "agents-index"
                          ? runAgentsIndexCommand()
                          : command === "build"
          ? buildDocumentation({ site: optionValue("--site") })
          : command === "dev"
            ? developDocumentation()
            : command === "help" || command === "--help" || !command
              ? Promise.resolve(usage())
              : legacyBuild
                ? buildDocumentation({ site: optionValue("--site"), checkOnly: process.argv.includes("--check") })
                : Promise.reject(new Error("Unknown command: " + command + "\n\nUse `aurelius help` to list commands."));

action.catch((error) => {
  if (isJsonCheck) {
    const siteArg = optionValue("--site");
    const sitePath = siteArg ? path.resolve(process.cwd(), siteArg) : null;
    const issue = issueFromError(error, sitePath);
    writeSync(1, JSON.stringify({
      ok: false,
      issues: [issue],
      summary: { documents: 0, diagrams: 0, issueCount: 1 },
    }, null, 2) + "\n");
    process.exitCode = 1;
    return;
  }
  console.error("Aurelius failed:\n" + error.stack);
  process.exitCode = 1;
});
