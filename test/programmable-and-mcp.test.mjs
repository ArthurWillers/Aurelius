import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const productDocsExample = path.join(projectRoot, "examples", "product-docs");
const bilingualExample = path.join(projectRoot, "examples", "bilingual-docs");

function runCli(...args) {
  return spawnSync(process.execPath, ["cli.mjs", ...args], {
    cwd: projectRoot,
    encoding: "utf8",
  });
}

async function makeTempSite(config, docs) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "aurelius-p4-"));
  await mkdir(path.join(dir, "assets"), { recursive: true });
  await mkdir(path.join(dir, "content"), { recursive: true });
  await mkdir(path.join(dir, "diagrams"), { recursive: true });
  await writeFile(
    path.join(dir, "assets", "logo.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>',
  );
  await writeFile(
    path.join(dir, "site.config.json"),
    JSON.stringify({
      siteTitle: "Programmable Test",
      language: "en",
      outputDirectory: "dist",
      brand: { title: "Test", logoSource: "assets/logo.svg", logoAlt: "Logo" },
      navigation: { primary: Object.keys(docs).map((f) => f.replace(/\.md$/, "")), sections: [{ label: "Docs", items: Object.keys(docs).map((f) => f.replace(/\.md$/, "")) }] },
      ...config,
    }),
  );
  for (const [name, content] of Object.entries(docs)) {
    await writeFile(path.join(dir, "content", name), content, "utf8");
  }
  return dir;
}

function sendMcpSession(siteDir, messages) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["cli.mjs", "mcp", "--site", siteDir], {
      cwd: projectRoot,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const responses = [];
    let buffer = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        responses.push(JSON.parse(line));
      }
      if (responses.length >= messages.filter((m) => m.id !== undefined).length) {
        child.kill();
      }
    });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", () => resolve({ responses, stderr }));
    for (const msg of messages) {
      child.stdin.write(JSON.stringify(msg) + "\n");
    }
    child.stdin.end();
  });
}

function sendMcpLines(siteDir, lines) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["cli.mjs", "mcp", "--site", siteDir], {
      cwd: projectRoot,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const rawLines = [];
    const responses = [];
    let buffer = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      const parts = buffer.split("\n");
      buffer = parts.pop() || "";
      for (const line of parts) {
        if (!line.trim()) continue;
        rawLines.push(line);
        responses.push(JSON.parse(line));
      }
    });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => {
      if (buffer.trim()) {
        rawLines.push(buffer);
        responses.push(JSON.parse(buffer));
      }
      resolve({ responses, rawLines, stderr, code });
    });
    for (const line of lines) {
      child.stdin.write((typeof line === "string" ? line : JSON.stringify(line)) + "\n");
    }
    child.stdin.end();
  });
}

