import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { BUILTIN_PAGE_TYPES, resolvePageTypes } from "./schema-types.mjs";

export const SKILLS_VERSION = "1.2.0";

const BUILTIN_TYPE_INVARIANTS = Object.freeze({
  decision: [
    "When `status` is `superseded`, frontmatter `superseded_by` must point to an existing document `id` (`decision-missing-supersession`).",
    "Remove all `<!-- TODO: ... -->` markers before committing (`unfilled-template`).",
  ],
  question: [
    "When `status` is `closed`, frontmatter `closed_by` must point to an existing decision or document `id` (`question-missing-resolution`).",
    "Remove all `<!-- TODO: ... -->` markers before committing (`unfilled-template`).",
  ],
  proposal: [
    "Keep `Drawbacks`, `Alternatives`, and `No-gos` filled before moving past `draft` (`type-missing-section`, `unfilled-template`).",
  ],
});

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

function formatTransitions(transitions = {}) {
  const entries = Object.entries(transitions);
  if (!entries.length) return "";
  return entries
    .map(([from, targets]) => `- \`${from}\` -> ${targets.length ? targets.map((t) => `\`${t}\``).join(", ") : "(terminal)"}`)
    .join("\n");
}

function formatApplicableRules(name, rules = []) {
  const matching = (Array.isArray(rules) ? rules : []).filter(
    (rule) => !rule.targetType || rule.targetType === name,
  );
  if (!matching.length) return "";
  return matching
    .map((rule) => `- \`${rule.id}\` (${rule.severity || "error"}): ${rule.message || `${rule.when?.field} ${rule.when?.op}`}`)
    .join("\n");
}

function renderTypeSkill(name, schema, config = {}) {
  const statusEnum = schema.fields?.status?.enum?.join(" | ") || "draft | active";
  const sections = (schema.sections || []).map((s) => `## ${s}`).join("\n");
  const fields = Object.entries(schema.fields || {})
    .map(([key, spec]) => `- \`${key}\`${spec.required ? " (required)" : ""}${spec.enum ? `: ${spec.enum.join(" | ")}` : ""}`)
    .join("\n");
  const transitions = formatTransitions(schema.transitions);
  const invariants = BUILTIN_TYPE_INVARIANTS[name] || [];
  const rulesText = formatApplicableRules(name, config?.rules);

  const blocks = [
    `---`,
    `name: aurelius-${name}`,
    `description: Create, update, or validate a ${name} (${schema.label || name}) page in an Aurelius documentation site.`,
    `---`,
    ``,
    `# ${schema.label || name}`,
    ``,
    `Scaffold a new page matching the declared schema with \`aurelius new ${name} <id> --site <dir> --title "<Title>"\`. Inspect live schema/rules anytime with \`aurelius schema --site <dir> --json\` (or MCP \`aurelius_schema\`).`,
    ``,
    `## Fields`,
    ``,
    fields || `- status: ${statusEnum}`,
  ];

  if (transitions) {
    blocks.push(``, `## Status transitions`, ``, transitions);
  }

  blocks.push(``, `## Expected sections`, ``, sections || "## Overview");

  if (invariants.length) {
    blocks.push(``, `## Invariants`, ``, ...invariants.map((line) => `- ${line}`));
  }

  if (rulesText) {
    blocks.push(``, `## Site rules`, ``, rulesText);
  }

  blocks.push(
    ``,
    `## Validation`,
    ``,
    `Run \`aurelius check --site <dir> --json\` (or \`--strict\` to fail on warnings) after editing. Common issues for typed pages: \`type-missing-field\`, \`type-invalid-value\`, \`type-missing-section\`, \`unfilled-template\`.`,
  );

  return stampSkill(blocks.join("\n"));
}

function renderParitySkill(config) {
  const i18n = config?.i18n;
  const hasI18n = Boolean(i18n && Array.isArray(i18n.locales) && i18n.locales.length > 0);
  const locales = hasI18n ? i18n.locales.join(", ") : "not configured yet";
  const defaultLocale = hasI18n ? i18n.defaultLocale : null;
  const glossaryKeys = Object.keys(config?.glossary || {});

  const lines = [
    `---`,
    `name: aurelius-parity`,
    `description: Review and synchronize out-of-date translations flagged by Aurelius parity checks (${hasI18n ? locales : "i18n"}).`,
    `---`,
    ``,
    `# Translation parity`,
    ``,
    hasI18n
      ? `Site locales: ${locales} (default: \`${defaultLocale}\`). Mirror files under \`content/<locale>/\` with the same document \`id\` and identical explicit heading anchors (\`## Heading {#stable-id}\`).`
      : `This site does not declare \`i18n\` in \`site.config.json\` yet. Once enabled, mirror documents under \`content/<locale>/\` with matching \`id\` and \`{#anchor}\` IDs.`,
    ``,
    `## Diagnostic codes`,
    ``,
    `Run \`aurelius check --site <dir> --json\` (or MCP \`aurelius_check\`) to inspect:`,
    `- \`i18n-missing-translation\` — page missing in a secondary locale (falls back to default locale at build time; use \`i18n: source-only\` when intentional).`,
    `- \`i18n-stale-section\` — source section changed since last sync in \`.aurelius/i18n-lock.json\`.`,
    `- \`i18n-heading-id-mismatch\` — heading anchors \`{#id}\` differ between locales.`,
    `- \`i18n-draft-translation\` — never set \`draft: true\` on a translation.`,
    `- \`i18n-orphan-translation\` — translated page has no matching source document.`,
    ``,
    `## Commands`,
    ``,
    `- \`aurelius i18n sync --site <dir> --doc <id> --locale <locale> [--section <sec>]\` after updating a translation.`,
    `- \`aurelius i18n ack --site <dir> --doc <id> [--section <sec>]\` to absorb typo or formatting edits in the source without re-translating.`,
  ];

  if (glossaryKeys.length) {
    lines.push(
      ``,
      `## Glossary terms`,
      ``,
      `Keep terminology aligned with \`site.config.json\` glossary entries: ${glossaryKeys.slice(0, 12).map((k) => `\`${k}\``).join(", ")}.`,
    );
  }

  return stampSkill(lines.join("\n"));
}

export function generateSkills(config = {}) {
  const resolved = resolvePageTypes(config);
  const decision = resolved.decision || BUILTIN_PAGE_TYPES.decision;
  const question = resolved.question || BUILTIN_PAGE_TYPES.question;
  const proposal = resolved.proposal || BUILTIN_PAGE_TYPES.proposal;

  return {
    "aurelius-decision": renderTypeSkill("decision", decision, config),
    "aurelius-question": renderTypeSkill("question", question, config),
    "aurelius-proposal": renderTypeSkill("proposal", proposal, config),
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
