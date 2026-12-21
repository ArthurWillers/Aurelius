import { pathBounds } from "./diagrams/svg-path.mjs";
import { access } from "node:fs/promises";
import path from "node:path";
import { documentUsesDiagram, markdownWithoutFencedCode, safeAssetPath } from "./content.mjs";
import { nativeDiagramKinds, supportedDiagramKinds } from "./diagrams/registry.mjs";
import { navigationItemIds } from "./config.mjs";
import { slugify } from "./shared.mjs";
import { resolvePageTypes, validateDocumentsAgainstTypes } from "./schema-types.mjs";
import { evaluateDeclarativeRules } from "./rules.mjs";

function plainObject(value) { return Boolean(value) && typeof value === "object" && !Array.isArray(value); }

function lineOf(text, pattern) {
  if (!text) return null;
  const lines = String(text).split(/\r?\n/);
  const matcher = pattern instanceof RegExp
    ? (line) => pattern.test(line)
    : (line) => line.includes(pattern);
  const index = lines.findIndex(matcher);
  return index >= 0 ? index + 1 : null;
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function frontmatterFieldLine(raw, field, value) {
  if (!raw) return null;
  if (value !== undefined && value !== null) {
    const exact = lineOf(raw, new RegExp("^" + escapeRegExp(field) + "\\s*:.*" + escapeRegExp(value)));
    if (exact !== null) return exact;
  }
  return lineOf(raw, new RegExp("^" + escapeRegExp(field) + "\\s*:"));
}

function fileExists(file) {
  return access(file).then(() => true, () => false);
}

export function createValidationIssue({ code, severity = "error", file = null, line = null, locale = null, message, expected = null, suggestion = null }) {
  return { code, severity, file, line, ...(locale ? { locale } : {}), message, expected, suggestion };
}

export function applyIssueSeverities(issues, config = null, { strict = false } = {}) {
  const overrides = config?.check?.severity || {};
  const result = [];
  for (const issue of issues) {
    const override = overrides[issue.code];
    if (override === "off") continue;
    let severity = override || issue.severity || "error";
    if (strict && severity === "warning") severity = "error";
    result.push({ ...issue, severity });
  }
  return result;
}

export function findBacklinks({ documents, targetId }) {
  const referencedBy = [];
  const docLinkPattern = new RegExp("\\]\\(doc:" + escapeRegExp(targetId) + "(?:#[^)]*)?\\)", "g");
  for (const document of documents) {
    if (document.id === targetId) continue;
    if ((document.related || []).includes(targetId)) {
      referencedBy.push({
        id: document.id,
        title: document.title,
        sourcePath: document.sourcePath,
        kind: "related",
      });
    }
    const prose = markdownWithoutFencedCode(document.body);
    if (docLinkPattern.test(prose)) {
      docLinkPattern.lastIndex = 0;
      referencedBy.push({
        id: document.id,
        title: document.title,
        sourcePath: document.sourcePath,
        kind: "link",
      });
    }
  }
  return { targetId, referencedBy };
}

function createReporter(collect) {
  const issues = [];
  const report = (issue) => {
    const normalized = createValidationIssue(issue);
    if (!collect) throw new Error(normalized.message);
    issues.push(normalized);
  };
  return { issues, report };
}

function layoutPoint(value, label, diagram, canvas, report) {
  if (!plainObject(value) || !Number.isFinite(value.x) || !Number.isFinite(value.y)) {
    report({
      code: "invalid-diagram-layout",
      file: diagram.sourcePath,
      line: null,
      message: label + " must declare numeric x and y in " + diagram.sourcePath,
      expected: "Object with numeric x and y properties.",
      suggestion: "Set numeric x and y values within the canvas bounds.",
    });
    return;
  }
  if (value.x < 0 || value.x > canvas.width || value.y < 0 || value.y > canvas.height) {
    report({
      code: "invalid-diagram-layout",
      file: diagram.sourcePath,
      line: null,
      message: label + " must fit inside the canvas in " + diagram.sourcePath,
      expected: "0 <= x <= " + canvas.width + " and 0 <= y <= " + canvas.height + ".",
      suggestion: "Adjust the coordinates to fit within " + canvas.width + "x" + canvas.height + ".",
    });
  }
}

function validateERLayout(diagram, report) {
  if (diagram.layout === undefined) return;
  if (!plainObject(diagram.layout)) {
    report({
      code: "invalid-diagram-layout",
      file: diagram.sourcePath,
      message: "layout must be an object in " + diagram.sourcePath,
      expected: "JSON object for layout.",
    });
    return;
  }
  if (!new Set(["er", "db-schema"]).has(diagram.kind) || !diagram._mermaid) {
    report({
      code: "invalid-diagram-layout",
      file: diagram.sourcePath,
      message: "layout is only supported for Mermaid er and db-schema diagrams: " + diagram.sourcePath,
      expected: "Mermaid diagram with kind 'er' or 'db-schema'.",
    });
    return;
  }
  const canvas = diagram.layout.canvas || { width: Number(diagram.presentation?.width) || 1200, height: Number(diagram.presentation?.height) || 760 };
  if (!plainObject(canvas) || !Number.isFinite(canvas.width) || !Number.isFinite(canvas.height) || canvas.width < 640 || canvas.width > 3200 || canvas.height < 280 || canvas.height > 2000) {
    report({
      code: "invalid-diagram-layout",
      file: diagram.sourcePath,
      message: "layout.canvas must have width 640–3200 and height 280–2000 in " + diagram.sourcePath,
      expected: "width between 640 and 3200, height between 280 and 2000.",
    });
    return;
  }
  if (diagram.layout.entities !== undefined) {
    if (!plainObject(diagram.layout.entities)) {
      report({
        code: "invalid-diagram-layout",
        file: diagram.sourcePath,
        message: "layout.entities must be an object in " + diagram.sourcePath,
        expected: "Object mapping entity IDs to positions.",
      });
    } else {
      for (const [id, entity] of Object.entries(diagram.layout.entities)) {
        layoutPoint(entity, "layout.entities." + id, diagram, canvas, report);
        if (entity && entity.width !== undefined && (!Number.isFinite(entity.width) || entity.width < 160 || entity.width > 640)) {
          report({
            code: "invalid-diagram-layout",
            file: diagram.sourcePath,
            message: "layout.entities." + id + ".width must be between 160–640 in " + diagram.sourcePath,
            expected: "Number between 160 and 640.",
          });
        }
      }
    }
  }
  if (diagram.layout.relationships === undefined) return;
  if (!Array.isArray(diagram.layout.relationships)) {
    report({
      code: "invalid-diagram-layout",
      file: diagram.sourcePath,
      message: "layout.relationships must be an array in " + diagram.sourcePath,
      expected: "Array in layout.relationships.",
    });
    return;
  }
  const relationships = diagram.declarativeAnalysis?.relationships || [];
  for (const [index, relationship] of diagram.layout.relationships.entries()) {
    const label = "layout.relationships[" + index + "]";
    if (!plainObject(relationship) || typeof relationship.from !== "string" || typeof relationship.to !== "string") {
      report({
        code: "invalid-diagram-layout",
        file: diagram.sourcePath,
        message: label + " must declare from and to in " + diagram.sourcePath,
        expected: "Object with string from and to properties.",
      });
      continue;
    }
    if (!relationships.some((item) => item.from === relationship.from && item.to === relationship.to && (relationship.label === undefined || item.label === relationship.label))) {
      report({
        code: "invalid-diagram-layout",
        file: diagram.sourcePath,
        message: label + " does not match a Mermaid relationship in " + diagram.sourcePath,
        expected: "Relationship declared in the Mermaid source with the same from, to, and label.",
      });
    }
    for (const visibility of ["showLabel", "showCardinality"]) {
      if (relationship[visibility] !== undefined && typeof relationship[visibility] !== "boolean") {
        report({
          code: "invalid-diagram-layout",
          file: diagram.sourcePath,
          message: label + "." + visibility + " must be a boolean in " + diagram.sourcePath,
          expected: "true or false.",
        });
      }
    }
    for (const portName of ["fromPort", "toPort"]) {
      const port = relationship[portName];
      if (port === undefined) continue;
      if (!plainObject(port) || (port.side !== undefined && !["left", "right", "top", "bottom"].includes(port.side)) || (port.field !== undefined && typeof port.field !== "string") || (port.offset !== undefined && (!Number.isFinite(port.offset) || port.offset < 0 || port.offset > 1)) || (port.fieldOffset !== undefined && (!Number.isFinite(port.fieldOffset) || port.fieldOffset < -8 || port.fieldOffset > 8))) {
        report({
          code: "invalid-diagram-layout",
          file: diagram.sourcePath,
          message: label + "." + portName + " is invalid in " + diagram.sourcePath,
          expected: "Object with valid side (left/right/top/bottom), field (string), offset (0–1), and fieldOffset (-8–8).",
        });
      }
    }
    if (relationship.waypoints !== undefined) {
      if (!Array.isArray(relationship.waypoints) || relationship.waypoints.length > 20) {
        report({
          code: "invalid-diagram-layout",
          file: diagram.sourcePath,
          message: label + ".waypoints accepts up to 20 points in " + diagram.sourcePath,
          expected: "Array with at most 20 { x, y } points.",
        });
      } else {
        relationship.waypoints.forEach((point, pointIndex) => layoutPoint(point, label + ".waypoints[" + pointIndex + "]", diagram, canvas, report));
      }
    }
    if (relationship.labelPlacement !== undefined) layoutPoint(relationship.labelPlacement, label + ".labelPlacement", diagram, canvas, report);
    if (relationship.cardinalityPlacement !== undefined) {
      if (!plainObject(relationship.cardinalityPlacement)) {
        report({
          code: "invalid-diagram-layout",
          file: diagram.sourcePath,
          message: label + ".cardinalityPlacement must be an object in " + diagram.sourcePath,
          expected: "Object with from and/or to.",
        });
      } else {
        for (const endpoint of ["from", "to"]) {
          if (relationship.cardinalityPlacement[endpoint] !== undefined) {
            layoutPoint(relationship.cardinalityPlacement[endpoint], label + ".cardinalityPlacement." + endpoint, diagram, canvas, report);
          }
        }
      }
    }
    if (relationship.bridges !== undefined) {
      if (!Array.isArray(relationship.bridges)) {
        report({
          code: "invalid-diagram-layout",
          file: diagram.sourcePath,
          message: label + ".bridges must be an array in " + diagram.sourcePath,
          expected: "Array of points with horizontal or vertical orientation.",
        });
      } else {
        relationship.bridges.forEach((bridge, bridgeIndex) => {
          layoutPoint(bridge, label + ".bridges[" + bridgeIndex + "]", diagram, canvas, report);
          if (!plainObject(bridge) || !["horizontal", "vertical"].includes(bridge.orientation)) {
            report({
              code: "invalid-diagram-layout",
              file: diagram.sourcePath,
              message: label + ".bridges[" + bridgeIndex + "].orientation must be horizontal or vertical in " + diagram.sourcePath,
              expected: "'horizontal' or 'vertical'.",
            });
          }
        });
      }
    }
  }
}

function validateStateLayout(diagram, report) {
  if (diagram.layout === undefined) return;
  if (!plainObject(diagram.layout) || diagram.kind !== "state" || !diagram._mermaid) {
    report({
      code: "invalid-diagram-layout",
      file: diagram.sourcePath,
      message: "layout is only supported for Mermaid state, er, and db-schema diagrams: " + diagram.sourcePath,
      expected: "Mermaid diagram with kind 'state', 'er', or 'db-schema'.",
    });
    return;
  }
  const canvas = diagram.layout.canvas || { width: Number(diagram.presentation?.width) || 1200, height: Number(diagram.presentation?.height) || 760 };
  if (!plainObject(canvas) || !Number.isFinite(canvas.width) || !Number.isFinite(canvas.height) || canvas.width < 640 || canvas.width > 3200 || canvas.height < 280 || canvas.height > 2000) {
    report({
      code: "invalid-diagram-layout",
      file: diagram.sourcePath,
      message: "layout.canvas must have width 640–3200 and height 280–2000 in " + diagram.sourcePath,
      expected: "width between 640 and 3200, height between 280 and 2000.",
    });
    return;
  }
  const states = new Set(), transitions = [];
  for (const line of diagram._mermaid.split(/\r?\n/)) {
    const match = line.match(/^\s*([^:\s]+)\s*-->\s*([^:\s]+)(?:\s*:\s*(.+))?/);
    if (!match) continue;
    for (const id of [match[1], match[2]]) if (id !== "[*]") states.add(id);
    transitions.push({ from: match[1], to: match[2], label: (match[3] || "").trim() });
  }
  if (diagram.layout.states !== undefined) {
    if (!plainObject(diagram.layout.states)) {
      report({
        code: "invalid-diagram-layout",
        file: diagram.sourcePath,
        message: "layout.states must be an object in " + diagram.sourcePath,
        expected: "Object mapping state IDs to positions.",
      });
    } else {
      for (const [id, state] of Object.entries(diagram.layout.states)) {
        if (!states.has(id)) {
          report({
            code: "invalid-diagram-layout",
            file: diagram.sourcePath,
            message: "layout.states." + id + " does not match a Mermaid state in " + diagram.sourcePath,
            expected: "State ID present in the Mermaid source.",
          });
        }
        layoutPoint(state, "layout.states." + id, diagram, canvas, report);
        if (state && state.width !== undefined && (!Number.isFinite(state.width) || state.width < 120 || state.width > 480)) {
          report({
            code: "invalid-diagram-layout",
            file: diagram.sourcePath,
            message: "layout.states." + id + ".width must be between 120–480 in " + diagram.sourcePath,
            expected: "Number between 120 and 480.",
          });
        }
        if (state && state.height !== undefined && (!Number.isFinite(state.height) || state.height < 48 || state.height > 160)) {
          report({
            code: "invalid-diagram-layout",
            file: diagram.sourcePath,
            message: "layout.states." + id + ".height must be between 48–160 in " + diagram.sourcePath,
            expected: "Number between 48 and 160.",
          });
        }
      }
    }
  }
  if (diagram.layout.transitions === undefined) return;
  if (!Array.isArray(diagram.layout.transitions)) {
    report({
      code: "invalid-diagram-layout",
      file: diagram.sourcePath,
      message: "layout.transitions must be an array in " + diagram.sourcePath,
      expected: "Array in layout.transitions.",
    });
    return;
  }
  for (const [index, transition] of diagram.layout.transitions.entries()) {
    const label = "layout.transitions[" + index + "]";
    if (!plainObject(transition) || typeof transition.from !== "string" || typeof transition.to !== "string") {
      report({
        code: "invalid-diagram-layout",
        file: diagram.sourcePath,
        message: label + " must declare from and to in " + diagram.sourcePath,
        expected: "Object with string from and to properties.",
      });
      continue;
    }
    if (!transitions.some((item) => item.from === transition.from && item.to === transition.to && (transition.label === undefined || item.label === transition.label))) {
      report({
        code: "invalid-diagram-layout",
        file: diagram.sourcePath,
        message: label + " does not match a Mermaid transition in " + diagram.sourcePath,
        expected: "Transition declared in the Mermaid source with the same from, to, and label.",
      });
    }
    for (const side of ["fromSide", "toSide"]) {
      if (transition[side] !== undefined && !["left", "right", "top", "bottom"].includes(transition[side])) {
        report({
          code: "invalid-diagram-layout",
          file: diagram.sourcePath,
          message: label + "." + side + " is invalid in " + diagram.sourcePath,
          expected: "'left', 'right', 'top', or 'bottom'.",
        });
      }
    }
    if (transition.waypoints !== undefined) {
      if (!Array.isArray(transition.waypoints) || transition.waypoints.length > 20) {
        report({
          code: "invalid-diagram-layout",
          file: diagram.sourcePath,
          message: label + ".waypoints accepts up to 20 points in " + diagram.sourcePath,
          expected: "Array with at most 20 { x, y } points.",
        });
      } else {
        transition.waypoints.forEach((point, pointIndex) => layoutPoint(point, label + ".waypoints[" + pointIndex + "]", diagram, canvas, report));
      }
    }
    if (transition.labelPlacement !== undefined) layoutPoint(transition.labelPlacement, label + ".labelPlacement", diagram, canvas, report);
  }
}

export async function validate(documents, diagrams, config, siteRoot, { collect = false } = {}) {
  const { issues, report } = createReporter(collect);
  const documentIds = new Set();
  const diagramIds = new Set();
  if (!documents.length) {
    report({
      code: "empty-content",
      file: "content",
      message: "No Markdown documents found.",
      expected: "At least one .md file in content/ with id 'home'.",
      suggestion: "Create content/home.md with valid frontmatter.",
    });
    return issues;
  }

  for (const document of documents) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(document.id)) {
      report({
        code: "invalid-document-id",
        file: document.sourcePath,
        line: frontmatterFieldLine(document.raw, "id", document.id),
        message: "Invalid document ID in " + document.sourcePath + ": use lowercase letters, numbers, and hyphens.",
        expected: "Kebab-case identifier (/^[a-z0-9]+(?:-[a-z0-9]+)*$/).",
        suggestion: "Replace the id with '" + slugify(document.id) + "'.",
      });
    }
    if (documentIds.has(document.id)) {
      report({
        code: "duplicate-document-id",
        file: document.sourcePath,
        line: frontmatterFieldLine(document.raw, "id", document.id),
        message: "Duplicate document ID: " + document.id,
        expected: "Unique ID across all documents in content/.",
        suggestion: "Set a unique id in " + document.sourcePath + ".",
      });
    }
    documentIds.add(document.id);
    for (const reference of document.sourceRefs) {
      if (/^https?:\/\//i.test(reference)) continue;
      if (!(await fileExists(path.resolve(siteRoot, reference)))) {
        report({
          code: "missing-source-ref",
          file: document.sourcePath,
          line: frontmatterFieldLine(document.raw, "source_refs", reference),
          message: "Missing source reference in " + document.id + ": " + reference,
          expected: "Existing file relative to the site root or an HTTP(S) URL.",
          suggestion: "Fix the path or add the file " + reference + ".",
        });
      }
    }
    for (const match of document.body.matchAll(/(?:\]\(|src=["'])asset:([^\s)"']+)/gi)) {
      let assetPath;
      try {
        assetPath = safeAssetPath(match[1]);
      } catch {
        report({
          code: "invalid-asset-path",
          file: document.sourcePath,
          line: lineOf(document.raw, "asset:" + match[1]),
          message: "Invalid asset path: asset:" + match[1],
          expected: "Safe relative path inside assets/.",
        });
        continue;
      }
      if (!(await fileExists(path.join(siteRoot, "assets", assetPath)))) {
        report({
          code: "missing-asset",
          file: document.sourcePath,
          line: lineOf(document.raw, "asset:" + match[1]),
          message: "Missing asset in " + document.id + ": " + assetPath,
          expected: "Existing file at assets/" + assetPath + ".",
          suggestion: "Add assets/" + assetPath + " or update the reference.",
        });
      }
    }
  }

  if (!documentIds.has("home")) {
    report({
      code: "missing-home",
      file: "content",
      message: 'Missing home document: create a document with id "home".',
      expected: "A Markdown document with id: home.",
      suggestion: "Create content/home.md with id: home in frontmatter.",
    });
  }

  if (!config.navigation || !Array.isArray(config.navigation.primary) || !Array.isArray(config.navigation.sections)) {
    report({
      code: "invalid-navigation",
      file: "site.config.json",
      message: "navigation must define primary and sections in site.config.json.",
      expected: "navigation object with primary and sections arrays.",
    });
  }
  if (config.repository != null) {
    if (typeof config.repository !== "object" || typeof config.repository.url !== "string") {
      report({
        code: "invalid-repository",
        file: "site.config.json",
        message: "repository must define a URL when declared.",
        expected: "repository object with an HTTP/HTTPS url string.",
      });
    } else {
      try {
        const url = new URL(config.repository.url);
        if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("protocol");
      } catch {
        report({
          code: "invalid-repository",
          file: "site.config.json",
          message: "repository.url must be a valid HTTP(S) URL.",
          expected: "URL starting with https:// or http://.",
        });
      }
    }
  }
  const validateNavigationItems = (items, location) => {
    if (!Array.isArray(items)) {
      report({
        code: "invalid-navigation",
        file: "site.config.json",
        message: location + " must define items as an array.",
        expected: "Array of document IDs or groups with label and items.",
      });
      return;
    }
    for (const item of items) {
      if (typeof item === "string") continue;
      if (!item || typeof item !== "object" || !item.label || !Array.isArray(item.items)) {
        report({
          code: "invalid-navigation",
          file: "site.config.json",
          message: location + " accepts document IDs or groups with label and items.",
          expected: "String (document ID) or { label, items } object.",
        });
        continue;
      }
      validateNavigationItems(item.items, "Navigation group " + item.label);
    }
  };
  if (config.navigation && Array.isArray(config.navigation.primary) && !config.navigation.primary.every((id) => typeof id === "string")) {
    report({
      code: "invalid-navigation",
      file: "site.config.json",
      message: "navigation.primary only accepts document IDs.",
      expected: "Array of strings with existing document IDs.",
    });
  }
  if (config.navigation && Array.isArray(config.navigation.sections)) {
    for (const section of config.navigation.sections) {
      if (!section.label) {
        report({
          code: "invalid-navigation",
          file: "site.config.json",
          message: "Each navigation section must have a label.",
          expected: "Section object with a non-empty label property.",
        });
      }
      validateNavigationItems(section.items, "Navigation section " + (section.label || "(unlabeled)"));
    }
  }
  if (config.navigation && Array.isArray(config.navigation.primary) && Array.isArray(config.navigation.sections)) {
    const navigationIds = [
      ...config.navigation.primary.filter((id) => typeof id === "string"),
      ...config.navigation.sections.flatMap((section) => Array.isArray(section.items) ? navigationItemIds(section.items) : []),
    ];
    for (const navigationId of navigationIds) {
      if (!documentIds.has(navigationId)) {
        report({
          code: "broken-navigation",
          file: "site.config.json",
          message: "Unknown navigation item: " + navigationId,
          expected: "Document ID present in content/.",
          suggestion: "Remove '" + navigationId + "' from navigation or create a document with id: " + navigationId + ".",
        });
      }
    }
  }

  for (const document of documents) {
    for (const related of document.related) {
      if (!documentIds.has(related)) {
        report({
          code: "broken-related",
          file: document.sourcePath,
          line: frontmatterFieldLine(document.raw, "related", related),
          message: "Unknown related document in " + document.id + ": " + related,
          expected: "Document ID present in content/.",
          suggestion: "Remove '" + related + "' from related or create a document with id: " + related + ".",
        });
      }
    }
    for (const match of document.body.matchAll(/\]\(doc:([a-z0-9-]+)(?:#[^)]+)?\)/gi)) {
      if (!documentIds.has(match[1])) {
        report({
          code: "broken-link",
          file: document.sourcePath,
          line: lineOf(document.raw, "doc:" + match[1]),
          message: "Unknown Aurelius link in " + document.id + ": " + match[1],
          expected: "Document ID present in content/.",
          suggestion: "Update doc:" + match[1] + " to a valid document ID.",
        });
      }
    }
    for (const match of document.body.matchAll(/\]\(doc:([a-z0-9-]+)#([^)\s]+)(?:\s+[^)]*)?\)/gi)) {
      const target = documents.find((item) => item.id === match[1]);
      const anchor = slugify(match[2]);
      if (target && !target.sections.some((section) => section.id === anchor)) {
        report({
          code: "broken-anchor",
          file: document.sourcePath,
          line: lineOf(document.raw, "doc:" + match[1] + "#" + match[2]),
          message: "Unknown anchor in " + document.id + ": " + match[1] + "#" + match[2],
          expected: target.sections.length
            ? "One of the sections in " + match[1] + ": " + target.sections.map((section) => section.id).join(", ") + "."
            : "An existing heading in document " + match[1] + ".",
        });
      }
    }
  }

  for (const diagram of diagrams) {
    const dFile = diagram.sourcePath;
    if (!diagram.id) {
      report({
        code: "invalid-diagram",
        file: dFile,
        message: "Missing diagram ID in " + dFile,
        expected: "Kebab-case id property.",
      });
      continue;
    }
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(diagram.id)) {
      report({
        code: "invalid-diagram",
        file: dFile,
        message: "Invalid diagram ID in " + dFile + ": use lowercase letters, numbers, and hyphens.",
        expected: "Kebab-case identifier.",
        suggestion: "Replace the id with '" + slugify(diagram.id) + "'.",
      });
    }
    if (!diagram.kind) {
      report({
        code: "invalid-diagram",
        file: dFile,
        message: "Missing kind in " + dFile,
        expected: "kind property set to a supported visual kind.",
      });
    }
    if (!diagram.title || !diagram.description) {
      report({
        code: "invalid-diagram",
        file: dFile,
        message: "Missing title or description in diagram " + dFile,
        expected: "Non-empty title and description properties.",
      });
    }
    for (const field of ["nodes", "edges", "groups", "zones", "sourceRefs"]) {
      if (!Array.isArray(diagram[field])) {
        report({
          code: "invalid-diagram",
          file: dFile,
          message: field + " must be an array in " + dFile,
          expected: "Array for " + field + ".",
        });
      }
    }
    if (diagram.summary !== undefined && typeof diagram.summary !== "string") {
      report({
        code: "invalid-diagram",
        file: dFile,
        message: "summary must be a string in " + dFile,
        expected: "String for summary.",
      });
    }
    if (diagram.interactive !== undefined && typeof diagram.interactive !== "boolean") {
      report({
        code: "invalid-diagram",
        file: dFile,
        message: "interactive must be a boolean in " + dFile,
        expected: "true or false.",
      });
    }
    if (diagram.presentation !== undefined) {
      if (!diagram.presentation || typeof diagram.presentation !== "object" || Array.isArray(diagram.presentation)) {
        report({
          code: "invalid-diagram",
          file: dFile,
          message: "presentation must be an object in " + dFile,
          expected: "Object with numeric width and height.",
        });
      } else {
        if (!Number.isFinite(diagram.presentation.width) || diagram.presentation.width < 640 || diagram.presentation.width > 2200 || !Number.isFinite(diagram.presentation.height) || diagram.presentation.height < 280 || diagram.presentation.height > 1600) {
          report({
            code: "invalid-diagram",
            file: dFile,
            message: "presentation.width must be 640–2200 and presentation.height must be 280–1600 in " + dFile,
            expected: "width 640–2200 and height 280–1600.",
          });
        }
        if (diagram.presentation.initialZoom !== undefined && (!Number.isFinite(diagram.presentation.initialZoom) || diagram.presentation.initialZoom < 0.5 || diagram.presentation.initialZoom > 4)) {
          report({
            code: "invalid-diagram",
            file: dFile,
            message: "presentation.initialZoom must be between 0.5–4 in " + dFile,
            expected: "Number between 0.5 and 4.",
          });
        }
        if (diagram.presentation.initialPosition !== undefined && !["center", "start"].includes(diagram.presentation.initialPosition)) {
          report({
            code: "invalid-diagram",
            file: dFile,
            message: "presentation.initialPosition must be center or start in " + dFile,
            expected: "'center' or 'start'.",
          });
        }
      }
    }
    if (diagram.kind && !supportedDiagramKinds.has(diagram.kind)) {
      report({
        code: "unsupported-diagram-kind",
        file: dFile,
        message: "Unsupported diagram kind in " + dFile + ": " + diagram.kind,
        expected: "One of: " + [...supportedDiagramKinds].sort().join(", ") + ".",
      });
    }
    if (diagramIds.has(diagram.id)) {
      report({
        code: "duplicate-diagram-id",
        file: dFile,
        message: "Duplicate diagram ID: " + diagram.id,
        expected: "Unique ID across all diagrams.",
      });
    }
    diagramIds.add(diagram.id);
    const authored = Boolean(diagram._html || diagram._svg);
    const declarative = Boolean(diagram._mermaid);
    if (diagram.kind && !nativeDiagramKinds.has(diagram.kind) && !authored && !declarative) {
      report({
        code: "invalid-diagram",
        file: dFile,
        message: "Kind " + diagram.kind + " requires declarative source, htmlSource, or svgSource in " + dFile,
        expected: "source (Mermaid), htmlSource, or svgSource field.",
      });
    }
    if (diagram.kind === "canvas" && (authored || declarative)) {
      report({
        code: "invalid-diagram",
        file: dFile,
        message: "Kind canvas only accepts semantic JSON source in " + dFile,
        expected: "nodes/edges/groups in JSON without source/htmlSource/svgSource.",
      });
    }
    if (diagram.kind === "custom" && !diagram._html) {
      report({
        code: "invalid-diagram",
        file: dFile,
        message: "Kind custom requires htmlSource in " + dFile,
        expected: "htmlSource property pointing to an .html file.",
      });
    }
    if (diagram._html && !diagram.presentation) {
      report({
        code: "invalid-diagram",
        file: dFile,
        message: "HTML artifact requires presentation.width (640–2200) and presentation.height (280–1600) in " + dFile,
        expected: "presentation object with width and height.",
      });
    }
    if (declarative && (!diagram.summary || diagram.summary.trim().length < 24)) {
      report({
        code: "invalid-diagram",
        file: dFile,
        message: "Declarative source requires a summary with at least 24 characters in " + dFile,
        expected: "summary string with at least 24 characters.",
      });
    }
    if (declarative && diagram.interactive) {
      report({
        code: "invalid-diagram",
        file: dFile,
        message: "Mermaid source does not allow interactive: true; executable interactions are blocked in " + dFile,
        expected: "interactive omitted or false.",
      });
    }
    if (diagram.data !== undefined && diagram.data !== null && typeof diagram.data !== "object") {
      report({
        code: "invalid-diagram",
        file: dFile,
        message: "data must be an object, array, or null in " + dFile,
        expected: "JSON object, array, or null.",
      });
    }
    if (diagram.kind === "state") validateStateLayout(diagram, report);
    else validateERLayout(diagram, report);
    for (const reference of diagram.sourceRefs || []) {
      if (/^https?:\/\//i.test(reference)) continue;
      if (!(await fileExists(path.resolve(siteRoot, reference)))) {
        report({
          code: "missing-source-ref",
          file: dFile,
          message: "Missing source reference in diagram " + diagram.id + ": " + reference,
          expected: "Existing file relative to the site root or an HTTP(S) URL.",
        });
      }
    }

    if (diagram._html || diagram._svg || diagram._mermaid) continue;
    const nodes = Array.isArray(diagram.nodes) ? diagram.nodes : [];
    const edges = Array.isArray(diagram.edges) ? diagram.edges : [];
    const groups = Array.isArray(diagram.groups) ? diagram.groups : [];
    const zones = Array.isArray(diagram.zones) ? diagram.zones : [];
    const nodeIds = new Set();
    const edgeIds = new Set();
    if (diagram.kind === "architecture" && nodes.length > 9) {
      report({ code: "invalid-diagram", file: dFile, message: "Architecture " + diagram.id + " exceeds 9 nodes: split overview and detail.", expected: "At most 9 nodes in architecture diagrams." });
    }
    if (diagram.kind === "architecture" && edges.length > 12) {
      report({ code: "invalid-diagram", file: dFile, message: "Architecture " + diagram.id + " exceeds 12 edges: split the diagram.", expected: "At most 12 edges in architecture diagrams." });
    }
    if (diagram.kind === "architecture" && zones.length > 3) {
      report({ code: "invalid-diagram", file: dFile, message: "Architecture " + diagram.id + " exceeds 3 zones: consider a swimlane.", expected: "At most 3 zones in architecture diagrams." });
    }
    for (const node of nodes) {
      if (!node.id || nodeIds.has(node.id)) {
        report({ code: "invalid-diagram", file: dFile, message: "Missing or duplicate node ID in " + diagram.id, expected: "Unique ID per node." });
      }
      nodeIds.add(node.id);
      if (!node.label && !node.title && !node.text) {
        report({ code: "invalid-diagram", file: dFile, message: "Node missing label in " + diagram.id + ": " + node.id, expected: "label, title, or text property." });
      }
      if (diagram.kind === "architecture" && !node.tag) {
        report({ code: "invalid-diagram", file: dFile, message: "Node missing tag in " + diagram.id + ": " + node.id, expected: "tag property." });
      }
    }
    for (const edge of edges) {
      if (diagram.kind === "architecture" && (!edge.id || edgeIds.has(edge.id))) {
        report({ code: "invalid-diagram", file: dFile, message: "Missing or duplicate edge ID in " + diagram.id, expected: "Unique ID per edge." });
      }
      if (diagram.kind === "architecture") edgeIds.add(edge.id);
      if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) {
        report({ code: "invalid-diagram", file: dFile, message: "Edge missing source or target in " + diagram.id + ": " + edge.id, expected: "from and to pointing to declared nodes." });
      }
      if (edge.path !== undefined) {
        try { pathBounds(edge.path); } catch (error) {
          report({ code: "invalid-diagram", file: dFile, message: "Invalid path in " + edge.id + ": " + error.message, expected: "Valid SVG path." });
        }
      }
      for (const side of ["fromSide", "toSide"]) {
        if (edge[side] !== undefined && !["left", "right", "top", "bottom"].includes(edge[side])) {
          report({ code: "invalid-diagram", file: dFile, message: "Invalid side in " + edge.id + ": " + side, expected: "'left', 'right', 'top', or 'bottom'." });
        }
      }
    }
    for (const node of nodes) {
      for (const property of ["x", "y", "width", "height"]) {
        if (!Number.isFinite(node[property]) || (["width", "height"].includes(property) && node[property] <= 0)) {
          report({ code: "invalid-diagram", file: dFile, message: "Invalid geometry on node " + node.id + ": " + property, expected: "Finite positive number for width/height." });
        }
        if (diagram.kind === "architecture" && Number.isFinite(node[property]) && node[property] % 4 !== 0) {
          report({ code: "invalid-diagram", file: dFile, message: "Geometry off the 4px grid on node " + node.id + ": " + property, expected: "Multiple of 4." });
        }
      }
    }
    for (let index = 0; diagram.kind === "architecture" && index < nodes.length; index += 1) {
      for (let otherIndex = index + 1; otherIndex < nodes.length; otherIndex += 1) {
        const left = nodes[index]; const right = nodes[otherIndex];
        const overlaps = left.x < right.x + right.width && left.x + left.width > right.x && left.y < right.y + right.height && left.y + left.height > right.y;
        if (overlaps) {
          report({ code: "invalid-diagram", file: dFile, message: "Overlapping nodes in " + diagram.id + ": " + left.id + " and " + right.id, expected: "Non-overlapping nodes." });
        }
      }
    }
    for (const group of groups) {
      for (const property of ["x", "y", "width", "height"]) {
        if (!Number.isFinite(group[property]) || (["width", "height"].includes(property) && group[property] <= 0)) {
          report({ code: "invalid-diagram", file: dFile, message: "Invalid group geometry in " + diagram.id + ": " + property, expected: "Finite positive number for width/height." });
        }
      }
    }
    for (const zone of diagram.kind === "architecture" ? zones : []) {
      for (const property of ["x", "y", "width", "height"]) {
        if (!Number.isFinite(zone[property]) || zone[property] % 4 !== 0 || (["width", "height"].includes(property) && zone[property] <= 0)) {
          report({ code: "invalid-diagram", file: dFile, message: "Zone off the 4px grid in " + diagram.id + ": " + property, expected: "Positive multiple of 4 for width/height." });
        }
      }
      if (!zone.label) {
        report({ code: "invalid-diagram", file: dFile, message: "Zone missing label in " + diagram.id, expected: "label property." });
      }
    }
  }

  for (const document of documents) {
    if (document.diagram && !diagramIds.has(document.diagram)) {
      report({
        code: "missing-diagram-ref",
        file: document.sourcePath,
        line: frontmatterFieldLine(document.raw, "diagram", document.diagram),
        message: "Unknown diagram in " + document.id + ": " + document.diagram,
        expected: "Diagram ID present in diagrams/.",
        suggestion: "Create diagrams/" + document.diagram + ".json or update the diagram field.",
      });
    }
    for (const token of markdownWithoutFencedCode(document.body).matchAll(/^\s*\{\{(diagram|canvas):([^}]+)\}\}\s*$/gm)) {
      const tokenId = token[2];
      const diagram = diagrams.find((item) => item.id === tokenId);
      if (!diagram) {
        report({
          code: "missing-diagram-token",
          file: document.sourcePath,
          line: lineOf(document.raw, "{{" + token[1] + ":" + tokenId + "}}"),
          message: "Token points to a missing diagram in " + document.id + ": " + tokenId,
          expected: "Diagram ID present in diagrams/.",
          suggestion: "Create diagrams/" + tokenId + ".json or fix the token.",
        });
        continue;
      }
      const compatible = token[1] === "canvas" ? diagram.kind === "canvas" : diagram.kind !== "canvas";
      if (!compatible) {
        const expectedToken = diagram.kind === "canvas" ? "canvas" : "diagram";
        report({
          code: "incompatible-diagram-token",
          file: document.sourcePath,
          line: lineOf(document.raw, "{{" + token[1] + ":" + tokenId + "}}"),
          message: "Token {{" + token[1] + ":...}} is incompatible with " + diagram.id + " (" + diagram.kind + ").",
          expected: "Token {{" + expectedToken + ":" + diagram.id + "}}.",
          suggestion: "Change it to {{" + expectedToken + ":" + diagram.id + "}}.",
        });
      }
    }
  }
  for (const diagram of diagrams) {
    if (!documents.some((document) => documentUsesDiagram(document, diagram.id))) {
      report({
        code: "orphan-diagram",
        file: diagram.sourcePath,
        message: "Diagram has no source page: " + diagram.id,
        expected: "At least one document referencing " + diagram.id + " via diagram frontmatter or {{diagram:" + diagram.id + "}}.",
        suggestion: "Reference {{diagram:" + diagram.id + "}} in a document under content/.",
      });
    }
  }

  // Diagnostic checks (default severity: warning, promoted to error with --strict)
  const navIds = new Set([
    ...(config.navigation?.primary || []),
    ...(config.navigation?.sections || []).flatMap((section) => navigationItemIds(section.items)),
  ]);
  const docById = new Map(documents.map((doc) => [doc.id, doc]));
  const isUnpublished = (doc) => doc.draft || String(doc.status || "").toLowerCase() === "draft";
  const seenAliases = new Map();

  for (const document of documents) {
    for (const rawAlias of document.aliases || []) {
      const alias = String(rawAlias || "").trim().replace(/^\/+|\/+$/g, "");
      if (!alias) continue;
      if (docById.has(alias)) {
        issues.push(
          createValidationIssue({
            code: "alias-collision",
            severity: "error",
            file: document.sourcePath,
            line: frontmatterFieldLine(document.raw, "aliases", rawAlias),
            locale: document.locale || null,
            message: `Alias "${alias}" in "${document.id}" collides with existing document "${alias}".`,
            expected: "Aliases must not match any existing document ID.",
            suggestion: `Rename or remove alias "${alias}" in "${document.id}".`,
          }),
        );
      } else if (seenAliases.has(alias) && seenAliases.get(alias) !== document.id) {
        issues.push(
          createValidationIssue({
            code: "alias-collision",
            severity: "error",
            file: document.sourcePath,
            line: frontmatterFieldLine(document.raw, "aliases", rawAlias),
            locale: document.locale || null,
            message: `Alias "${alias}" in "${document.id}" duplicates alias already declared by "${seenAliases.get(alias)}".`,
            expected: "Each alias must be unique across the site.",
            suggestion: `Keep alias "${alias}" on only one document.`,
          }),
        );
      } else {
        seenAliases.set(alias, document.id);
      }
    }
    if (!navIds.has(document.id) && document.id !== "home") {
      issues.push(
        createValidationIssue({
          code: "unlisted-in-nav",
          severity: "warning",
          file: document.sourcePath,
          line: frontmatterFieldLine(document.raw, "id", document.id),
          locale: document.locale || null,
          message: `Document "${document.id}" is not in site navigation but is still emitted to LLM exports.`,
          expected: "Document listed in navigation.primary or navigation.sections.",
          suggestion: `Add "${document.id}" to navigation in site.config.json or remove the file if it should not be published.`,
        }),
      );
    }

    if (!isUnpublished(document)) {
      for (const relId of document.related || []) {
        const target = docById.get(relId);
        if (target && isUnpublished(target)) {
          issues.push(
            createValidationIssue({
              code: "link-to-unpublished",
              severity: "warning",
              file: document.sourcePath,
              line: frontmatterFieldLine(document.raw, "related", relId),
              locale: document.locale || null,
              message: `Published document "${document.id}" relates to unpublished document "${relId}".`,
              expected: "Related documents should be published (status != draft).",
              suggestion: `Publish "${relId}" or remove it from related in "${document.id}".`,
            }),
          );
        }
      }
      const prose = markdownWithoutFencedCode(document.body);
      for (const match of prose.matchAll(/\]\(doc:([A-Za-z0-9._-]+)(?:#[^)]*)?\)/g)) {
        const target = docById.get(match[1]);
        if (target && isUnpublished(target)) {
          issues.push(
            createValidationIssue({
              code: "link-to-unpublished",
              severity: "warning",
              file: document.sourcePath,
              line: lineOf(document.raw, "doc:" + match[1]),
              locale: document.locale || null,
              message: `Published document "${document.id}" links to unpublished document "${match[1]}".`,
              expected: "Links from published pages should target published pages.",
              suggestion: `Publish "${match[1]}" or remove the link in "${document.id}".`,
            }),
          );
        }
      }
    }

    // Offline-safe external link syntax check (live HTTP checks omitted for determinism)
    const prose = markdownWithoutFencedCode(document.body);
    for (const match of prose.matchAll(/\]\((https?:\/\/[^\s)]*)\)/g)) {
      const rawUrl = match[1];
      let valid = true;
      try {
        const parsed = new URL(rawUrl);
        const host = parsed.hostname;
        if (!host || (!host.includes(".") && host !== "localhost" && !host.startsWith("["))) valid = false;
      } catch {
        valid = false;
      }
      if (!valid) {
        issues.push(
          createValidationIssue({
            code: "invalid-external-link",
            severity: "warning",
            file: document.sourcePath,
            line: lineOf(document.raw, rawUrl),
            locale: document.locale || null,
            message: `Malformed external URL in "${document.id}": ${rawUrl}`,
            expected: "Valid absolute http(s) URL with a domain.",
            suggestion: "Fix the URL syntax or convert it to a doc: internal link.",
          }),
        );
      }
    }
  }

  const pageTypes = resolvePageTypes(config);
  if (Object.keys(pageTypes).length) {
    issues.push(...validateDocumentsAgainstTypes(documents, pageTypes));
  }
  if (Array.isArray(config.rules) && config.rules.length) {
    issues.push(...evaluateDeclarativeRules(config.rules, documents));
  }

  return issues;
}