test("schema types validate decision/question/proposal invariants and aurelius new scaffolds templates", async () => {
  const siteDir = await makeTempSite({
    types: { decision: true, question: true, proposal: true },
  }, {
    "adr-1.md": "---\nid: adr-1\ntitle: Old ADR\ndescription: Old.\ntype: decision\nstatus: superseded\nvisibility: public\n---\n\n## Context\n\nCtx.\n\n## Decision\n\nDec.\n\n## Consequences\n\nCons.\n",
    "q-1.md": "---\nid: q-1\ntitle: Open question\ndescription: Q.\ntype: question\nstatus: closed\nvisibility: public\n---\n\n## Question\n\nQ?\n\n## Options\n\nA/B\n\n## Resolution\n\nDone.\n",
  });
  try {
    const check = JSON.parse(runCli("check", "--site", siteDir, "--json").stdout);
    assert.equal(check.ok, false);
    assert.ok(check.issues.some((i) => i.code === "decision-missing-supersession"));
    assert.ok(check.issues.some((i) => i.code === "question-missing-resolution"));

    const newRes = runCli("new", "proposal", "rfc-1", "--site", siteDir, "--title", "RFC 1");
    assert.equal(newRes.status, 0, newRes.stderr);
    const created = await readFile(path.join(siteDir, "content", "rfc-1.md"), "utf8");
    assert.match(created, /type: proposal/);
    assert.match(created, /## Drawbacks/);
    assert.match(created, /<!-- TODO:/);

    const checkAfterNew = JSON.parse(runCli("check", "--site", siteDir, "--json").stdout);
    assert.ok(checkAfterNew.issues.some((i) => i.code === "unfilled-template"));
  } finally {
    await rm(siteDir, { recursive: true, force: true });
  }
});

test("declarative rules trigger with closed operators and reject unknown operators", async () => {
  const siteDir = await makeTempSite({
    rules: [
      {
        id: "require-source-refs",
        targetType: "guide",
        when: { field: "sourceRefs", op: "exists", value: false },
        severity: "error",
        message: "Guides must list source_refs.",
      },
    ],
  }, {
    "home.md": "---\nid: home\ntitle: Home\ndescription: H.\ntype: guide\nstatus: active\nvisibility: public\n---\n\nHello.\n",
  });
  try {
    const check = JSON.parse(runCli("check", "--site", siteDir, "--json").stdout);
    assert.equal(check.ok, false);
    assert.ok(check.issues.some((i) => i.code === "rule-require-source-refs"));

    // Invalid operator rejected at config load time
    const badSite = await makeTempSite({
      rules: [{ id: "bad", when: { field: "status", op: "eval_js", value: "1" } }],
    }, {
      "home.md": "---\nid: home\ntitle: Home\ndescription: H.\ntype: overview\nstatus: active\nvisibility: public\n---\n\nHi\n",
    });
    try {
      const badRes = runCli("check", "--site", badSite, "--json");
      assert.equal(badRes.status, 1);
      assert.match(badRes.stdout, /unknown operator/);
    } finally {
      await rm(badSite, { recursive: true, force: true });
    }
  } finally {
    await rm(siteDir, { recursive: true, force: true });
  }
});

test("hooks veto beforeBuild when opted-in and preserve build output on non-veto afterBuild failure", async () => {
  const vetoSite = await makeTempSite({
    hooks: {
      beforeBuild: [{ command: "echo vetoed && exit 2", veto: true }],
    },
  }, {
    "home.md": "---\nid: home\ntitle: Home\ndescription: H.\ntype: overview\nstatus: active\nvisibility: public\n---\n\nHi\n",
  });
  const afterSite = await makeTempSite({
    hooks: {
      afterBuild: [{ command: "echo post-fail && exit 1" }],
    },
  }, {
    "home.md": "---\nid: home\ntitle: Home\ndescription: H.\ntype: overview\nstatus: active\nvisibility: public\n---\n\nHi\n",
  });
  try {
    const vetoRes = runCli("build", "--site", vetoSite);
    assert.equal(vetoRes.status, 1);
    assert.match(vetoRes.stderr, /vetoed/);

    const afterRes = runCli("build", "--site", afterSite);
    assert.equal(afterRes.status, 0);
    assert.match(afterRes.stderr, /post-fail/);
    const built = await readFile(path.join(afterSite, "dist", "index.html"), "utf8");
    assert.match(built, /Home/);
  } finally {
    await rm(vetoSite, { recursive: true, force: true });
    await rm(afterSite, { recursive: true, force: true });
  }
});

test("stdio MCP server exposes 5 read-only tools and handles all 5 calls against real examples", async () => {
  const { responses } = await sendMcpSession(bilingualExample, [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "aurelius_tree", arguments: { locale: "en" } } },
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "aurelius_search", arguments: { query: "acerto", locale: "pt-BR" } } },
    { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "aurelius_read", arguments: { ids: ["settlement"], locale: "en", max_tokens: 20 } } },
    { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "aurelius_schema", arguments: {} } },
    { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "aurelius_check", arguments: {} } },
  ]);

  const toolsList = responses.find((r) => r.id === 2).result.tools;
  assert.equal(toolsList.length, 5);
  assert.deepEqual(
    toolsList.map((t) => t.name).sort(),
    ["aurelius_check", "aurelius_read", "aurelius_schema", "aurelius_search", "aurelius_tree"],
  );
  assert.ok(toolsList.every((t) => t.annotations.readOnlyHint === true && t.annotations.idempotentHint === true));

  const treeData = JSON.parse(responses.find((r) => r.id === 3).result.content[0].text);
  assert.equal(treeData.locale, "en");
  assert.ok(treeData.nodes.some((n) => n.id === "settlement" && n.is_fallback === true));

  const searchData = JSON.parse(responses.find((r) => r.id === 4).result.content[0].text);
  assert.ok(searchData.results.some((r) => r.doc === "settlement" && r.section === "flow"));

  const readData = JSON.parse(responses.find((r) => r.id === 5).result.content[0].text);
  assert.equal(readData.documents[0].is_fallback, true);
  assert.equal(readData.truncated, true);
  assert.match(readData.hint, /max_tokens/);

  const schemaData = JSON.parse(responses.find((r) => r.id === 6).result.content[0].text);
  assert.equal(schemaData.apiVersion, 1);

  const checkData = JSON.parse(responses.find((r) => r.id === 7).result.content[0].text);
  assert.ok(Array.isArray(checkData.issues));

  // Symmetric CLI JSON works identically
  const cliSchema = JSON.parse(runCli("schema", "--site", productDocsExample).stdout);
  assert.equal(cliSchema.apiVersion, 1);
  assert.deepEqual(cliSchema.types, {});
});

