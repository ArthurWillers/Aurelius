import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_HOOK_MAX_BUFFER,
  DEFAULT_HOOK_TIMEOUT_MS,
  MAX_HOOK_MAX_BUFFER,
  MAX_HOOK_TIMEOUT_MS,
  runHooks,
} from "../core/hooks.mjs";

test("hooks module exposes safe finite default and maximum limits", () => {
  assert.ok(Number.isFinite(DEFAULT_HOOK_TIMEOUT_MS) && DEFAULT_HOOK_TIMEOUT_MS > 0);
  assert.ok(Number.isFinite(MAX_HOOK_TIMEOUT_MS) && MAX_HOOK_TIMEOUT_MS >= DEFAULT_HOOK_TIMEOUT_MS);
  assert.ok(Number.isFinite(DEFAULT_HOOK_MAX_BUFFER) && DEFAULT_HOOK_MAX_BUFFER > 0);
  assert.ok(Number.isFinite(MAX_HOOK_MAX_BUFFER) && MAX_HOOK_MAX_BUFFER >= DEFAULT_HOOK_MAX_BUFFER);
});

test("runHooks aborts timed-out commands and enforces veto vs warning semantics", () => {
  const slowCommand = `${JSON.stringify(process.execPath)} -e "setTimeout(() => {}, 5000)"`;

  const nonVetoResults = runHooks(
    "afterBuild",
    { hooks: { afterBuild: [{ command: slowCommand, timeout: 150 }] } },
    { siteRoot: process.cwd() },
  );
  assert.equal(nonVetoResults.length, 1);
  assert.equal(nonVetoResults[0].ok, false);
  assert.equal(nonVetoResults[0].timedOut, true);
  assert.equal(nonVetoResults[0].error, "ETIMEDOUT");

  assert.throws(
    () =>
      runHooks(
        "beforeBuild",
        { hooks: { beforeBuild: [{ command: slowCommand, veto: true, timeout: 150 }] } },
        { siteRoot: process.cwd() },
      ),
    /timed out after 150ms on beforeBuild/,
  );
});

test("runHooks enforces maxBuffer limits and reports buffer overflow clearly", () => {
  const noisyCommand = `${JSON.stringify(process.execPath)} -e "process.stdout.write('x'.repeat(20000))"`;

  const nonVetoResults = runHooks(
    "afterBuild",
    { hooks: { afterBuild: [{ command: noisyCommand, maxBuffer: 1024 }] } },
    { siteRoot: process.cwd() },
  );
  assert.equal(nonVetoResults.length, 1);
  assert.equal(nonVetoResults[0].ok, false);
  assert.equal(nonVetoResults[0].bufferExceeded, true);
  assert.equal(nonVetoResults[0].error, "ENOBUFS");

  assert.throws(
    () =>
      runHooks(
        "beforeCheck",
        { hooks: { beforeCheck: [{ command: noisyCommand, veto: true, maxBuffer: 1024 }] } },
        { siteRoot: process.cwd() },
      ),
    /exceeded maxBuffer \(1024 bytes\) on beforeCheck/,
  );
});

test("runHooks ignores invalid limit overrides and falls back safely to defaults", () => {
  const okCommand = `${JSON.stringify(process.execPath)} -e "process.stdout.write('ok')"`;
  const results = runHooks(
    "beforeBuild",
    {
      hooks: {
        beforeBuild: [
          { command: okCommand, timeout: -10, maxBuffer: 0 },
          { command: okCommand, timeout: Infinity, maxBuffer: Number.NaN },
        ],
      },
    },
    { siteRoot: process.cwd(), timeout: -1, maxBuffer: -1 },
  );
  assert.equal(results.length, 2);
  assert.ok(results.every((r) => r.ok === true && r.stdout === "ok"));
});
