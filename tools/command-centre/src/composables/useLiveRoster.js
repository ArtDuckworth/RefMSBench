import { ref, computed, watch, onUnmounted } from "vue";
import { createApi, singleFlight, isRequestCancelled } from "../api.js";
import {
  sizeRoster,
  CEILING_FACTOR,
} from "../../../../src/workloads/k6/live-sizing.mjs";
export function useLiveRoster() {
  const { getJson, post, dispose } = createApi();
  let applying = false;
  let applyAgain = false;
  let rosterVersion = 0;
  // Before launch, sliders follow demand until the operator overrides them.
  const liveRate = ref(1);
  const sizing = computed(() => ({
    ...sizeRoster({
      rate: liveRate.value,
      timeScale: 0.05,
      signupsPerMinute: 1,
    }),
    ceilingFactor: CEILING_FACTOR,
  }));
  const sliderRiders = ref(sizing.value.riders);
  const sliderDrivers = ref(sizing.value.drivers);
  const rosterTouched = ref(false);
  const roster = ref({ running: false, active: {}, ceiling: {}, applied: {} });
  const rosterError = ref("");
  let rosterApplyTimer = null;

  // A running workload can only activate accounts it registered at startup.
  const riderMax = computed(() =>
    roster.value.running ? roster.value.ceiling.riders : 4000,
  );
  const driverMax = computed(() =>
    roster.value.running ? roster.value.ceiling.drivers : 2000,
  );
  const rosterIsAuto = computed(
    () => !rosterTouched.value && !roster.value.running,
  );
  const driversSettling = computed(
    () =>
      roster.value.running &&
      roster.value.applied.drivers !== roster.value.active.drivers,
  );

  watch(sizing, (data) => {
    if (rosterIsAuto.value) {
      sliderRiders.value = data.riders;
      sliderDrivers.value = data.drivers;
    }
  });

  const refreshRoster = singleFlight(async () => {
    if (applying) return;
    const version = rosterVersion;
    try {
      const data = await getJson("/api/live/roster");
      if (version !== rosterVersion) return;
      const wasRunning = roster.value.running;
      roster.value = data;
      rosterError.value = data.error || "";
      // A run has just published its roster: adopt it, so the sliders show the
      // population that is actually out there rather than what was asked for.
      if (data.running && !wasRunning) {
        sliderRiders.value = data.active.riders;
        sliderDrivers.value = data.active.drivers;
      }
    } catch (error) {
      if (isRequestCancelled(error) || version !== rosterVersion) return;
      rosterError.value = "Roster unavailable. Values may be out of date.";
    }
  });

  /** Debounced, because a dragged slider fires on every step. */
  function onRosterInput() {
    rosterVersion++;
    rosterTouched.value = true;
    if (!roster.value.running) {
      return;
    }
    clearTimeout(rosterApplyTimer);
    rosterApplyTimer = setTimeout(applyRoster, 250);
  }

  async function applyRoster() {
    if (applying) {
      applyAgain = true;
      return;
    }
    applying = true;
    const version = ++rosterVersion;
    try {
      const data = await post("/api/live/roster", {
        riders: sliderRiders.value,
        drivers: sliderDrivers.value,
      });
      roster.value = data;
      if (version === rosterVersion) {
        sliderRiders.value = data.active.riders;
        sliderDrivers.value = data.active.drivers;
      }
      rosterError.value = "";
    } catch (e) {
      if (isRequestCancelled(e)) return;
      rosterError.value = String(e.message);
    } finally {
      applying = false;
      if (applyAgain) {
        applyAgain = false;
        applyRoster();
      }
    }
  }

  function resetRosterToAuto() {
    clearTimeout(rosterApplyTimer);
    rosterVersion++;
    rosterTouched.value = false;
    sliderRiders.value = sizing.value.riders;
    sliderDrivers.value = sizing.value.drivers;
    if (roster.value.running) {
      applyRoster();
    }
  }

  onUnmounted(() => {
    clearTimeout(rosterApplyTimer);
    applyAgain = false;
    dispose();
  });
  return {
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
  };
}
