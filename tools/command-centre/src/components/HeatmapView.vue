<script setup>
import { computed } from "vue";

const props = defineProps({
  cells: { type: Array, default: () => [] },
  error: { type: String, default: "" },
  maxRps: { type: Number, default: 0 },
});

function dashLabel(name) {
  if (name === "api-gateway") return "gateway";
  return name.replace(/-service$/, "");
}

function formatRps(n) {
  if (!n || n < 0.05) return "idle";
  if (n < 10) return `${n.toFixed(1)}/s`;
  return `${Math.round(n)}/s`;
}

const stackDown = computed(
  () =>
    !props.error && props.cells.length > 0 && props.cells.every((c) => c.state === "absent"),
);
const peakLabel = computed(() =>
  props.maxRps < 0.05 ? "idle" : formatRps(props.maxRps),
);
const tiles = computed(() =>
  props.cells.map((cell) => {
    const rps = props.error
      ? "unavailable"
      : cell.up
        ? formatRps(cell.rps)
        : "down";
    const name = dashLabel(cell.service);
    return {
      service: cell.service,
      state: cell.state,
      name,
      rps,
      href: `http://127.0.0.1:3000/d/refmsbench-svc-${cell.service}`,
      label: `${name}: ${rps}, ${cell.state}. Open Grafana in a new tab`,
      className: { down: !cell.up, hot: cell.up && cell.intensity > 0.55 },
      style: cell.up
        ? {
            background: `color-mix(in srgb, var(--heat-hot) ${Math.round(cell.intensity * 18)}%, var(--heat-idle))`,
          }
        : { background: "color-mix(in srgb, var(--muted) 28%, var(--well))" },
    };
  }),
);
</script>

<template>
  <section class="panel view-panel" aria-labelledby="services-heading">
    <h2 id="services-heading">Services</h2>
    <div class="panel-body">
      <p class="hint">
        Activity from Prometheus request, gRPC, and broker rates over the last
        minute. Greener is busier. Grey is idle. Down services sit in the muted
        cells.
      </p>
      <p v-if="stackDown" class="hint">
        Stack is down. Open Stack and launch the benchmark.
      </p>
      <p v-if="error" class="hint" role="status">
        {{ error }} — data may be incomplete.
      </p>
      <ul class="heatmap">
        <li v-for="tile in tiles" :key="tile.service">
          <a
            class="heat-cell"
            :class="tile.className"
            :style="tile.style"
            :href="tile.href"
            :aria-label="tile.label"
            target="_blank"
            rel="noopener noreferrer"
          >
            <span class="heat-name">{{ tile.name }}</span>
            <span class="heat-rps">{{ tile.rps }}</span>
            <span class="heat-meta">{{ tile.state }}</span>
          </a>
        </li>
      </ul>
      <p class="hint">
        Peak {{ error ? "unavailable" : peakLabel }} · click a cell for Grafana
      </p>
    </div>
  </section>
</template>
