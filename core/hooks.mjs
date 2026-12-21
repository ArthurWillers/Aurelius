import { spawnSync } from "node:child_process";

/**
 * Execute external project commands configured under `config.hooks[event]`.
 * Non-zero exits are always reported with command output and exit code.
 * Only hooks with explicit `veto: true` abort the operation.
 */
export function runHooks(eventName, config, { siteRoot, outputDirectory = "" } = {}) {
  const entries = config?.hooks?.[eventName];
  if (!Array.isArray(entries) || !entries.length) return [];

  const results = [];
  for (const entry of entries) {
    const command = typeof entry === "string" ? entry : entry?.command;
    const veto = typeof entry === "object" && entry?.veto === true;
    if (!command || typeof command !== "string") continue;

    const proc = spawnSync(command, {
      shell: true,
      cwd: siteRoot || process.cwd(),
      encoding: "utf8",
      env: {
        ...process.env,
        AURELIUS_EVENT: eventName,
        AURELIUS_SITE: siteRoot || "",
        AURELIUS_OUTPUT: outputDirectory || "",
      },
    });

    const record = {
      event: eventName,
      command,
      veto,
      exitCode: proc.status ?? 1,
      stdout: proc.stdout || "",
      stderr: proc.stderr || "",
      ok: proc.status === 0,
    };
    results.push(record);

    if (!record.ok) {
      const detail = [
        `Hook "${command}" failed on ${eventName} (exit ${record.exitCode}).`,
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
