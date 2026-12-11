import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { startPolling } from "../api.js";
import { isJobActive } from "../job-state.js";
import { useSnapshots } from "./useSnapshots.js";
import { useCommands } from "./useCommands.js";
import { useTheme } from "./useTheme.js";
import { useJobLog } from "./useJobLog.js";
import { useLiveRoster } from "./useLiveRoster.js";

export function useCommandCentre() {
  const stack = ref(true);
  const obs = ref(true);
  const uis = ref(true);
  const openBrowsers = ref(true);
  const selectedTopology = ref(null);
  const duration = ref("quick");
  const confirmFull = ref(false);
  const { lines, logEl, onLogScroll, appendLog, lineClass, readEvent } =
    useJobLog();
  const view = ref("stack");
  const riderFilter = ref("live");
  const driverFilter = ref("live");
  const stackPane = ref("launch");
  const { theme } = useTheme();

  const {
    liveRate,
    sliderRiders,
    sliderDrivers,
    roster,
    rosterError,
    sizing,
    riderMax,
    driverMax,
    rosterIsAuto,
    driversSettling,
    refreshRoster,
    onRosterInput,
    resetRosterToAuto,
  } = useLiveRoster();

  const updatesPaused = ref(false);
  const snapshots = useSnapshots({ view, updatesPaused });
  const {
    job,
    services,
    composeError,
    activeTopology,
    statusKnown,
    acceptJob,
    refreshStatus,
    refreshViews,
    refreshHelp,
  } = snapshots;
  const lastObservedTopology = ref(null);
  watch(activeTopology, (value) => {
    if (value) lastObservedTopology.value = value;
  }, { flush: "sync" });
  const topology = computed({
    get: () => selectedTopology.value ?? lastObservedTopology.value ?? "v1",
    set: (value) => { selectedTopology.value = value; },
  });
  const commands = useCommands({
    options: { stack, obs, uis, openBrowsers, topology, activeTopology, duration, confirmFull },
    live: { liveRate, sliderRiders, sliderDrivers },
    job,
    refreshStatus,
    appendLog,
  });
  const { busy } = commands;
  let es = null;
  let stopPolling = null;
  const connectionError = ref("");

  const running = computed(
    () => isJobActive(job.value) || job.value.cleanupPending || busy.value,
  );
  const stackReady = computed(() =>
    services.value.some(
      (row) => row.service === "api-gateway" && row.state === "running",
    ),
  );
  const stackUp = computed(() =>
    services.value.some(
      (row) => row.state === "running" || row.state === "restarting",
    ),
  );
  const canTraffic = computed(
    () =>
      statusKnown.value &&
      !composeError.value &&
      stackReady.value &&
      Boolean(activeTopology.value) &&
      !running.value,
  );
  const liveRunning = computed(
    () => job.value.status === "running" && job.value.kind === "live",
  );
  const pillClass = computed(() => {
    if (liveRunning.value) return "running";
    return job.value.status || "idle";
  });
  const pillLabel = computed(() => {
    if (liveRunning.value) return "live";
    if (job.value.status === "running" && job.value.kind === "launch")
      return "launching";
    return job.value.kind ? `${job.value.kind}: ${job.value.status}` : "idle";
  });

  const recipe = computed(() => {
    const steps = [];
    if (obs.value) steps.push("Grafana + Kibana");
    if (uis.value) steps.push("Domain + apps");
    else if (stack.value) steps.push("Domain + infra");
    if (uis.value || stack.value) steps.push("Health");
    if (openBrowsers.value) steps.push("Open browsers");
    return steps;
  });

  const launchEnabled = computed(
    () =>
      statusKnown.value &&
      !composeError.value &&
      !running.value &&
      recipe.value.length > 0,
  );

  watch(uis, (on) => {
    if (on) stack.value = true;
  });

  watch([view, updatesPaused], () => {
    refreshViews();
    if (view.value === "traffic" && !updatesPaused.value) refreshRoster();
  });

  onMounted(() => {
    refreshStatus();
    refreshViews();
    refreshHelp();
    es = new EventSource("/api/events");
    es.addEventListener("log", (ev) => {
      const data = readEvent(ev);
      if (data && !updatesPaused.value) appendLog(data);
    });
    es.onopen = () => {
      connectionError.value = "";
    };
    es.onerror = () => {
      connectionError.value =
        "Live log disconnected; reconnecting. Job status is polled separately.";
    };
    es.addEventListener("job", (ev) => {
      const data = readEvent(ev);
      if (data) acceptJob(data);
    });
    stopPolling = startPolling(async () => {
      if (document.hidden) return;
      await Promise.all([
        refreshStatus(),
        refreshViews(),
        !updatesPaused.value &&
        view.value === "traffic"
          ? refreshRoster()
          : Promise.resolve(),
      ]);
    }, 2000);
  });

  onUnmounted(() => {
    if (es) es.close();
    stopPolling?.();
  });

  return {
    ...snapshots,
    ...commands,
    stack,
    obs,
    uis,
    openBrowsers,
    topology,
    duration,
    confirmFull,
    lines,
    logEl,
    onLogScroll,
    lineClass,
    view,
    riderFilter,
    driverFilter,
    stackPane,
    theme,
    liveRate,
    sliderRiders,
    sliderDrivers,
    roster,
    rosterError,
    sizing,
    riderMax,
    driverMax,
    rosterIsAuto,
    driversSettling,
    onRosterInput,
    resetRosterToAuto,
    running,
    stackReady,
    stackUp,
    canTraffic,
    liveRunning,
    pillClass,
    pillLabel,
    recipe,
    launchEnabled,
    updatesPaused,
    connectionError,
  };
}
