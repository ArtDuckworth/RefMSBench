import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm, access, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { once } from "node:events";
import { promisify } from "node:util";
import { releaseScenarioLock, scenarioLockContext } from "../server/workload.mjs";
import { REPO_ROOT } from "../server/config.mjs";

const exec = promisify(execFile);
const namespace = (await scenarioLockContext()).namespace;
const repo = path.join(REPO_ROOT, "checkout with spaces");
const record = (pid, run = "ours", checkout = repo, scope = namespace) =>
  `${pid}\t${run}\t${checkout}\t${scope}\n`;

async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "cc lock "));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const child = spawn(process.execPath, ["-e", "process.exit(0)"]);
  await once(child, "exit");
  return { directory, owner: path.join(directory, "owner"), deadPid: child.pid };
}

test("scenario lock context uses the shared helper and explicit root with spaces", async (t) => {
  const { directory } = await fixture(t);
  const previous = process.env.REFMSBENCH_SCENARIO_LOCK_ROOT;
  process.env.REFMSBENCH_SCENARIO_LOCK_ROOT = directory;
  try {
    const context = await scenarioLockContext();
    assert.equal(path.dirname(context.directory), directory);
    assert.equal(context.namespace, namespace);
    const expected = await exec("bash", ["-c", 'source "$1"; workload_lock_path',
      "scenario-lock", path.join(REPO_ROOT, "src/scripts/common/ownership.sh")]);
    assert.equal(context.directory, expected.stdout.trimEnd());
  } finally {
    if (previous === undefined) delete process.env.REFMSBENCH_SCENARIO_LOCK_ROOT;
    else process.env.REFMSBENCH_SCENARIO_LOCK_ROOT = previous;
  }
});

test("owned cleanup preserves a live process and removes its dead process lock", async (t) => {
  const { directory, owner, deadPid } = await fixture(t);
  await writeFile(owner, record(process.pid));
  await assert.rejects(releaseScenarioLock("ours", directory, repo), /still holds/);
  assert.equal(await readFile(owner, "utf8"), record(process.pid));
  await writeFile(owner, record(deadPid));
  await releaseScenarioLock("ours", directory, repo);
  await assert.rejects(access(directory), /ENOENT/);
});

test("foreign run, checkout and process namespace ownership is preserved", async (t) => {
  const { directory, owner, deadPid } = await fixture(t);
  for (const value of [record(deadPid, "other-run"), record(deadPid, "ours", repo + "/other"),
    record(deadPid, "ours", repo, "foreign-namespace")]) {
    await writeFile(owner, value);
    await releaseScenarioLock("ours", directory, repo);
    assert.equal(await readFile(owner, "utf8"), value);
  }
});

test("unexpected lock files preserve the owner and block cleanup", async (t) => {
  const { directory, owner, deadPid } = await fixture(t);
  await writeFile(owner, record(deadPid));
  await writeFile(path.join(directory, "owner 2"), "unknown");
  await assert.rejects(releaseScenarioLock("ours", directory, repo), /unexpected files/);
  assert.equal(await readFile(owner, "utf8"), record(deadPid));
  assert.equal(await readFile(path.join(directory, "owner 2"), "utf8"), "unknown");
});

test("malformed or legacy owner records are preserved", async (t) => {
  const { directory, owner, deadPid } = await fixture(t);
  for (const value of [`${deadPid} ours\n`, `${deadPid}\tours\t${repo}\n`, record(0)]) {
    await writeFile(owner, value);
    await releaseScenarioLock("ours", directory, repo);
    assert.equal(await readFile(owner, "utf8"), value);
  }
});

test("symlinked lock or owner is never removed", async (t) => {
  const { directory, owner, deadPid } = await fixture(t);
  const target = path.join(directory, "target");
  await writeFile(target, record(deadPid));
  await symlink(target, owner);
  await releaseScenarioLock("ours", directory, repo);
  assert.equal(await readFile(owner, "utf8"), record(deadPid));
  const link = directory + "-link";
  t.after(() => rm(link, { force: true }));
  await symlink(directory, link);
  await releaseScenarioLock("ours", link, repo);
  await access(link);
});

test("a dead Bash scenario owner is released through the default shared path", async (t) => {
  const { directory } = await fixture(t);
  const previous = process.env.REFMSBENCH_SCENARIO_LOCK_ROOT;
  process.env.REFMSBENCH_SCENARIO_LOCK_ROOT = directory;
  try {
    await exec("bash", ["-c", 'set -euo pipefail; source "$1"; workload_claim_lock',
      "scenario-lock", path.join(REPO_ROOT, "src/scripts/common/ownership.sh")], {
      env: { ...process.env, RUN_ID: "ours", REPO_ROOT },
    });
    const { directory: lock } = await scenarioLockContext();
    await access(path.join(lock, "owner"));
    await releaseScenarioLock("ours");
    await assert.rejects(access(lock), /ENOENT/);
  } finally {
    if (previous === undefined) delete process.env.REFMSBENCH_SCENARIO_LOCK_ROOT;
    else process.env.REFMSBENCH_SCENARIO_LOCK_ROOT = previous;
  }
});
