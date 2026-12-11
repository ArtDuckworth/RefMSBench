<script setup>
import { computed } from "vue";

const props = defineProps({
  riders: { type: Array, default: () => [] },
  drivers: { type: Array, default: () => [] },
});

function count(rows, key, value) {
  return rows.filter((r) => r[key] === value).length;
}

function lists(road) {
  const rows = [{ tag: "ol", cls: "road", items: road.steps }];
  if (road.sides.length) rows.push({ tag: "ul", cls: "road-sides", items: road.sides });
  return rows;
}

const roads = computed(() => [
  {
    title: "Passenger",
    intro: "Identity login is separate. A passenger may request a ride only while the profile is active. The ride overlay is the live road.",
    steps: [
      { id: "idle", via: "no live ride", n: count(props.riders, "phase", "idle") },
      { id: "matching", via: "create ride → requested", n: count(props.riders, "phase", "matching") },
      { id: "assigned", via: "match result → accepted", n: count(props.riders, "phase", "assigned") },
      { id: "on trip", via: "driver start → started", n: count(props.riders, "phase", "on trip") },
      { id: "completed", via: "driver complete", n: count(props.riders, "phase", "completed") },
    ],
    sides: [
      { id: "no match", via: "matching budget exhausted", n: count(props.riders, "phase", "no match") },
      { id: "cancelled", via: "rider cancel before start", n: count(props.riders, "phase", "cancelled") },
    ],
  },
  {
    title: "Driver",
    intro: "Public API may only set available or unavailable. Matching writes reserved and on_ride.",
    steps: [
      { id: "unavailable", via: "offline", n: count(props.drivers, "availability", "unavailable") },
      { id: "available", via: "online / released", n: count(props.drivers, "availability", "available") },
      { id: "reserved", via: "matching reserve", n: count(props.drivers, "availability", "reserved") },
      { id: "on_ride", via: "same reservation starts", n: count(props.drivers, "availability", "on_ride") },
    ],
    sides: [],
  },
  {
    title: "Ride",
    intro: "Paper created maps to requested; in progress maps to started. Terminal: matching_failed, cancelled, completed.",
    steps: [
      { id: "requested", via: "create + match command", n: count(props.riders, "rideStatus", "requested") },
      { id: "accepted", via: "matched result", n: count(props.riders, "rideStatus", "accepted") },
      { id: "started", via: "driver start", n: count(props.riders, "rideStatus", "started") },
      { id: "completed", via: "complete + fare + pay", n: count(props.riders, "rideStatus", "completed") },
    ],
    sides: [
      { id: "matching_failed", via: "no-match result", n: count(props.riders, "rideStatus", "matching_failed") },
      { id: "cancelled", via: "from requested or accepted", n: count(props.riders, "rideStatus", "cancelled") },
    ],
  },
  {
    title: "Payment",
    intro: "Substate of the ride. Final authorize is synchronous on complete. Confirm is async only from confirmation_pending.",
    steps: [
      { id: "not_started", via: "until complete", n: count(props.riders, "paymentStatus", "not_started") },
      { id: "confirmation_pending", via: "authorize accepted", n: count(props.riders, "paymentStatus", "confirmation_pending") },
      { id: "confirmed", via: "payment.result confirmed", n: count(props.riders, "paymentStatus", "confirmed") },
    ],
    sides: [{ id: "failed", via: "decline or confirm fail", n: count(props.riders, "paymentStatus", "failed") }],
  },
]);
</script>

<template>
  <div class="panel-body" tabindex="0" role="region" aria-label="Lifecycle counts">
    <p class="hint">
      Roads from the v1 state machines. Counts are live from the admin lists (rides capped at 100). Matching’s own
      workflow (<code>received → candidate_reserved → offer_pending → matched | no_match</code>) is not listed here —
      it has no admin roster.
    </p>
    <article v-for="road in roads" :key="road.title" class="road-block">
      <h3>{{ road.title }}</h3>
      <p class="hint">{{ road.intro }}</p>
      <component
        v-for="group in lists(road)"
        :key="group.cls"
        :is="group.tag"
        :class="group.cls"
      >
        <li v-for="step in group.items" :key="step.id">
          <span class="road-id">{{ step.id }}</span>
          <span class="road-n" :class="{ hot: step.n > 0 }">{{ step.n }}</span>
          <span class="hint">{{ step.via }}</span>
        </li>
      </component>
    </article>
  </div>
</template>
