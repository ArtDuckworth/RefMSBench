import { ref, onUnmounted } from "vue";
import { createApi, singleFlight, isRequestCancelled } from "../api.js";
import { initialJob, createJobReceiver } from "../job-state.js";

export function useSnapshots({ view, updatesPaused }) {
  const { getJson, dispose } = createApi();
  const job = ref(initialJob(null));
  const services = ref([]),
    known = ref([]),
    lastRun = ref(null),
    help = ref("");
  const activeTopology = ref(null);
  const composeError = ref(""),
    statusKnown = ref(false);
  const heatmap = ref({ cells: [], error: "", maxRps: 0 });
  const riderView = ref({ riders: [], error: "" });
  const driverView = ref({ drivers: [], error: "" });
  onUnmounted(dispose);
  const receive = createJobReceiver(job.value);
  function acceptJob(incoming) {
    job.value = receive(incoming);
  }

  const refreshStatus = singleFlight(async () => {
    try {
      const data = await getJson("/api/status");
      statusKnown.value = true;
      acceptJob(data.job);
      lastRun.value = data.lastRun;
      known.value = data.services || [];
      services.value = data.compose?.services || [];
      composeError.value = data.compose?.error || "";
      activeTopology.value = composeError.value ? null : data.compose?.activeTopology ?? null;
    } catch (error) {
      if (isRequestCancelled(error)) return;
      statusKnown.value = false;
      activeTopology.value = null;
      composeError.value =
        "Command centre API unreachable. Status may be out of date.";
    }
  });

  const refreshHeatmap = singleFlight(() => getJson("/api/views/heatmap"));
  const refreshCity = singleFlight(() => getJson("/api/views/city"));
  async function refreshViews() {
    const selected = view.value;
    if (updatesPaused.value || !["city", "services"].includes(selected)) return;
    const current = () => !updatesPaused.value && view.value === selected;
    try {
      if (selected === "services") {
        const data = await refreshHeatmap();
        if (current()) heatmap.value = data;
      }
      if (selected === "city") {
        const data = await refreshCity();
        if (current()) {
          riderView.value = data.riders;
          driverView.value = data.drivers;
        }
      }
    } catch (error) {
      if (isRequestCancelled(error) || !current()) return;
      if (selected === "services") {
        heatmap.value = {
          cells: heatmap.value.cells || [],
          error: "services API unreachable",
          maxRps: 0,
        };
      }
      if (selected === "city") {
        riderView.value = { riders: [], error: "riders API unreachable" };
        driverView.value = { drivers: [], error: "drivers API unreachable" };
      }
    }
  }

  async function refreshHelp() {
    try {
      help.value = (await getJson("/api/help")).help || "";
    } catch (error) {
      if (!isRequestCancelled(error))
        help.value =
          "Help unavailable. Run make help in the public repository.";
    }
  }
  return {
    job,
    services,
    known,
    lastRun,
    help,
    composeError,
    activeTopology,
    statusKnown,
    heatmap,
    riderView,
    driverView,
    acceptJob,
    refreshStatus,
    refreshViews,
    refreshHelp,
  };
}