test("aurelius_check over MCP never executes site.config.json hooks", async () => {
  const markerDir = await mkdtemp(path.join(os.tmpdir(), "aurelius-hook-marker-"));
  const markerPath = path.join(markerDir, "ran.txt");
  const hookCommand = `node -e "require('node:fs').writeFileSync(${JSON.stringify(markerPath)}, 'ran')"`;
  const siteDir = await makeTempSite({
    hooks: {
      beforeCheck: [{ command: hookCommand, veto: true }],
      afterCheck: [{ command: hookCommand }],
    },
  }, {
    "home.md": "---\nid: home\ntitle: Home\ndescription: H.\ntype: overview\nstatus: active\nvisibility: public\n---\n\nHi\n",
  });
  try {
    const { responses } = await sendMcpSession(siteDir, [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "aurelius_check", arguments: {} } },
    ]);
    const checkResp = responses.find((r) => r.id === 2);
    assert.equal(checkResp.result.isError, false);
    const data = JSON.parse(checkResp.result.content[0].text);
    assert.equal(data.ok, true);
    assert.equal(data.hooks, undefined);
    await assert.rejects(access(markerPath));
  } finally {
    await rm(siteDir, { recursive: true, force: true });
    await rm(markerDir, { recursive: true, force: true });
  }
});

test("MCP notifications never execute tools or emit responses", async () => {
  const siteDir = await makeTempSite({}, {
    "home.md": "---\nid: home\ntitle: Home\ndescription: H.\ntype: overview\nstatus: active\nvisibility: public\n---\n\nHi\n",
    "broken.md": "No frontmatter here.",
  });
  try {
    const onlyNotifications = await sendMcpLines(siteDir, [
      { jsonrpc: "2.0", method: "tools/call", params: { name: "aurelius_check", arguments: {} } },
      { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 99 } },
    ]);
    assert.equal(onlyNotifications.code, 0);
    assert.equal(onlyNotifications.responses.length, 0);
    assert.equal(onlyNotifications.rawLines.length, 0);
    assert.equal(onlyNotifications.stderr, "");

    const followedByRequest = await sendMcpLines(siteDir, [
      { jsonrpc: "2.0", method: "tools/call", params: { name: "aurelius_check", arguments: {} } },
      { jsonrpc: "2.0", id: 0, method: "initialize", params: {} },
      { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    ]);
    assert.equal(followedByRequest.code, 0);
    assert.equal(followedByRequest.responses.length, 2);
    assert.equal(followedByRequest.responses[1].id, 1);
  } finally {
    await rm(siteDir, { recursive: true, force: true });
  }
});

test("MCP serializes concurrent calls and replies in request order", async () => {
  const messages = Array.from({ length: 16 }, (_, index) => {
    const id = index + 1;
    const isCheck = id % 2 === 1;
    return {
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: isCheck
        ? { name: "aurelius_check", arguments: {} }
        : { name: "aurelius_tree", arguments: { locale: "en" } },
    };
  });
  const { responses, code } = await sendMcpLines(bilingualExample, [
    { jsonrpc: "2.0", id: 0, method: "initialize", params: {} },
    ...messages,
  ]);
  assert.equal(code, 0);
  assert.equal(responses.length, 17);
  assert.deepEqual(
    responses.slice(1).map((r) => r.id),
    Array.from({ length: 16 }, (_, index) => index + 1),
  );
  for (const response of responses.slice(1)) {
    assert.equal(response.result.isError, false);
    const data = JSON.parse(response.result.content[0].text);
    if (response.id % 2 === 1) {
      assert.ok(Array.isArray(data.issues));
      assert.ok(data.summary);
    } else {
      assert.ok(Array.isArray(data.nodes));
      assert.ok(data.documentCount > 0);
    }
  }
});

