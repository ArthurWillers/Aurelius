import { pathBounds } from "./diagrams/svg-path.mjs";
import { access } from "node:fs/promises";
import path from "node:path";
import { documentUsesDiagram, markdownWithoutFencedCode, safeAssetPath } from "./content.mjs";
import { nativeDiagramKinds, supportedDiagramKinds } from "./diagrams/registry.mjs";
import { navigationItemIds } from "./config.mjs";
import { slugify } from "./shared.mjs";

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

export function createValidationIssue({ code, file = null, line = null, message, expected = null, suggestion = null }) {
  return { code, file, line, message, expected, suggestion };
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
      message: label + " precisa declarar x e y numéricos em " + diagram.sourcePath,
      expected: "Objeto com propriedades numéricas x e y.",
      suggestion: "Defina x e y numéricos dentro dos limites do canvas.",
    });
    return;
  }
  if (value.x < 0 || value.x > canvas.width || value.y < 0 || value.y > canvas.height) {
    report({
      code: "invalid-diagram-layout",
      file: diagram.sourcePath,
      line: null,
      message: label + " precisa ficar dentro do canvas em " + diagram.sourcePath,
      expected: "0 <= x <= " + canvas.width + " e 0 <= y <= " + canvas.height + ".",
      suggestion: "Ajuste as coordenadas para caber no canvas " + canvas.width + "x" + canvas.height + ".",
    });
  }
}

