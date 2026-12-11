<script setup>
import { computed } from "vue";
import Segmented from "./Segmented.vue";
import { formatElapsed } from "../duration.js";

const props = defineProps({
  drivers: { type: Array, default: () => [] },
  error: { type: String, default: "" },
});
const filter = defineModel("filter", { type: String, default: "live" });

const rows = computed(() => (filter.value === "live" ? props.drivers.filter((d) => d.live) : props.drivers));
</script>

<template>
  <div class="panel-body">
    <div class="view-toolbar">
      <p class="hint">
        Durable availability from driver-service. <code>reserved</code> is an offer or assignment;
        <code>on_ride</code> starts with the trip. Going offline while reserved only sets desired availability.
        Waiting and trip times are live timers; “—” means they do not apply or a timestamp is unavailable.
      </p>
      <Segmented
        v-model="filter"
        label="Driver filter"
        :options="[
          { value: 'live', label: 'Live' },
          { value: 'all', label: 'All' },
        ]"
      />
    </div>
    <p v-if="error" class="hint" role="alert">{{ error }}</p>
    <div class="fleet-wrap">
      <table class="fleet riders">
        <caption class="sr-only">Drivers and availability</caption>
        <thead>
          <tr>
            <th scope="col">Driver</th>
            <th scope="col">Availability</th>
            <th scope="col">Desired</th>
            <th scope="col">Ride</th>
            <th scope="col">Live waiting</th>
            <th scope="col">Live trip</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.driverId">
            <td>
              <div>{{ row.displayName || row.driverId }}</div>
              <div class="hint">{{ row.driverId }}</div>
            </td>
            <td>
              <span class="phase" :class="row.availability.replace(/_/g, '-')">{{ row.availability }}</span>
              <span v-if="row.stale" class="phase stale">stale</span>
            </td>
            <td class="ports">{{ row.desiredAvailability || "—" }}</td>
            <td class="ports">{{ row.rideId || "—" }}</td>
            <td class="ports">{{ formatElapsed(row.waitMs) }}</td>
            <td class="ports">{{ formatElapsed(row.tripMs) }}</td>
          </tr>
          <tr v-if="rows.length === 0">
            <td colspan="6" class="hint">
              {{
                error
                  ? "No driver data."
                  : filter === "live"
                    ? "No reserved or on-ride drivers. Start live traffic on Traffic, or switch to All."
                    : "No drivers yet."
              }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