test("MCP protocol handles ping, version negotiation, and JSON-RPC error codes", async () => {
  const { responses, code } = await sendMcpLines(bilingualExample, [
    { jsonrpc: "2.0", id: 1, method: "ping" },
    { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2024-11-05" } },
    { jsonrpc: "2.0", id: 3, method: "initialize", params: { protocolVersion: "2099-01-01" } },
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "does_not_exist", arguments: {} } },
    "{not-json",
    [{ jsonrpc: "2.0", id: 5, method: "ping" }],
    { jsonrpc: "2.0", id: null, method: "tools/list", params: {} },
    { jsonrpc: "2.0", id: null, method: "tools/call", params: { name: "aurelius_check", arguments: {} } },
  ]);
  assert.equal(code, 0);
  assert.equal(responses.length, 8);

  assert.deepEqual(responses[0], { jsonrpc: "2.0", id: 1, result: {} });
  assert.equal(responses[1].result.protocolVersion, "2024-11-05");
  assert.equal(responses[2].result, undefined);
  assert.equal(responses[2].error.code, -32602);
  assert.match(responses[2].error.message, /2025-06-18/);
  assert.match(responses[2].error.message, /2025-03-26/);
  assert.match(responses[2].error.message, /2024-11-05/);
  assert.deepEqual(responses[2].error.data.supported, ["2025-06-18", "2025-03-26", "2024-11-05"]);

  assert.equal(responses[3].id, 4);
  assert.equal(responses[3].result, undefined);
  assert.equal(responses[3].error.code, -32602);

  assert.equal(responses[4].id, null);
  assert.equal(responses[4].error.code, -32700);

  assert.equal(responses[5].id, null);
  assert.equal(responses[5].error.code, -32600);

  assert.equal(responses[6].id, null);
  assert.equal(responses[6].result, undefined);
  assert.equal(responses[6].error.code, -32600);

  assert.equal(responses[7].id, null);
  assert.equal(responses[7].result, undefined);
  assert.equal(responses[7].error.code, -32600);
});

test("MCP validates tool arguments against declared schemas with -32602", async () => {
  const cases = [
    ["aurelius_read", { ids: { bad: 1 } }, "ids"],
    ["aurelius_read", { ids: [123] }, "ids"],
    ["aurelius_read", { ids: [] }, "ids"],
    ["aurelius_read", { ids: ["a", "b", "c", "d", "e", "f", "g", "h", "i"] }, "ids"],
    ["aurelius_search", { query: "home", limit: -3 }, "limit"],
    ["aurelius_search", { query: "home", limit: 51 }, "limit"],
    ["aurelius_search", { query: "home", limit: "10" }, "limit"],
    ["aurelius_search", { query: "home", response_format: "banana" }, "response_format"],
    ["aurelius_search", {}, "query"],
    ["aurelius_search", { query: "   " }, "query"],
    ["aurelius_tree", { max_tokens: 1e12 }, "max_tokens"],
    ["aurelius_tree", { max_tokens: "x" }, "max_tokens"],
    ["aurelius_tree", { response_format: "banana" }, "response_format"],
    ["aurelius_read", { ids: "home", max_tokens: 1e12 }, "max_tokens"],
    ["aurelius_read", { ids: "home", max_tokens: "x" }, "max_tokens"],
    ["aurelius_read", { ids: "home", max_tokens: 0 }, "max_tokens"],
    ["aurelius_check", { strict: "false" }, "strict"],
  ];

  const messages = cases.map(([name, args], index) => ({
    jsonrpc: "2.0",
    id: index + 1,
    method: "tools/call",
    params: { name, arguments: args },
  }));
  const { responses, code } = await sendMcpLines(bilingualExample, [
    { jsonrpc: "2.0", id: 0, method: "initialize", params: {} },
    ...messages,
  ]);
  assert.equal(code, 0);
  assert.equal(responses.length, cases.length + 1);
  for (const [index, [, , field]] of cases.entries()) {
    const resp = responses[index + 1];
    assert.equal(resp.id, index + 1);
    assert.equal(resp.result, undefined);
    assert.equal(resp.error.code, -32602, `expected -32602 for case ${index} (${field})`);
    assert.ok(resp.error.message.includes(field), `expected field "${field}" in "${resp.error.message}"`);
  }
});

