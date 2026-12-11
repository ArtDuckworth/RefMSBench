import { initialJob, transitionJob, isJobActive } from "../src/job-state.js";
import { composeInvocation } from "./compose.mjs";
import { randomUUID } from "node:crypto";
import {
  requireIdleGenerator,
  stopOwnedGenerator,
  releaseScenarioLock,
} from "./workload.mjs";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { REPO_ROOT, MAKE } from "./config.mjs";

const MAKE_TARGETS = new Set([
  "obs",
  "uis",
  "up",
  "health",
  "open-uis",
  "scenario",
  "run-bundle",
  "live",
  "down",
  "doctor",
  "smoke",
  "reset",
  "obs-proof",
]);

export function createJobs({ pushLog, broadcast }) {
  let job = initialJob(randomUUID());
  let makeChild = null;
  let logChild = null;
  let runToken = 0;
  let workload = null;

  function jobPublic() {
    return {
      ...job,
      running: isJobActive(job),
      logFollow: Boolean(logChild),
    };
  }

  function updateJob(event) {
    job = transitionJob(job, event);
    broadcast("job", jobPublic());
  }

  function killGroup(child) {
    if (!child || !child.pid) {
      return;
    }
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      try {
        child.kill("SIGTERM");
      } catch {
        /* gone */
      }
    }
  }

  function spawnMake(target, extraEnv) {
    return new Promise((resolve) => {
      if (!MAKE_TARGETS.has(target)) {
        pushLog(`refused unknown target ${target}`, "job");
        resolve(1);
        return;
      }
      const env = { ...process.env, WIPE: "0", QUICK: "1", OPEN: "0" };
      for (const [k, v] of Object.entries(extraEnv || {})) {
        if (v === undefined || v === null || v === "") {
          continue;
        }
        env[k] = String(v);
      }
      const shown = Object.entries(extraEnv || {})
        .filter(([, v]) => v !== undefined && v !== null && v !== "")
        .map(([k, v]) => `${k}=${v}`)
        .join(" ");
      pushLog(`$ ${shown ? shown + " " : ""}make ${target}`, "job");
      const child = spawn(MAKE, [target], {
        cwd: REPO_ROOT,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      });
      makeChild = child;
      pipeLogs(child, "job");
      child.on("close", (code) => {
        if (makeChild === child) {
          makeChild = null;
        }
        resolve(code == null ? 1 : code);
      });
      child.on("error", (err) => {
        pushLog(err.message, "job");
        if (makeChild === child) {
          makeChild = null;
        }
        resolve(1);
      });
    });
  }

  function pipeLogs(child, stream) {
    for (const input of [child.stdout, child.stderr]) {
      createInterface({ input, crlfDelay: Infinity }).on("line", (line) => {
        if (line) pushLog(line, stream);
      });
    }
  }

  // Reserve synchronously, after the complete request is validated.
  let activeRun = null;
  let stopping = null;
  function runRecipe(steps, kind) {
    if (activeRun || stopping || job.cleanupPending)
      throw Object.assign(new Error("a job is already running"), {
        status: 409,
      });
    const token = ++runToken;
    workload =
      kind === "live" || kind === "scenario"
        ? {
            name: kind === "live" ? "refmsbench-k6-live" : "refmsbench-k6",
            runId: `cc-${randomUUID()}`,
          }
        : null;
    if (workload) {
      const { runId } = workload;
      steps = steps.map(step => {
        const env = { ...step.env, RUN_ID: runId };
        if (step.target !== "run-bundle") return { ...step, env };
        const output = `artifacts/bundles/${runId}/${env.INPUT_PROFILE}`;
        return { ...step, label: output, env: { ...env, OUT: output, LAST_RUN: `artifacts/k6-${runId}/run.env` } };
      });
    }
    updateJob({
      type: "start",
      kind,
      recipe: steps.map((step) => step.label || step.target),
    });
    activeRun = executeRecipe(steps, token).finally(() => {
      activeRun = null;
    });
  }

  async function executeRecipe(steps, token) {
    let code = 0;
    try {
      if (workload) await requireIdleGenerator();
      for (const step of steps) {
        if (token !== runToken) break;
        code = await spawnMake(step.target, step.env);
        if (code !== 0) break;
      }
    } catch (error) {
      code = 1;
      pushLog(error.message, "job");
    }
    if (token !== runToken) return;
    updateJob({ type: "finish", code });
    pushLog(code === 0 ? "job OK" : `job failed (exit ${code})`, "job");
  }

  function stopMake() {
    if (stopping) return stopping;
    if (!isJobActive(job) && !job.cleanupPending) return Promise.resolve();
    // Only cancel this command centre's active workload, never idle external traffic.
    runToken += 1;
    updateJob({ type: "stop" });
    stopping = finishStop().finally(() => {
      stopping = null;
    });
    return stopping;
  }

  async function finishStop() {
    const child = makeChild;
    killGroup(child);
    const deadline = setTimeout(() => {
      if (!child?.pid) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        /* process already exited */
      }
    }, 5000);
    try {
      if (workload) {
        try {
          await stopOwnedGenerator(workload.name, workload.runId);
        } catch (error) {
          pushLog(`Traffic cleanup failed: ${error.message}`, "job");
          throw error;
        }
      }
      await activeRun;
      if (workload?.name === "refmsbench-k6")
        await releaseScenarioLock(workload.runId);
      workload = null;
      pushLog("job stopped; stack remains under operator control", "job");
      updateJob({ type: "stopped" });
    } catch (error) {
      await activeRun;
      updateJob({ type: "cleanupFailed" });
      throw error;
    } finally {
      clearTimeout(deadline);
    }
  }

  function startLogFollow(service) {
    stopLogFollow();
    const args = ["logs", "-f", "--tail", "100"];
    if (service) {
      args.push(service);
    }
    pushLog(
      service ? `following logs: ${service}` : "following logs: all services",
      "compose",
    );
    const call = composeInvocation(args);
    const child = spawn(call.command, call.args, {
      ...call.options,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    logChild = child;
    pipeLogs(child, "compose");
    child.on("error", (error) => {
      pushLog(error.message, "compose");
      if (logChild === child) logChild = null;
      updateJob({ type: "logs", following: Boolean(logChild) });
    });
    child.on("close", () => {
      if (logChild === child) {
        logChild = null;
        updateJob({ type: "logs", following: false });
      }
    });
    updateJob({ type: "logs", following: true });
  }

  function stopLogFollow() {
    if (!logChild) {
      return;
    }
    killGroup(logChild);
    logChild = null;
    updateJob({ type: "logs", following: false });
  }

  return { jobPublic, runRecipe, stopMake, startLogFollow, stopLogFollow };
}
