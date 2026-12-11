import { ref, onUnmounted } from "vue";
import { createApi, isRequestCancelled } from "../api.js";
import { isJobActive } from "../job-state.js";

export function useCommands({ options, live, job, refreshStatus, appendLog }) {
  const { stack, obs, uis, openBrowsers, topology, activeTopology, duration, confirmFull } =
    options;
  const { liveRate, sliderRiders, sliderDrivers } = live;
  const { post, dispose } = createApi();
  const busy = ref(false);
  const actionError = ref("");
  const wipeToken = ref("");
  const followService = ref("");
  const confirmStop = ref(false);
  onUnmounted(dispose);
  async function runJob(work) {
    if (busy.value) return;
    actionError.value = "";
    busy.value = true;
    try {
      await work();
    } catch (e) {
      if (isRequestCancelled(e)) return;
      actionError.value = e.message;
      appendLog({ t: Date.now(), stream: "job", line: actionError.value });
    } finally {
      await refreshStatus();
      busy.value = false;
    }
  }

  async function launch() {
    await runJob(() =>
      post("/api/go", {
        stack: stack.value,
        obs: obs.value,
        uis: uis.value,
        openBrowsers: openBrowsers.value,
        topology: topology.value,
      }),
    );
  }

  async function startLive() {
    await runJob(() =>
      post("/api/traffic", {
        kind: "live",
        topology: activeTopology.value,
        rate: liveRate.value,
        riders: sliderRiders.value,
        drivers: sliderDrivers.value,
      }),
    );
  }

  async function runScenario({ id, seed, captureProfile }) {
    if (duration.value !== "quick" && !confirmFull.value) {
      actionError.value =
        "Confirm the full duration before starting the scenario.";
      return;
    }
    await runJob(() =>
      post("/api/traffic", {
        kind: "scenario",
        topology: activeTopology.value,
        quick: duration.value === "quick",
        confirmFull: confirmFull.value,
        id,
        seed,
        captureProfile,
      }),
    );
  }

  const confirmReset = ref(false);
  function requestAction(name) {
    if (name === "reset") confirmReset.value = true;
    else action(name);
  }
  async function resetFixtures() {
    confirmReset.value = false;
    await action("reset");
  }
  async function action(name, extra = {}) {
    await runJob(() =>
      post("/api/action", {
        action: name,
        topology: activeTopology.value ?? topology.value,
        quick: duration.value === "quick",
        ...extra,
      }),
    );
  }

  async function stopJob() {
    await runJob(() => post("/api/stop", {}));
  }

  function toggleLogs() {
    if (job.value.logFollow) runJob(() => post("/api/logs/stop", {}));
    else
      runJob(() => post("/api/logs/follow", { service: followService.value }));
  }

  function wipe() {
    action("down", { wipe: true, confirm: wipeToken.value });
    wipeToken.value = "";
  }

  async function confirmStopBenchmark() {
    confirmStop.value = false;
    await runJob(async () => {
      if (isJobActive(job.value) || job.value.cleanupPending) {
        await post("/api/stop", {});
      }
      await post("/api/action", { action: "down", topology: activeTopology.value ?? topology.value });
    });
  }

  return {
    busy,
    actionError,
    wipeToken,
    followService,
    confirmStop,
    confirmReset,
    launch,
    startLive,
    runScenario,
    requestAction,
    resetFixtures,
    stopJob,
    toggleLogs,
    wipe,
    confirmStopBenchmark,
  };
}