function validateERLayout(diagram, report) {
  if (diagram.layout === undefined) return;
  if (!plainObject(diagram.layout)) {
    report({
      code: "invalid-diagram-layout",
      file: diagram.sourcePath,
      message: "layout precisa ser objeto em " + diagram.sourcePath,
      expected: "Objeto JSON em layout.",
    });
    return;
  }
  if (!new Set(["er", "db-schema"]).has(diagram.kind) || !diagram._mermaid) {
    report({
      code: "invalid-diagram-layout",
      file: diagram.sourcePath,
      message: "layout é suportado apenas em diagramas Mermaid er e db-schema: " + diagram.sourcePath,
      expected: "Diagrama Mermaid com kind 'er' ou 'db-schema'.",
    });
    return;
  }
  const canvas = diagram.layout.canvas || { width: Number(diagram.presentation?.width) || 1200, height: Number(diagram.presentation?.height) || 760 };
  if (!plainObject(canvas) || !Number.isFinite(canvas.width) || !Number.isFinite(canvas.height) || canvas.width < 640 || canvas.width > 3200 || canvas.height < 280 || canvas.height > 2000) {
    report({
      code: "invalid-diagram-layout",
      file: diagram.sourcePath,
      message: "layout.canvas precisa ter width 640–3200 e height 280–2000 em " + diagram.sourcePath,
      expected: "width entre 640 e 3200, height entre 280 e 2000.",
    });
    return;
  }
  if (diagram.layout.entities !== undefined) {
    if (!plainObject(diagram.layout.entities)) {
      report({
        code: "invalid-diagram-layout",
        file: diagram.sourcePath,
        message: "layout.entities precisa ser objeto em " + diagram.sourcePath,
        expected: "Objeto mapeando ID de entidade para posição.",
      });
    } else {
      for (const [id, entity] of Object.entries(diagram.layout.entities)) {
        layoutPoint(entity, "layout.entities." + id, diagram, canvas, report);
        if (entity && entity.width !== undefined && (!Number.isFinite(entity.width) || entity.width < 160 || entity.width > 640)) {
          report({
            code: "invalid-diagram-layout",
            file: diagram.sourcePath,
            message: "layout.entities." + id + ".width precisa ficar entre 160–640 em " + diagram.sourcePath,
            expected: "Número entre 160 e 640.",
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
      message: "layout.relationships precisa ser lista em " + diagram.sourcePath,
      expected: "Array em layout.relationships.",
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
        message: label + " precisa declarar from e to em " + diagram.sourcePath,
        expected: "Objeto com strings from e to.",
      });
      continue;
    }
    if (!relationships.some((item) => item.from === relationship.from && item.to === relationship.to && (relationship.label === undefined || item.label === relationship.label))) {
      report({
        code: "invalid-diagram-layout",
        file: diagram.sourcePath,
        message: label + " não corresponde a uma relação Mermaid em " + diagram.sourcePath,
        expected: "Relação declarada na fonte Mermaid com os mesmos from, to e label.",
      });
    }
    for (const visibility of ["showLabel", "showCardinality"]) {
      if (relationship[visibility] !== undefined && typeof relationship[visibility] !== "boolean") {
        report({
          code: "invalid-diagram-layout",
          file: diagram.sourcePath,
          message: label + "." + visibility + " precisa ser booleano em " + diagram.sourcePath,
          expected: "true ou false.",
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
          message: label + "." + portName + " é inválido em " + diagram.sourcePath,
          expected: "Objeto com side (left/right/top/bottom), field (string), offset (0–1) e fieldOffset (-8–8) válidos.",
        });
      }
    }
    if (relationship.waypoints !== undefined) {
      if (!Array.isArray(relationship.waypoints) || relationship.waypoints.length > 20) {
        report({
          code: "invalid-diagram-layout",
          file: diagram.sourcePath,
          message: label + ".waypoints aceita até 20 pontos em " + diagram.sourcePath,
          expected: "Lista com no máximo 20 pontos { x, y }.",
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
          message: label + ".cardinalityPlacement precisa ser objeto em " + diagram.sourcePath,
          expected: "Objeto com from e/ou to.",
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
          message: label + ".bridges precisa ser lista em " + diagram.sourcePath,
          expected: "Array de pontos com orientation horizontal ou vertical.",
        });
      } else {
        relationship.bridges.forEach((bridge, bridgeIndex) => {
          layoutPoint(bridge, label + ".bridges[" + bridgeIndex + "]", diagram, canvas, report);
          if (!plainObject(bridge) || !["horizontal", "vertical"].includes(bridge.orientation)) {
            report({
              code: "invalid-diagram-layout",
              file: diagram.sourcePath,
              message: label + ".bridges[" + bridgeIndex + "].orientation precisa ser horizontal ou vertical em " + diagram.sourcePath,
              expected: "'horizontal' ou 'vertical'.",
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
      message: "layout é suportado apenas em diagramas Mermaid state, er e db-schema: " + diagram.sourcePath,
      expected: "Diagrama Mermaid com kind 'state', 'er' ou 'db-schema'.",
    });
    return;
  }
  const canvas = diagram.layout.canvas || { width: Number(diagram.presentation?.width) || 1200, height: Number(diagram.presentation?.height) || 760 };
  if (!plainObject(canvas) || !Number.isFinite(canvas.width) || !Number.isFinite(canvas.height) || canvas.width < 640 || canvas.width > 3200 || canvas.height < 280 || canvas.height > 2000) {
    report({
      code: "invalid-diagram-layout",
      file: diagram.sourcePath,
      message: "layout.canvas precisa ter width 640–3200 e height 280–2000 em " + diagram.sourcePath,
      expected: "width entre 640 e 3200, height entre 280 e 2000.",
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
        message: "layout.states precisa ser objeto em " + diagram.sourcePath,
        expected: "Objeto mapeando ID de estado para posição.",
      });
    } else {
      for (const [id, state] of Object.entries(diagram.layout.states)) {
        if (!states.has(id)) {
          report({
            code: "invalid-diagram-layout",
            file: diagram.sourcePath,
            message: "layout.states." + id + " não corresponde a um estado Mermaid em " + diagram.sourcePath,
            expected: "ID de estado existente na fonte Mermaid.",
          });
        }
        layoutPoint(state, "layout.states." + id, diagram, canvas, report);
        if (state && state.width !== undefined && (!Number.isFinite(state.width) || state.width < 120 || state.width > 480)) {
          report({
            code: "invalid-diagram-layout",
            file: diagram.sourcePath,
            message: "layout.states." + id + ".width precisa ficar entre 120–480 em " + diagram.sourcePath,
            expected: "Número entre 120 e 480.",
          });
        }
        if (state && state.height !== undefined && (!Number.isFinite(state.height) || state.height < 48 || state.height > 160)) {
          report({
            code: "invalid-diagram-layout",
            file: diagram.sourcePath,
            message: "layout.states." + id + ".height precisa ficar entre 48–160 em " + diagram.sourcePath,
            expected: "Número entre 48 e 160.",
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
      message: "layout.transitions precisa ser lista em " + diagram.sourcePath,
      expected: "Array em layout.transitions.",
    });
    return;
  }
  for (const [index, transition] of diagram.layout.transitions.entries()) {
    const label = "layout.transitions[" + index + "]";
    if (!plainObject(transition) || typeof transition.from !== "string" || typeof transition.to !== "string") {
      report({
        code: "invalid-diagram-layout",
        file: diagram.sourcePath,
        message: label + " precisa declarar from e to em " + diagram.sourcePath,
        expected: "Objeto com strings from e to.",
      });
      continue;
    }
    if (!transitions.some((item) => item.from === transition.from && item.to === transition.to && (transition.label === undefined || item.label === transition.label))) {
      report({
        code: "invalid-diagram-layout",
        file: diagram.sourcePath,
        message: label + " não corresponde a uma transição Mermaid em " + diagram.sourcePath,
        expected: "Transição declarada na fonte Mermaid com os mesmos from, to e label.",
      });
    }
    for (const side of ["fromSide", "toSide"]) {
      if (transition[side] !== undefined && !["left", "right", "top", "bottom"].includes(transition[side])) {
        report({
          code: "invalid-diagram-layout",
          file: diagram.sourcePath,
          message: label + "." + side + " é inválido em " + diagram.sourcePath,
          expected: "'left', 'right', 'top' ou 'bottom'.",
        });
      }
    }
    if (transition.waypoints !== undefined) {
      if (!Array.isArray(transition.waypoints) || transition.waypoints.length > 20) {
        report({
          code: "invalid-diagram-layout",
          file: diagram.sourcePath,
          message: label + ".waypoints aceita até 20 pontos em " + diagram.sourcePath,
          expected: "Lista com no máximo 20 pontos { x, y }.",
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
      message: "Nenhum documento Markdown encontrado.",
      expected: "Pelo menos um arquivo .md em content/ com id 'home'.",
      suggestion: "Crie content/home.md com frontmatter válido.",
    });
    return issues;
  }

  for (const document of documents) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(document.id)) {
      report({
        code: "invalid-document-id",
        file: document.sourcePath,
        line: frontmatterFieldLine(document.raw, "id", document.id),
        message: "ID de documento inválido em " + document.sourcePath + ": use letras minúsculas, números e hífens.",
        expected: "Identificador em kebab-case (/^[a-z0-9]+(?:-[a-z0-9]+)*$/).",
        suggestion: "Substitua o id por '" + slugify(document.id) + "'.",
      });
    }
    if (documentIds.has(document.id)) {
      report({
        code: "duplicate-document-id",
        file: document.sourcePath,
        line: frontmatterFieldLine(document.raw, "id", document.id),
        message: "ID de documento duplicado: " + document.id,
        expected: "ID único entre todos os documentos em content/.",
        suggestion: "Defina um id exclusivo em " + document.sourcePath + ".",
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
          message: "Referência de origem ausente em " + document.id + ": " + reference,
          expected: "Arquivo existente relativo à raiz do site ou URL HTTP(S).",
          suggestion: "Corrija o caminho ou adicione o arquivo " + reference + ".",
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
          message: "Caminho de asset inválido: asset:" + match[1],
          expected: "Caminho relativo seguro dentro de assets/.",
        });
        continue;
      }
      if (!(await fileExists(path.join(siteRoot, "assets", assetPath)))) {
        report({
          code: "missing-asset",
          file: document.sourcePath,
          line: lineOf(document.raw, "asset:" + match[1]),
          message: "Asset ausente em " + document.id + ": " + assetPath,
          expected: "Arquivo existente em assets/" + assetPath + ".",
          suggestion: "Adicione o arquivo assets/" + assetPath + " ou atualize a referência.",
        });
      }
    }
  }

  if (!documentIds.has("home")) {
    report({
      code: "missing-home",
      file: "content",
      message: 'Documento inicial ausente: crie um documento com id "home".',
      expected: "Um documento Markdown com id: home.",
      suggestion: "Crie content/home.md com id: home no frontmatter.",
    });
  }

  if (!config.navigation || !Array.isArray(config.navigation.primary) || !Array.isArray(config.navigation.sections)) {
    report({
      code: "invalid-navigation",
      file: "site.config.json",
      message: "navigation precisa definir primary e sections em site.config.json.",
      expected: "Objeto navigation com arrays primary e sections.",
    });
  }
  if (config.repository != null) {
    if (typeof config.repository !== "object" || typeof config.repository.url !== "string") {
      report({
        code: "invalid-repository",
        file: "site.config.json",
        message: "repository precisa definir uma URL quando declarada.",
        expected: "Objeto repository com propriedade url (string HTTP/HTTPS).",
      });
    } else {
      try {
        const url = new URL(config.repository.url);
        if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("protocol");
      } catch {
        report({
          code: "invalid-repository",
          file: "site.config.json",
          message: "repository.url precisa ser uma URL HTTP(S) válida.",
          expected: "URL iniciando com https:// ou http://.",
        });
      }
    }
  }
  const validateNavigationItems = (items, location) => {
    if (!Array.isArray(items)) {
      report({
        code: "invalid-navigation",
        file: "site.config.json",
        message: location + " precisa definir items como lista.",
        expected: "Array de IDs de documentos ou pastas com label e items.",
      });
      return;
    }
    for (const item of items) {
      if (typeof item === "string") continue;
      if (!item || typeof item !== "object" || !item.label || !Array.isArray(item.items)) {
        report({
          code: "invalid-navigation",
          file: "site.config.json",
          message: location + " aceita IDs de documentos ou pastas com label e items.",
          expected: "String (ID de documento) ou objeto { label, items }.",
        });
        continue;
      }
      validateNavigationItems(item.items, "Pasta de navegação " + item.label);
    }
  };
  if (config.navigation && Array.isArray(config.navigation.primary) && !config.navigation.primary.every((id) => typeof id === "string")) {
    report({
      code: "invalid-navigation",
      file: "site.config.json",
      message: "navigation.primary aceita apenas IDs de documentos.",
      expected: "Array de strings com IDs de documentos existentes.",
    });
  }
  if (config.navigation && Array.isArray(config.navigation.sections)) {
    for (const section of config.navigation.sections) {
      if (!section.label) {
        report({
          code: "invalid-navigation",
          file: "site.config.json",
          message: "Cada seção de navigation precisa de label.",
          expected: "Objeto de seção com propriedade label não vazia.",
        });
      }
      validateNavigationItems(section.items, "Seção de navegação " + (section.label || "(sem rótulo)"));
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
          message: "Item de navegação inexistente: " + navigationId,
          expected: "ID de documento existente em content/.",
          suggestion: "Remova '" + navigationId + "' de navigation ou crie um documento com id: " + navigationId + ".",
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
          message: "Relação inexistente em " + document.id + ": " + related,
          expected: "ID de documento existente em content/.",
          suggestion: "Remova '" + related + "' de related ou crie um documento com id: " + related + ".",
        });
      }
    }
    for (const match of document.body.matchAll(/\]\(doc:([a-z0-9-]+)(?:#[^)]+)?\)/gi)) {
      if (!documentIds.has(match[1])) {
        report({
          code: "broken-link",
          file: document.sourcePath,
          line: lineOf(document.raw, "doc:" + match[1]),
          message: "Link Aurelius inexistente em " + document.id + ": " + match[1],
          expected: "ID de documento existente em content/.",
          suggestion: "Atualize o link doc:" + match[1] + " para um ID de documento válido.",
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
          message: "Âncora inexistente em " + document.id + ": " + match[1] + "#" + match[2],
          expected: target.sections.length
            ? "Uma das seções de " + match[1] + ": " + target.sections.map((section) => section.id).join(", ") + "."
            : "Um heading existente no documento " + match[1] + ".",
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
        message: "Diagrama sem ID em " + dFile,
        expected: "Propriedade id em kebab-case.",
      });
      continue;
    }
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(diagram.id)) {
      report({
        code: "invalid-diagram",
        file: dFile,
        message: "ID de diagrama inválido em " + dFile + ": use letras minúsculas, números e hífens.",
        expected: "Identificador em kebab-case.",
        suggestion: "Substitua o id por '" + slugify(diagram.id) + "'.",
      });
    }
    if (!diagram.kind) {
      report({
        code: "invalid-diagram",
        file: dFile,
        message: "Tipo ausente em " + dFile,
        expected: "Propriedade kind com um tipo suportado.",
      });
    }
    if (!diagram.title || !diagram.description) {
      report({
        code: "invalid-diagram",
        file: dFile,
        message: "Título ou descrição ausente no diagrama " + dFile,
        expected: "Propriedades title e description não vazias.",
      });
    }
    for (const field of ["nodes", "edges", "groups", "zones", "sourceRefs"]) {
      if (!Array.isArray(diagram[field])) {
        report({
          code: "invalid-diagram",
          file: dFile,
          message: field + " precisa ser uma lista em " + dFile,
          expected: "Array em " + field + ".",
        });
      }
    }
    if (diagram.summary !== undefined && typeof diagram.summary !== "string") {
      report({
        code: "invalid-diagram",
        file: dFile,
        message: "summary precisa ser texto em " + dFile,
        expected: "String em summary.",
      });
    }
    if (diagram.interactive !== undefined && typeof diagram.interactive !== "boolean") {
      report({
        code: "invalid-diagram",
        file: dFile,
        message: "interactive precisa ser booleano em " + dFile,
        expected: "true ou false.",
      });
    }
    if (diagram.presentation !== undefined) {
      if (!diagram.presentation || typeof diagram.presentation !== "object" || Array.isArray(diagram.presentation)) {
        report({
          code: "invalid-diagram",
          file: dFile,
          message: "presentation precisa ser objeto em " + dFile,
          expected: "Objeto com width e height numéricos.",
        });
      } else {
        if (!Number.isFinite(diagram.presentation.width) || diagram.presentation.width < 640 || diagram.presentation.width > 2200 || !Number.isFinite(diagram.presentation.height) || diagram.presentation.height < 280 || diagram.presentation.height > 1600) {
          report({
            code: "invalid-diagram",
            file: dFile,
            message: "presentation.width precisa ficar entre 640–2200 e presentation.height entre 280–1600 em " + dFile,
            expected: "width 640–2200 e height 280–1600.",
          });
        }
        if (diagram.presentation.initialZoom !== undefined && (!Number.isFinite(diagram.presentation.initialZoom) || diagram.presentation.initialZoom < 0.5 || diagram.presentation.initialZoom > 4)) {
          report({
            code: "invalid-diagram",
            file: dFile,
            message: "presentation.initialZoom precisa ficar entre 0.5–4 em " + dFile,
            expected: "Número entre 0.5 e 4.",
          });
        }
        if (diagram.presentation.initialPosition !== undefined && !["center", "start"].includes(diagram.presentation.initialPosition)) {
          report({
            code: "invalid-diagram",
            file: dFile,
            message: "presentation.initialPosition precisa ser center ou start em " + dFile,
            expected: "'center' ou 'start'.",
          });
        }
      }
    }
    if (diagram.kind && !supportedDiagramKinds.has(diagram.kind)) {
      report({
        code: "unsupported-diagram-kind",
        file: dFile,
        message: "Tipo de diagrama não suportado em " + dFile + ": " + diagram.kind,
        expected: "Um dos tipos: " + [...supportedDiagramKinds].sort().join(", ") + ".",
      });
    }
    if (diagramIds.has(diagram.id)) {
      report({
        code: "duplicate-diagram-id",
        file: dFile,
        message: "ID de diagrama duplicado: " + diagram.id,
        expected: "ID único entre todos os diagramas.",
      });
    }
    diagramIds.add(diagram.id);
    const authored = Boolean(diagram._html || diagram._svg);
    const declarative = Boolean(diagram._mermaid);
    if (diagram.kind && !nativeDiagramKinds.has(diagram.kind) && !authored && !declarative) {
      report({
        code: "invalid-diagram",
        file: dFile,
        message: "O tipo " + diagram.kind + " requer source declarativo, htmlSource ou svgSource em " + dFile,
        expected: "Campo source (Mermaid), htmlSource ou svgSource.",
      });
    }
    if (diagram.kind === "canvas" && (authored || declarative)) {
      report({
        code: "invalid-diagram",
        file: dFile,
        message: "O tipo canvas aceita apenas fonte JSON semântica em " + dFile,
        expected: "Definição de nodes/edges/groups em JSON sem source/htmlSource/svgSource.",
      });
    }
    if (diagram.kind === "custom" && !diagram._html) {
      report({
        code: "invalid-diagram",
        file: dFile,
        message: "O tipo custom requer htmlSource em " + dFile,
        expected: "Propriedade htmlSource apontando para um arquivo .html.",
      });
    }
    if (diagram._html && !diagram.presentation) {
      report({
        code: "invalid-diagram",
        file: dFile,
        message: "Artefato HTML precisa de presentation.width (640–2200) e presentation.height (280–1600) em " + dFile,
        expected: "Objeto presentation com width e height.",
      });
    }
    if (declarative && (!diagram.summary || diagram.summary.trim().length < 24)) {
      report({
        code: "invalid-diagram",
        file: dFile,
        message: "Fonte declarativa precisa de summary com pelo menos 24 caracteres em " + dFile,
        expected: "String summary com no mínimo 24 caracteres.",
      });
    }
    if (declarative && diagram.interactive) {
      report({
        code: "invalid-diagram",
        file: dFile,
        message: "Fonte Mermaid não aceita interactive: true; interações executáveis são bloqueadas em " + dFile,
        expected: "interactive omitido ou false.",
      });
    }
    if (diagram.data !== undefined && diagram.data !== null && typeof diagram.data !== "object") {
      report({
        code: "invalid-diagram",
        file: dFile,
        message: "data precisa ser objeto, lista ou null em " + dFile,
        expected: "Objeto JSON, array ou null.",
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
          message: "Referência de origem ausente no diagrama " + diagram.id + ": " + reference,
          expected: "Arquivo existente relativo à raiz do site ou URL HTTP(S).",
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
      report({ code: "invalid-diagram", file: dFile, message: "Arquitetura " + diagram.id + " excede 9 nós: divida visão geral e detalhe.", expected: "No máximo 9 nós em diagramas architecture." });
    }
    if (diagram.kind === "architecture" && edges.length > 12) {
      report({ code: "invalid-diagram", file: dFile, message: "Arquitetura " + diagram.id + " excede 12 conexões: divida o diagrama.", expected: "No máximo 12 conexões em diagramas architecture." });
    }
    if (diagram.kind === "architecture" && zones.length > 3) {
      report({ code: "invalid-diagram", file: dFile, message: "Arquitetura " + diagram.id + " excede 3 zonas: considere um swimlane.", expected: "No máximo 3 zonas em diagramas architecture." });
    }
    for (const node of nodes) {
      if (!node.id || nodeIds.has(node.id)) {
        report({ code: "invalid-diagram", file: dFile, message: "Nó ausente ou duplicado em " + diagram.id, expected: "ID único por nó." });
      }
      nodeIds.add(node.id);
      if (!node.label && !node.title && !node.text) {
        report({ code: "invalid-diagram", file: dFile, message: "Nó sem rótulo em " + diagram.id + ": " + node.id, expected: "Propriedade label, title ou text." });
      }
      if (diagram.kind === "architecture" && !node.tag) {
        report({ code: "invalid-diagram", file: dFile, message: "Nó sem tag em " + diagram.id + ": " + node.id, expected: "Propriedade tag." });
      }
    }
    for (const edge of edges) {
      if (diagram.kind === "architecture" && (!edge.id || edgeIds.has(edge.id))) {
        report({ code: "invalid-diagram", file: dFile, message: "Aresta sem ID ou duplicada em " + diagram.id, expected: "ID único por aresta." });
      }
      if (diagram.kind === "architecture") edgeIds.add(edge.id);
      if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) {
        report({ code: "invalid-diagram", file: dFile, message: "Aresta sem origem ou destino em " + diagram.id + ": " + edge.id, expected: "from e to apontando para nós declarados." });
      }
      if (edge.path !== undefined) {
        try { pathBounds(edge.path); } catch (error) {
          report({ code: "invalid-diagram", file: dFile, message: "Path inválido em " + edge.id + ": " + error.message, expected: "Path SVG válido." });
        }
      }
      for (const side of ["fromSide", "toSide"]) {
        if (edge[side] !== undefined && !["left", "right", "top", "bottom"].includes(edge[side])) {
          report({ code: "invalid-diagram", file: dFile, message: "Lado inválido em " + edge.id + ": " + side, expected: "'left', 'right', 'top' ou 'bottom'." });
        }
      }
    }
    for (const node of nodes) {
      for (const property of ["x", "y", "width", "height"]) {
        if (!Number.isFinite(node[property]) || (["width", "height"].includes(property) && node[property] <= 0)) {
          report({ code: "invalid-diagram", file: dFile, message: "Geometria inválida no nó " + node.id + ": " + property, expected: "Número finito positivo para width/height." });
        }
        if (diagram.kind === "architecture" && Number.isFinite(node[property]) && node[property] % 4 !== 0) {
          report({ code: "invalid-diagram", file: dFile, message: "Geometria fora da grade de 4px no nó " + node.id + ": " + property, expected: "Múltiplo de 4." });
        }
      }
    }
    for (let index = 0; diagram.kind === "architecture" && index < nodes.length; index += 1) {
      for (let otherIndex = index + 1; otherIndex < nodes.length; otherIndex += 1) {
        const left = nodes[index]; const right = nodes[otherIndex];
        const overlaps = left.x < right.x + right.width && left.x + left.width > right.x && left.y < right.y + right.height && left.y + left.height > right.y;
        if (overlaps) {
          report({ code: "invalid-diagram", file: dFile, message: "Nós sobrepostos em " + diagram.id + ": " + left.id + " e " + right.id, expected: "Nós sem sobreposição." });
        }
      }
    }
    for (const group of groups) {
      for (const property of ["x", "y", "width", "height"]) {
        if (!Number.isFinite(group[property]) || (["width", "height"].includes(property) && group[property] <= 0)) {
          report({ code: "invalid-diagram", file: dFile, message: "Geometria inválida no grupo de " + diagram.id + ": " + property, expected: "Número finito positivo para width/height." });
        }
      }
    }
    for (const zone of diagram.kind === "architecture" ? zones : []) {
      for (const property of ["x", "y", "width", "height"]) {
        if (!Number.isFinite(zone[property]) || zone[property] % 4 !== 0 || (["width", "height"].includes(property) && zone[property] <= 0)) {
          report({ code: "invalid-diagram", file: dFile, message: "Zona fora da grade de 4px em " + diagram.id + ": " + property, expected: "Múltiplo de 4 positivo para width/height." });
        }
      }
      if (!zone.label) {
        report({ code: "invalid-diagram", file: dFile, message: "Zona sem rótulo em " + diagram.id, expected: "Propriedade label." });
      }
    }
  }

  for (const document of documents) {
    if (document.diagram && !diagramIds.has(document.diagram)) {
      report({
        code: "missing-diagram-ref",
        file: document.sourcePath,
        line: frontmatterFieldLine(document.raw, "diagram", document.diagram),
        message: "Diagrama inexistente em " + document.id + ": " + document.diagram,
        expected: "ID de diagrama existente em diagrams/.",
        suggestion: "Crie diagrams/" + document.diagram + ".json ou atualize o campo diagram.",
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
          message: "Token aponta para diagrama ausente em " + document.id + ": " + tokenId,
          expected: "ID de diagrama existente em diagrams/.",
          suggestion: "Crie diagrams/" + tokenId + ".json ou corrija o token.",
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
          message: "Token {{" + token[1] + ":...}} incompatível com " + diagram.id + " (" + diagram.kind + ").",
          expected: "Token {{" + expectedToken + ":" + diagram.id + "}}.",
          suggestion: "Troque por {{" + expectedToken + ":" + diagram.id + "}}.",
        });
      }
    }
  }
  for (const diagram of diagrams) {
    if (!documents.some((document) => documentUsesDiagram(document, diagram.id))) {
      report({
        code: "orphan-diagram",
        file: diagram.sourcePath,
        message: "Diagrama sem página de origem: " + diagram.id,
        expected: "Pelo menos um documento referenciando " + diagram.id + " via frontmatter diagram ou token {{diagram:" + diagram.id + "}}.",
        suggestion: "Referencie {{diagram:" + diagram.id + "}} em um documento em content/.",
      });
    }
  }

  return issues;
}