test("MCP filters dotfiles, draft: true, and non-public visibility from tree, search, and read", async () => {
  const siteDir = await makeTempSite({
    navigation: { primary: ["public-doc"], sections: [{ label: "Docs", items: ["public-doc"] }] },
  }, {
    "public.md": "---\nid: public-doc\ntitle: Public Page\ndescription: Visible.\ntype: overview\nstatus: active\nvisibility: public\n---\n\nvisiblemarker123\n",
    ".hidden.md": "---\nid: hidden-doc\ntitle: Hidden Dotfile\ndescription: Secret dotfile.\ntype: guide\nstatus: active\nvisibility: public\n---\n\nhiddenmarker456\n",
    "draft.md": "---\nid: draft-doc\ntitle: Draft Page\ndescription: Draft.\ntype: guide\nstatus: draft\nvisibility: public\ndraft: true\n---\n\ndraftmarker789\n",
    "internal.md": "---\nid: internal-doc\ntitle: Internal Page\ndescription: Internal.\ntype: guide\nstatus: active\nvisibility: internal\n---\n\ninternalmarker000\n",
  });
  try {
    const { responses, code } = await sendMcpLines(siteDir, [
      { jsonrpc: "2.0", id: 0, method: "initialize", params: {} },
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "aurelius_tree", arguments: {} } },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "aurelius_search", arguments: { query: "visiblemarker123" } } },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "aurelius_search", arguments: { query: "hiddenmarker456" } } },
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "aurelius_search", arguments: { query: "draftmarker789" } } },
      { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "aurelius_search", arguments: { query: "internalmarker000" } } },
      { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "aurelius_read", arguments: { ids: ["public-doc", "hidden-doc", "draft-doc", "internal-doc"] } } },
    ]);
    assert.equal(code, 0);
    assert.equal(responses.length, 7);

    const tree = JSON.parse(responses[1].result.content[0].text);
    assert.deepEqual(tree.nodes.map((n) => n.id), ["public-doc"]);

    assert.equal(JSON.parse(responses[2].result.content[0].text).resultCount, 1);
    assert.equal(JSON.parse(responses[3].result.content[0].text).resultCount, 0);
    assert.equal(JSON.parse(responses[4].result.content[0].text).resultCount, 0);
    assert.equal(JSON.parse(responses[5].result.content[0].text).resultCount, 0);

    const readData = JSON.parse(responses[6].result.content[0].text);
    const byId = new Map(readData.documents.map((doc) => [doc.id, doc]));
    assert.notEqual(byId.get("public-doc").found, false);
    assert.match(byId.get("public-doc").markdown, /visiblemarker123/);
    assert.equal(byId.get("hidden-doc").found, false);
    assert.equal(byId.get("draft-doc").found, false);
    assert.equal(byId.get("internal-doc").found, false);
  } finally {
    await rm(siteDir, { recursive: true, force: true });
  }
});

test("MCP reads serverInfo.version from package.json and sanitizes absolute paths in tool errors", async () => {
  const pkg = JSON.parse(await readFile(path.join(projectRoot, "package.json"), "utf8"));
  const siteDir = await makeTempSite({}, {
    "home.md": "---\nid: home\ntitle: Home\ndescription: H.\ntype: overview\nstatus: active\nvisibility: public\n---\n\nHi\n",
    "broken.md": "Missing frontmatter.",
  });
  try {
    const { responses, code } = await sendMcpLines(siteDir, [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "aurelius_read", arguments: { ids: "home" } } },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "aurelius_check", arguments: {} } },
    ]);
    assert.equal(code, 0);
    assert.equal(responses.length, 3);
    assert.equal(responses[0].result.serverInfo.version, pkg.version);

    const resolvedSite = path.resolve(siteDir);
    for (const errResp of [responses[1], responses[2]]) {
      assert.equal(errResp.result.isError, true);
      const text = errResp.result.content[0].text;
      assert.match(text, /content\/broken\.md/);
      assert.equal(text.includes(siteDir), false, `unexpected absolute path in: ${text}`);
      assert.equal(text.includes(resolvedSite), false, `unexpected resolved path in: ${text}`);
    }
  } finally {
    await rm(siteDir, { recursive: true, force: true });
  }
});

test("MCP supports server/discover without prior initialize", async () => {
  const pkg = JSON.parse(await readFile(path.join(projectRoot, "package.json"), "utf8"));
  const { responses, code } = await sendMcpLines(bilingualExample, [
    { jsonrpc: "2.0", id: 1, method: "server/discover", params: {} },
  ]);
  assert.equal(code, 0);
  assert.equal(responses.length, 1);
  const res = responses[0].result;
  assert.deepEqual(res.supportedVersions, ["2026-07-28", "2025-06-18", "2025-03-26", "2024-11-05"]);
  assert.deepEqual(res.capabilities, { tools: {} });
  assert.deepEqual(res.serverInfo, { name: "aurelius", version: pkg.version });
  assert.equal(res.tools.length, 5);
  assert.ok(res.tools.every((t) => t.annotations.readOnlyHint === true && t.annotations.openWorldHint === false));
});

