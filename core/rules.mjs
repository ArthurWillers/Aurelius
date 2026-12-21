import { createValidationIssue } from "./validation.mjs";

export const RULE_OPERATORS = Object.freeze([
  "eq",
  "neq",
  "in",
  "contains",
  "exists",
  "before",
  "after",
  "count_gte",
  "count_lte",
]);

const OPERATOR_SET = new Set(RULE_OPERATORS);

export function validateRulesConfig(rules) {
  if (!Array.isArray(rules)) {
    throw new Error("Invalid config: `rules` must be an array.");
  }
  for (const [index, rule] of rules.entries()) {
    const label = `rules[${index}]`;
    if (!rule || typeof rule !== "object" || Array.isArray(rule)) {
      throw new Error(`Invalid config: \`${label}\` must be an object.`);
    }
    if (typeof rule.id !== "string" || !rule.id.trim()) {
      throw new Error(`Invalid config: \`${label}.id\` must be a non-empty string.`);
    }
    if (rule.severity !== undefined && !["error", "warning", "off"].includes(rule.severity)) {
      throw new Error(`Invalid config: \`${label}.severity\` must be 'error', 'warning', or 'off'.`);
    }
    if (!rule.when || typeof rule.when !== "object" || Array.isArray(rule.when)) {
      throw new Error(`Invalid config: \`${label}.when\` must be a condition object.`);
    }
    const { field, op } = rule.when;
    if (typeof field !== "string" || !field.trim()) {
      throw new Error(`Invalid config: \`${label}.when.field\` must be a non-empty string.`);
    }
    if (!OPERATOR_SET.has(op)) {
      throw new Error(
        `Invalid config: unknown operator "${op}" in \`${label}.when.op\`. Allowed: ${RULE_OPERATORS.join(", ")}.`,
      );
    }
  }
  return rules;
}

export function matchesCondition(doc, condition) {
  const fm = doc.frontmatter || {};
  const raw = doc[condition.field] !== undefined ? doc[condition.field] : fm[condition.field];
  const expected = condition.value;

  switch (condition.op) {
    case "eq":
      return String(raw ?? "") === String(expected ?? "");
    case "neq":
      return String(raw ?? "") !== String(expected ?? "");
    case "in":
      return Array.isArray(expected) && expected.map(String).includes(String(raw ?? ""));
    case "contains":
      if (Array.isArray(raw)) return raw.map(String).includes(String(expected));
      return String(raw ?? "").includes(String(expected ?? ""));
    case "exists": {
      const present = raw !== undefined && raw !== null && raw !== "" && (!Array.isArray(raw) || raw.length > 0);
      return expected === false ? !present : present;
    }
    case "before":
      return Boolean(raw && expected && Date.parse(String(raw)) < Date.parse(String(expected)));
    case "after":
      return Boolean(raw && expected && Date.parse(String(raw)) > Date.parse(String(expected)));
    case "count_gte":
      return Array.isArray(raw) ? raw.length >= Number(expected) : String(raw ?? "").length >= Number(expected);
    case "count_lte":
      return Array.isArray(raw) ? raw.length <= Number(expected) : String(raw ?? "").length <= Number(expected);
    default:
      return false;
  }
}

export function evaluateDeclarativeRules(rules, documents) {
  const issues = [];
  if (!Array.isArray(rules) || !rules.length) return issues;
  for (const rule of rules) {
    if (rule.severity === "off") continue;
    for (const doc of documents) {
      if (rule.targetType && doc.type !== rule.targetType) continue;
      if (matchesCondition(doc, rule.when)) {
        issues.push(
          createValidationIssue({
            code: "rule-" + rule.id,
            severity: rule.severity || "warning",
            file: doc.sourcePath,
            line: 1,
            locale: doc.locale || null,
            message: rule.message || `Rule "${rule.id}" triggered on "${doc.id}".`,
            expected: rule.expected || null,
            suggestion: rule.suggestion || null,
          }),
        );
      }
    }
  }
  return issues;
}
