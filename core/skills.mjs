import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { BUILTIN_PAGE_TYPES, resolvePageTypes } from "./schema-types.mjs";

export const SKILLS_VERSION = "1.0.0";

function hashSkillBody(body) {
  return createHash("sha256").update(body.trim(), "utf8").digest("hex").slice(0, 16);
}

function stampSkill(body) {
  const hash = hashSkillBody(body);
  return `<!-- aurelius-skill: version=${SKILLS_VERSION}; sha256=${hash} -->\n${body.trim()}\n`;
}

function parseStamp(content) {
  const match = String(content || "").match(/<!--\s*aurelius-skill:\s*version=([^;\s]+);\s*sha256=([a-f0-9]+)\s*-->/);
  if (!match) return null;
  const body = String(content).slice(match[0].length).trim();
  return { version: match[1], recordedHash: match[2], actualHash: hashSkillBody(body) };
}

function renderTypeSkill(name, schema) {
  const statusEnum = schema.fields?.status?.enum?.join(" | ") || "draft | active";
  const sections = (schema.sections || []).map((s) => `## ${s}`).join("\n");
  const fields = Object.entries(schema.fields || {})
    .map(([key, spec]) => `- \`${key}\`${spec.required ? " (required)" : ""}${spec.enum ? `: ${spec.enum.join(" | ")}` : ""}`)
    .join("\n");

  const body = `---
name: aurelius-${name}
description: Create, update, or validate a ${name} (${schema.label || name}) page in an Aurelius documentation site.
---

# ${schema.label || name}

Use \`aurelius new ${name} <id> --site <dir>\` to scaffold a page matching the project schema.

## Fields

${fields || "- status: " + statusEnum}

## Expected sections

${sections || "## Overview"}

## Validation

Run \`aurelius check --site <dir> --json\` after editing.
`;
  return stampSkill(body);
}

function renderParitySkill(config) {
  const locales = config?.i18n?.locales?.join(", ") || "pt-BR, en";
  const body = `---
name: aurelius-parity
description: Review and synchronize out-of-date translations flagged by Aurelius parity checks (${locales}).
---

# Translation parity

Run \`aurelius check --site <dir> --json\` to list \`i18n-missing-translation\`, \`i18n-stale-section\`, and \`i18n-glossary-mismatch\` issues.

## Commands

- \`aurelius i18n sync --site <dir> --doc <id> --locale <locale> [--section <sec>]\` after translating.
- \`aurelius i18n ack --site <dir> --doc <id> [--section <sec>]\` to absorb minor typo edits without re-translating.
`;
  return stampSkill(body);
}

export function generateSkills(config = {}) {
  const resolved = resolvePageTypes(config);
  const decision = resolved.decision || BUILTIN_PAGE_TYPES.decision;
  const question = resolved.question || BUILTIN_PAGE_TYPES.question;
  const proposal = resolved.proposal || BUILTIN_PAGE_TYPES.proposal;

  return {
    "aurelius-decision": renderTypeSkill("decision", decision),
    "aurelius-question": renderTypeSkill("question", question),
    "aurelius-proposal": renderTypeSkill("proposal", proposal),
    "aurelius-parity": renderParitySkill(config),
  };
}

export async function skillsStatus({ siteRoot, targetDir = null, config = null }) {
  const base = targetDir ? path.resolve(targetDir) : path.join(path.resolve(siteRoot), ".agents", "skills");
  const generated = generateSkills(config);
  const items = [];

  for (const [name, content] of Object.entries(generated)) {
    const file = path.join(base, name, "SKILL.md");
    const expectedStamp = parseStamp(content);
    try {
      const existing = await readFile(file, "utf8");
      const stamp = parseStamp(existing);
      let state = "edited";
      if (stamp && stamp.actualHash === stamp.recordedHash) {
        state = stamp.recordedHash === expectedStamp.recordedHash ? "installed" : "outdated";
      }
      items.push({ name, file, state, version: stamp?.version || null });
    } catch (error) {
      if (error?.code === "ENOENT") {
        items.push({ name, file, state: "not-installed", version: null });
      } else {
        throw error;
      }
    }
  }

  return { targetDir: base, version: SKILLS_VERSION, skills: items };
}

export async function installSkills({ siteRoot, targetDir = null, config = null, updateOnly = false }) {
  const generated = generateSkills(config);
  const status = await skillsStatus({ siteRoot, targetDir, config });
  const results = [];

  for (const entry of status.skills) {
    if (entry.state === "edited") {
      results.push({ name: entry.name, file: entry.file, action: "skipped-edited" });
      continue;
    }
    if (updateOnly && entry.state === "installed") {
      results.push({ name: entry.name, file: entry.file, action: "up-to-date" });
      continue;
    }
    await mkdir(path.dirname(entry.file), { recursive: true });
    await writeFile(entry.file, generated[entry.name], "utf8");
    results.push({ name: entry.name, file: entry.file, action: entry.state === "not-installed" ? "installed" : "updated" });
  }

  return { targetDir: status.targetDir, version: SKILLS_VERSION, results };
}
