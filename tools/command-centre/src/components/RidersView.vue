<script setup>
import { computed } from "vue";
import Segmented from "./Segmented.vue";
import { formatElapsed } from "../duration.js";

const props = defineProps({
  riders: { type: Array, default: () => [] },
  error: { type: String, default: "" },
});
const filter = defineModel("filter", { type: String, default: "live" });

const rows = computed(() => (filter.value === "live" ? props.riders.filter((r) => r.live) : props.riders));
</script>

<template>
  <div class="panel-body">
    <div class="view-toolbar">
      <p class="hint">
        These are live timers, not historical durations. Waiting starts at the ride request;
        trip time starts when the driver starts the ride. “—” means the timer does not apply or
        its timestamp is unavailable. Stale rides are excluded from Live without changing their status.
      </p>
      <Segmented
        v-model="filter"
        label="Rider filter"
        :options="[
          { value: 'live', label: 'Live' },
          { value: 'all', label: 'All' },
        ]"
      />
    </div>
    <p v-if="error" class="hint" role="alert">{{ error }}</p>
    <div class="fleet-wrap">
      <table class="fleet riders">
        <caption class="sr-only">Riders from the user point of view</caption>
        <thead>
          <tr>
            <th scope="col">Rider</th>
            <th scope="col">Status</th>
            <th scope="col">Live waiting</th>
            <th scope="col">Live trip</th>
            <th scope="col">Driver</th>
            <th scope="col">Ride</th>
            <th scope="col">Payment</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.passengerId">
            <td>
              <div>{{ row.displayName || row.passengerId }}</div>
              <div v-if="row.displayName" class="hint">{{ row.passengerId }}</div>
            </td>
            <td>
              <span class="phase" :class="row.phase.replace(/\s+/g, '-')">{{ row.phase }}</span>
              <span v-if="row.stale" class="phase stale">stale</span>
            </td>
            <td class="ports">{{ formatElapsed(row.waitMs) }}</td>
            <td class="ports">{{ formatElapsed(row.tripMs) }}</td>
            <td class="ports">{{ row.driverId || "—" }}</td>
            <td class="ports">{{ row.rideId || "—" }}</td>
            <td>{{ row.paymentStatus || "—" }}</td>
          </tr>
          <tr v-if="rows.length === 0">
            <td colspan="7" class="hint">
              {{
                error
                  ? "No rider data."
                  : filter === "live"
                    ? "No live rides. Launch on Stack, start live traffic on Traffic, or switch to All."
                    : "No passengers yet."
              }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