test("MCP negotiates dual-era per request without locking connection state", async () => {
  const modernMeta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28" };
  const badMeta = { "io.modelcontextprotocol/protocolVersion": "2099-01-01" };

  // Stateless modern calls work directly without initialize
  const stateless = await sendMcpLines(bilingualExample, [
    { jsonrpc: "2.0", method: "tools/call", params: { name: "aurelius_check", arguments: {}, _meta: modernMeta } },
    { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: modernMeta } },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "aurelius_tree", arguments: { locale: "en" }, _meta: modernMeta } },
    { jsonrpc: "2.0", id: 3, method: "tools/list", params: { _meta: badMeta } },
    { jsonrpc: "2.0", id: 4, method: "initialize", params: { _meta: modernMeta } },
  ]);
  assert.equal(stateless.code, 0);
  assert.equal(stateless.responses.length, 4);
  assert.equal(stateless.responses[0].id, 1);
  assert.equal(stateless.responses[0].result.tools.length, 5);
  assert.equal(stateless.responses[1].id, 2);
  assert.equal(stateless.responses[1].result.isError, false);
  assert.equal(stateless.responses[2].id, 3);
  assert.equal(stateless.responses[2].error.code, -32022);
  assert.deepEqual(stateless.responses[2].error.data, { supported: ["2026-07-28"], requested: "2099-01-01" });
  assert.equal(stateless.responses[3].id, 4);
  assert.equal(stateless.responses[3].error.code, -32601);

  // Uninitialized legacy request gets instructive -32002 error
  const uninit = await sendMcpLines(bilingualExample, [
    { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2099-01-01" } },
    { jsonrpc: "2.0", id: 3, method: "tools/list", params: {} },
  ]);
  assert.equal(uninit.code, 0);
  assert.equal(uninit.responses[0].error.code, -32002);
  assert.match(uninit.responses[0].error.message, /initialize/);
  assert.match(uninit.responses[0].error.message, /server\/discover/);
  assert.equal(uninit.responses[1].error.code, -32602);
  assert.equal(uninit.responses[2].error.code, -32002);

  // Mixed per-request switching on a single stream
  const mixed = await sendMcpLines(bilingualExample, [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "aurelius_schema", arguments: {} } },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "aurelius_schema", arguments: {}, _meta: modernMeta } },
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "aurelius_schema", arguments: {} } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
  ]);
  assert.equal(mixed.code, 0);
  assert.equal(mixed.responses.length, 4);
  assert.equal(mixed.responses[0].result.protocolVersion, "2025-06-18");
  assert.equal(mixed.responses[1].result.isError, false);
  assert.equal(mixed.responses[2].result.isError, false);
  assert.equal(mixed.responses[3].result.isError, false);
});

test("MCP adds _meta and resultType only on modern responses while keeping tool content identical", async () => {
  const pkg = JSON.parse(await readFile(path.join(projectRoot, "package.json"), "utf8"));
  const modernMeta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28" };
  const { responses, code } = await sendMcpLines(bilingualExample, [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
    { jsonrpc: "2.0", id: 2, method: "server/discover", params: {} },
    { jsonrpc: "2.0", id: 3, method: "tools/list", params: {} },
    { jsonrpc: "2.0", id: 4, method: "tools/list", params: { _meta: modernMeta } },
    { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "aurelius_schema", arguments: {} } },
    { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "aurelius_schema", arguments: {}, _meta: modernMeta } },
  ]);
  assert.equal(code, 0);
  assert.equal(responses.length, 6);

  const expectedMeta = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/serverInfo": { name: "aurelius", version: pkg.version },
  };

  assert.equal(responses[0].result.resultType, undefined);
  assert.equal(responses[0].result._meta, undefined);

  assert.equal(responses[1].result.resultType, "complete");
  assert.deepEqual(responses[1].result._meta, expectedMeta);
  assert.equal(responses[1].result.ttlMs, 300000);
  assert.equal(responses[1].result.cacheScope, "private");

  assert.equal(responses[2].result.resultType, undefined);
  assert.equal(responses[2].result._meta, undefined);
  assert.equal(responses[2].result.ttlMs, undefined);
  assert.equal(responses[2].result.cacheScope, undefined);
  assert.equal(responses[3].result.resultType, "complete");
  assert.deepEqual(responses[3].result._meta, expectedMeta);
  assert.equal(responses[3].result.ttlMs, 300000);
  assert.equal(responses[3].result.cacheScope, "private");
  assert.deepEqual(responses[2].result.tools, responses[3].result.tools);

  assert.equal(responses[4].result.resultType, undefined);
  assert.equal(responses[4].result._meta, undefined);
  assert.equal(responses[4].result.ttlMs, undefined);
  assert.equal(responses[4].result.cacheScope, undefined);
  assert.equal(responses[5].result.resultType, "complete");
  assert.deepEqual(responses[5].result._meta, expectedMeta);
  assert.equal(responses[5].result.ttlMs, undefined);
  assert.equal(responses[5].result.cacheScope, undefined);
  assert.deepEqual(responses[4].result.content, responses[5].result.content);
  assert.equal(responses[4].result.isError, responses[5].result.isError);
});

