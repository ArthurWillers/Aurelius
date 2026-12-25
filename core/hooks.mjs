import { spawnSync } from "node:child_process";

export const DEFAULT_HOOK_TIMEOUT_MS = 30_000;
export const MAX_HOOK_TIMEOUT_MS = 300_000;
export const DEFAULT_HOOK_MAX_BUFFER = 1024 * 1024;
export const MAX_HOOK_MAX_BUFFER = 10 * 1024 * 1024;

function resolvePositiveLimit(candidate, fallback, max) {
  if (typeof candidate !== "number" || !Number.isFinite(candidate) || candidate <= 0) {
    return fallback;
  }
  return Math.min(Math.floor(candidate), max);
}

/**
 * Execute external project commands configured under `config.hooks[event]`.
 * Non-zero exits, timeouts, and buffer overflows are always reported with
 * command output and exit details. Only hooks with explicit `veto: true`
 * abort the operation.
 */
export function runHooks(
  eventName,
  config,
  {
    siteRoot,
    outputDirectory = "",
    timeout: defaultTimeout,
    maxBuffer: defaultMaxBuffer,
  } = {},
) {
  const entries = config?.hooks?.[eventName];
  if (!Array.isArray(entries) || !entries.length) return [];

  const baseTimeout = resolvePositiveLimit(
    defaultTimeout,
    DEFAULT_HOOK_TIMEOUT_MS,
    MAX_HOOK_TIMEOUT_MS,
  );
  const baseMaxBuffer = resolvePositiveLimit(
    defaultMaxBuffer,
    DEFAULT_HOOK_MAX_BUFFER,
    MAX_HOOK_MAX_BUFFER,
  );

  const results = [];
  for (const entry of entries) {
    const command = typeof entry === "string" ? entry : entry?.command;
    const veto = typeof entry === "object" && entry?.veto === true;
    if (!command || typeof command !== "string") continue;

    const timeout = resolvePositiveLimit(
      typeof entry === "object" ? entry?.timeout : undefined,
      baseTimeout,
      MAX_HOOK_TIMEOUT_MS,
    );
    const maxBuffer = resolvePositiveLimit(
      typeof entry === "object" ? entry?.maxBuffer : undefined,
      baseMaxBuffer,
      MAX_HOOK_MAX_BUFFER,
    );

    const proc = spawnSync(command, {
      shell: true,
      cwd: siteRoot || process.cwd(),
      encoding: "utf8",
      timeout,
      maxBuffer,
      env: {
        ...process.env,
        AURELIUS_EVENT: eventName,
        AURELIUS_SITE: siteRoot || "",
        AURELIUS_OUTPUT: outputDirectory || "",
      },
    });

    const timedOut = proc.error?.code === "ETIMEDOUT";
    const bufferExceeded = proc.error?.code === "ENOBUFS";
    const ok = proc.status === 0 && !proc.error;

    const record = {
      event: eventName,
      command,
      veto,
      exitCode: proc.status ?? 1,
      stdout: proc.stdout || "",
      stderr: proc.stderr || "",
      ok,
      ...(proc.signal ? { signal: proc.signal } : {}),
      ...(timedOut ? { timedOut: true } : {}),
      ...(bufferExceeded ? { bufferExceeded: true } : {}),
      ...(proc.error ? { error: proc.error.code || proc.error.message } : {}),
    };
    results.push(record);

    if (!record.ok) {
      const headline = timedOut
        ? `Hook "${command}" timed out after ${timeout}ms on ${eventName}.`
        : bufferExceeded
          ? `Hook "${command}" exceeded maxBuffer (${maxBuffer} bytes) on ${eventName}.`
          : proc.error
            ? `Hook "${command}" failed to run on ${eventName} (${proc.error.code || proc.error.message}).`
            : `Hook "${command}" failed on ${eventName} (exit ${record.exitCode}).`;
      const detail = [
        headline,
        record.stdout.trim(),
        record.stderr.trim(),
      ].filter(Boolean).join("\n");
      if (veto) {
        throw new Error(detail);
      }
      process.stderr.write("[aurelius hook warning] " + detail + "\n");
    }
  }

  return results;
}
