import { readFile, readdir, lstat, unlink, rmdir } from "node:fs/promises";
import path from "node:path";
import { REPO_ROOT } from "./config.mjs";
import { execFile } from "node:child_process";

function command(file, args, timeout = 8000) {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { timeout, maxBuffer: 256 * 1024 },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      },
    );
  });
}

const docker = (args, timeout) => command("docker", args, timeout);

export async function scenarioLockContext() {
  const output = await command("bash", [
    "-c", 'set -e; source "$1"; workload_lock_path; workload_process_namespace',
    "scenario-lock", path.join(REPO_ROOT, "src/scripts/common/ownership.sh"),
  ]);
  const [directory, namespace, ...extra] = output.trimEnd().split("\n");
  if (!path.isAbsolute(directory || "") || !namespace || extra.length)
    throw new Error("Scenario lock helper returned invalid ownership context.");
  return { directory, namespace };
}

export async function scoredGeneratorRunning() {
  const running = await docker([
    "ps",
    "--filter",
    "name=^/refmsbench-k6$",
    "--format",
    "{{.Names}}",
  ]);
  return running.trim().split(/\r?\n/).includes("refmsbench-k6");
}

export async function requireIdleGenerator() {
  const running = await docker([
    "ps",
    "--filter",
    "name=^/refmsbench-k6(-live)?$",
    "--format",
    "{{.Names}}",
  ]);
  if (running.trim())
    throw new Error(
      "A benchmark generator is already running. Stop it with its owning operator first.",
    );
}

export async function stopOwnedGenerator(name, runId) {
  let env;
  try {
    env = JSON.parse(
      await docker(["inspect", "--format", "{{json .Config.Env}}", name]),
    );
  } catch (error) {
    if (/No such (object|container)/i.test(error.message)) return;
    throw error;
  }
  if (!Array.isArray(env) || !env.includes(`RUN_ID=${runId}`)) return;
  await docker(["stop", "-t", "45", name], 50000);
}

// Run only after the command child has exited. Never remove a different run's lock.
export async function releaseScenarioLock(
  runId,
  directory,
  repoRoot = REPO_ROOT,
) {
  const context = await scenarioLockContext();
  directory ??= context.directory;
  const ownerFile = path.join(directory, "owner");
  let original;
  try {
    if ((await lstat(directory)).isSymbolicLink() || (await lstat(ownerFile)).isSymbolicLink())
      return;
    original = await readFile(ownerFile, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  const owner = original.trimEnd().split("\t");
  if (owner.length !== 4 || owner[1] !== runId || owner[2] !== repoRoot ||
      owner[3] !== context.namespace || !/^[1-9]\d*$/.test(owner[0]))
    return;
  try {
    process.kill(Number(owner[0]), 0);
    throw new Error(
      "Cancelled scenario process still holds its lock; retry cleanup after it exits.",
    );
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
  const entries = await readdir(directory);
  if (entries.length !== 1 || entries[0] !== "owner")
    throw new Error("Scenario lock contains unexpected files; preserving it for inspection.");
  if (await readFile(ownerFile, "utf8") !== original)
    throw new Error("Scenario lock ownership changed; preserving it for inspection.");
  await unlink(ownerFile);
  await rmdir(directory);
}