test("MCP returns -32022 for unsupported modern versions, keeps error channels separate, and matches annotations", async () => {
  const modernMeta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28" };
  const badMeta = { "io.modelcontextprotocol/protocolVersion": "2099-01-01" };
  const siteDir = await makeTempSite({}, {
    "home.md": "---\nid: home\ntitle: Home\ndescription: H.\ntype: overview\nstatus: active\nvisibility: public\n---\n\nHi\n",
    "broken.md": "Missing frontmatter.",
  });
  try {
    const { responses, code } = await sendMcpLines(siteDir, [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      { jsonrpc: "2.0", id: 2, method: "server/discover", params: { _meta: badMeta } },
      { jsonrpc: "2.0", id: 3, method: "tools/list", params: { _meta: badMeta } },
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "aurelius_schema", arguments: {}, _meta: badMeta } },
      { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "aurelius_read", arguments: { ids: "home" } } },
      { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "aurelius_read", arguments: { ids: "home" }, _meta: modernMeta } },
      { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "aurelius_read", arguments: { ids: [] } } },
      { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "aurelius_read", arguments: { ids: [] }, _meta: modernMeta } },
      { jsonrpc: "2.0", id: 9, method: "server/discover", params: {} },
      { jsonrpc: "2.0", id: 10, method: "tools/list", params: {} },
      { jsonrpc: "2.0", id: 11, method: "tools/list", params: { _meta: modernMeta } },
    ]);
    assert.equal(code, 0);
    assert.equal(responses.length, 11);

    for (const idx of [1, 2, 3]) {
      assert.equal(responses[idx].result, undefined);
      assert.equal(responses[idx].error.code, -32022);
      assert.deepEqual(responses[idx].error.data, { supported: ["2026-07-28"], requested: "2099-01-01" });
    }

    // Domain errors stay isError: true with sanitized paths in both eras
    assert.equal(responses[4].result.isError, true);
    assert.equal(responses[4].result._meta, undefined);
    assert.equal(responses[4].result.resultType, undefined);
    assert.equal(responses[5].result.isError, true);
    assert.equal(responses[5].result.resultType, "complete");
    assert.ok(responses[5].result._meta);
    assert.equal(responses[4].result.content[0].text.includes(siteDir), false);
    assert.equal(responses[5].result.content[0].text.includes(siteDir), false);

    // Validation errors stay JSON-RPC -32602 with no result in both eras
    for (const idx of [6, 7]) {
      assert.equal(responses[idx].result, undefined);
      assert.equal(responses[idx].error.code, -32602);
    }

    // Annotations are identical across server/discover, legacy tools/list, and modern tools/list
    const ann = (resp) => resp.result.tools.map((t) => ({ name: t.name, annotations: t.annotations }));
    assert.deepEqual(ann(responses[8]), ann(responses[9]));
    assert.deepEqual(ann(responses[9]), ann(responses[10]));
    for (const tool of responses[10].result.tools) {
      assert.deepEqual(tool.annotations, {
        readOnlyHint: true,
        idempotentHint: true,
        destructiveHint: false,
        openWorldHint: false,
      });
    }
  } finally {
    await rm(siteDir, { recursive: true, force: true });
  }
});

test("MCP cancels queued requests silently and removes ping only in modern era", async () => {
  const modernMeta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28" };
  const cancelled = await sendMcpLines(bilingualExample, [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "aurelius_check", arguments: {} } },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "aurelius_read", arguments: { ids: "settlement" } } },
    { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 3 } },
    { jsonrpc: "2.0", id: 4, method: "tools/list", params: {} },
  ]);
  assert.equal(cancelled.code, 0);
  assert.deepEqual(cancelled.responses.map((r) => r.id), [1, 2, 4]);
  assert.equal(cancelled.responses[2].result.tools.length, 5);

  const pingByEra = await sendMcpLines(bilingualExample, [
    { jsonrpc: "2.0", id: 1, method: "ping" },
    { jsonrpc: "2.0", id: 2, method: "ping", params: { _meta: modernMeta } },
    { jsonrpc: "2.0", id: 3, method: "tools/list", params: { _meta: modernMeta } },
  ]);
  assert.equal(pingByEra.code, 0);
  assert.deepEqual(pingByEra.responses[0], { jsonrpc: "2.0", id: 1, result: {} });
  assert.equal(pingByEra.responses[1].id, 2);
  assert.equal(pingByEra.responses[1].result, undefined);
  assert.equal(pingByEra.responses[1].error.code, -32601);
  assert.equal(pingByEra.responses[2].id, 3);
  assert.equal(pingByEra.responses[2].result.resultType, "complete");
  assert.equal(pingByEra.responses[2].result.tools.length, 5);
});

