<script setup>
import { ref } from "vue";
import PaneTabs from "./PaneTabs.vue";
import RidersView from "./RidersView.vue";
import DriversView from "./DriversView.vue";
import LifecycleView from "./LifecycleView.vue";

defineProps({
  riders: { type: Array, default: () => [] },
  ridersError: { type: String, default: "" },
  drivers: { type: Array, default: () => [] },
  driversError: { type: String, default: "" },
});

const riderFilter = defineModel("riderFilter", {
  type: String,
  default: "live",
});
const driverFilter = defineModel("driverFilter", {
  type: String,
  default: "live",
});

const PANES = [
  { id: "riders", label: "Riders" },
  { id: "drivers", label: "Drivers" },
  { id: "lifecycle", label: "Lifecycle" },
];

const pane = ref("riders");
</script>

<template>
  <section class="panel view-panel tabbed-panel">
    <PaneTabs
      v-model="pane"
      id-prefix="city"
      label="City views"
      :panes="PANES"
    />
    <div
      v-show="pane === 'riders'"
      id="city-panel-riders"
      class="pane"
      role="tabpanel"
      aria-labelledby="city-tab-riders"
    >
      <RidersView
        :riders="riders"
        :error="ridersError"
        v-model:filter="riderFilter"
      />
    </div>
    <div
      v-show="pane === 'drivers'"
      id="city-panel-drivers"
      class="pane"
      role="tabpanel"
      aria-labelledby="city-tab-drivers"
    >
      <DriversView
        :drivers="drivers"
        :error="driversError"
        v-model:filter="driverFilter"
      />
    </div>
    <div
      v-show="pane === 'lifecycle'"
      id="city-panel-lifecycle"
      class="pane"
      role="tabpanel"
      aria-labelledby="city-tab-lifecycle"
    >
      <p v-if="ridersError || driversError" class="hint error" role="status">
        {{ ridersError || driversError }}. Counts are unavailable.
      </p>
      <LifecycleView v-else :riders="riders" :drivers="drivers" />
    </div>
  </section>
</template>
