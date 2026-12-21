import { createValidationIssue } from "./validation.mjs";

export const BUILTIN_PAGE_TYPES = Object.freeze({
  decision: {
    label: "Decision (ADR)",
    fields: {
      status: { required: true, enum: ["proposed", "accepted", "deprecated", "superseded"] },
      date: { required: false, type: "string" },
      supersedes: { required: false, type: "string" },
      superseded_by: { required: false, type: "string" },
    },
    transitions: {
      proposed: ["accepted", "deprecated"],
      accepted: ["deprecated", "superseded"],
      deprecated: [],
      superseded: [],
    },
    sections: ["Context", "Decision", "Consequences"],
  },
  question: {
    label: "Question",
    fields: {
      status: { required: true, enum: ["open", "blocked", "closed"] },
      blocks: { required: false, type: "string" },
      closes_when: { required: false, type: "string" },
      closed_by: { required: false, type: "string" },
    },
    transitions: {
      open: ["blocked", "closed"],
      blocked: ["open", "closed"],
      closed: [],
    },
    sections: ["Question", "Options", "Resolution"],
  },
  proposal: {
    label: "Proposal (RFC/Pitch)",
    fields: {
      status: { required: true, enum: ["draft", "review", "approved", "rejected"] },
      appetite: { required: false, type: "string" },
    },
    transitions: {
      draft: ["review", "rejected"],
      review: ["approved", "rejected", "draft"],
      approved: [],
      rejected: [],
    },
    sections: ["Motivation", "Drawbacks", "Alternatives", "No-gos"],
  },
});

export function resolvePageTypes(config) {
  if (!config?.types || typeof config.types !== "object") return {};
  const resolved = {};
  for (const [name, def] of Object.entries(config.types)) {
    const base = BUILTIN_PAGE_TYPES[name] || { label: name, fields: {}, transitions: {}, sections: [] };
    if (def === true) {
      resolved[name] = { ...base, fields: { ...base.fields }, sections: [...base.sections] };
      continue;
    }
    if (!def || typeof def !== "object") continue;
    resolved[name] = {
      label: def.label || base.label,
      fields: { ...base.fields, ...(def.fields || {}) },
      transitions: def.transitions || base.transitions,
      sections: Array.isArray(def.sections) ? [...def.sections] : [...base.sections],
    };
  }
  return resolved;
}

export function validateDocumentsAgainstTypes(documents, pageTypes) {
  const issues = [];
  if (!pageTypes || !Object.keys(pageTypes).length) return issues;

  const docById = new Map(documents.map((doc) => [doc.id, doc]));

  for (const doc of documents) {
    const schema = pageTypes[doc.type];
    if (!schema) continue;
    const fm = doc.frontmatter || doc;

    // Unfilled template TODO comments
    if (/<!--\s*TODO:/i.test(doc.body || "")) {
      issues.push(
        createValidationIssue({
          code: "unfilled-template",
          severity: "warning",
          file: doc.sourcePath,
          line: 1,
          locale: doc.locale || null,
          message: `Document "${doc.id}" still contains unfilled <!-- TODO: ... --> template prompts.`,
          expected: "All template TODO comments removed once filled.",
          suggestion: `Replace or remove the <!-- TODO: ... --> comments in ${doc.sourcePath}.`,
        }),
      );
    }

    for (const [field, spec] of Object.entries(schema.fields || {})) {
      const value = fm[field] ?? doc[field];
      const empty = value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);
      if (spec.required && empty) {
        issues.push(
          createValidationIssue({
            code: "type-missing-field",
            severity: "error",
            file: doc.sourcePath,
            line: 1,
            locale: doc.locale || null,
            message: `Document "${doc.id}" (type "${doc.type}") is missing required field "${field}".`,
            expected: `Non-empty "${field}" field.`,
            suggestion: `Add "${field}: <value>" to frontmatter.`,
          }),
        );
        continue;
      }
      if (!empty && Array.isArray(spec.enum) && !spec.enum.includes(String(value))) {
        issues.push(
          createValidationIssue({
            code: "type-invalid-value",
            severity: "error",
            file: doc.sourcePath,
            line: 1,
            locale: doc.locale || null,
            message: `Field "${field}" in "${doc.id}" has value "${value}" outside allowed set.`,
            expected: `One of: ${spec.enum.join(", ")}.`,
            suggestion: `Update "${field}" to a valid value for type "${doc.type}".`,
          }),
        );
      }
    }

    // Expected sections check
    const sectionTitles = new Set(
      (doc.sections || []).map((section) => String(section.title || "").toLowerCase()),
    );
    for (const expectedSection of schema.sections || []) {
      if (!sectionTitles.has(String(expectedSection).toLowerCase())) {
        issues.push(
          createValidationIssue({
            code: "type-missing-section",
            severity: "warning",
            file: doc.sourcePath,
            line: 1,
            locale: doc.locale || null,
            message: `Document "${doc.id}" (type "${doc.type}") is missing expected section "## ${expectedSection}".`,
            expected: `Section heading "## ${expectedSection}".`,
            suggestion: `Add "## ${expectedSection}" to ${doc.sourcePath}.`,
          }),
        );
      }
    }

    // Built-in semantic invariants
    if (doc.type === "decision" && String(doc.status) === "superseded") {
      const targetId = fm.superseded_by;
      if (!targetId || !docById.has(targetId)) {
        issues.push(
          createValidationIssue({
            code: "decision-missing-supersession",
            severity: "error",
            file: doc.sourcePath,
            line: 1,
            locale: doc.locale || null,
            message: `Superseded decision "${doc.id}" must reference an existing document in "superseded_by".`,
            expected: "Valid document ID in frontmatter superseded_by.",
            suggestion: `Set "superseded_by: <new-adr-id>" in ${doc.sourcePath}.`,
          }),
        );
      }
    }

    if (doc.type === "question" && String(doc.status) === "closed") {
      const targetId = fm.closed_by;
      if (!targetId || !docById.has(targetId)) {
        issues.push(
          createValidationIssue({
            code: "question-missing-resolution",
            severity: "error",
            file: doc.sourcePath,
            line: 1,
            locale: doc.locale || null,
            message: `Closed question "${doc.id}" must reference an existing decision/document in "closed_by".`,
            expected: "Valid document ID in frontmatter closed_by.",
            suggestion: `Set "closed_by: <decision-id>" in ${doc.sourcePath}.`,
          }),
        );
      }
    }
  }

  return issues;
}

export function scaffoldPageFromSchema({ typeName, id, title, pageTypes = {} }) {
  const schema = pageTypes[typeName] || BUILTIN_PAGE_TYPES[typeName];
  if (!schema) {
    throw new Error(`Unknown page type "${typeName}". Declare it in site.config.json under "types".`);
  }
  const initialStatus = schema.fields?.status?.enum?.[0] || "draft";
  const fmLines = [
    "---",
    `id: ${id}`,
    `title: ${title || id}`,
    `description: <!-- TODO: short one-line summary -->`,
    `type: ${typeName}`,
    `status: ${initialStatus}`,
    "visibility: public",
  ];
  for (const field of Object.keys(schema.fields || {})) {
    if (field === "status") continue;
    fmLines.push(`${field}:`);
  }
  fmLines.push("tags:", "related:", "source_refs:", "---", "");
  for (const section of schema.sections || ["Overview"]) {
    fmLines.push(`## ${section}`, "", `<!-- TODO: fill ${section.toLowerCase()} -->`, "");
  }
  return fmLines.join("\n");
}