test("MCP rejects oversized lines, batches, id:null, invalid JSON, and handles EOF without newline", async () => {
  const oversized = "x".repeat(1024 * 1024 + 16);
  const { responses, code } = await sendMcpLines(bilingualExample, [
    [{ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "aurelius_check", arguments: {} } }],
    "{broken",
    { jsonrpc: "2.0", id: null, method: "tools/call", params: { name: "aurelius_check", arguments: {} } },
    oversized,
    { jsonrpc: "2.0", id: 2, method: "ping" },
  ]);
  assert.equal(code, 0);
  assert.equal(responses.length, 5);

  assert.equal(responses[0].id, null);
  assert.equal(responses[0].error.code, -32600);
  assert.match(responses[0].error.message, /batch/i);

  assert.equal(responses[1].id, null);
  assert.equal(responses[1].error.code, -32700);

  assert.equal(responses[2].id, null);
  assert.equal(responses[2].error.code, -32600);

  assert.equal(responses[3].id, null);
  assert.equal(responses[3].error.code, -32600);
  assert.match(responses[3].error.message, /maximum line size/i);

  assert.deepEqual(responses[4], { jsonrpc: "2.0", id: 2, result: {} });

  // Input ending at EOF without a trailing newline
  const noNewline = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["cli.mjs", "mcp", "--site", bilingualExample], {
      cwd: projectRoot,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.on("error", reject);
    child.on("close", (exitCode) => resolve({ exitCode, out }));
    child.stdin.end(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "server/discover", params: {} }));
  });
  assert.equal(noNewline.exitCode, 0);
  const parsed = JSON.parse(noNewline.out.trim());
  assert.equal(parsed.id, 7);
  assert.equal(parsed.result.resultType, "complete");
});

test("skills install, detect local user edits, and update never overwrites edited skills", async () => {
  const siteDir = await makeTempSite({
    types: { decision: true, question: true, proposal: true },
    rules: [
      {
        id: "decision-needs-refs",
        targetType: "decision",
        when: { field: "sourceRefs", op: "exists", value: false },
        severity: "error",
        message: "Decisions must cite source_refs.",
      },
    ],
    glossary: { settlement: ["acerto"] },
  }, {
    "home.md": "---\nid: home\ntitle: Home\ndescription: H.\ntype: overview\nstatus: active\nvisibility: public\n---\n\nHi\n",
  });
  try {
    const installRes = JSON.parse(runCli("skills", "install", "--site", siteDir, "--json").stdout);
    assert.equal(installRes.results.length, 4);
    assert.ok(installRes.results.every((r) => r.action === "installed"));

    const decisionSkill = path.join(siteDir, ".agents", "skills", "aurelius-decision", "SKILL.md");
    const paritySkill = path.join(siteDir, ".agents", "skills", "aurelius-parity", "SKILL.md");
    const decisionBody = await readFile(decisionSkill, "utf8");
    const parityBody = await readFile(paritySkill, "utf8");
    assert.match(decisionBody, /## Status transitions/);
    assert.match(decisionBody, /decision-missing-supersession/);
    assert.match(decisionBody, /decision-needs-refs/);
    assert.match(parityBody, /i18n-stale-section/);
    assert.match(parityBody, /`settlement`/);

    // Edit one skill locally
    await writeFile(decisionSkill, decisionBody + "\nCustom team note.\n", "utf8");

    const status = JSON.parse(runCli("skills", "status", "--site", siteDir, "--json").stdout);
    assert.equal(status.skills.find((s) => s.name === "aurelius-decision").state, "edited");
    assert.equal(status.skills.find((s) => s.name === "aurelius-question").state, "installed");

    const updateRes = JSON.parse(runCli("skills", "update", "--site", siteDir, "--json").stdout);
    assert.equal(updateRes.results.find((r) => r.name === "aurelius-decision").action, "skipped-edited");
    assert.match(await readFile(decisionSkill, "utf8"), /Custom team note/);
  } finally {
    await rm(siteDir, { recursive: true, force: true });
  }
});
