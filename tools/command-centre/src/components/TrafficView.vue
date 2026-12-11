<script setup>
import { computed, ref, watch } from "vue";
import PaneTabs from "./PaneTabs.vue";
import Segmented from "./Segmented.vue";
import ToggleRow from "./ToggleRow.vue";

const props = defineProps({
  stackReady: { type: Boolean, required: true },
  activeTopology: { type: String, default: null },
  canTraffic: { type: Boolean, required: true },
  liveRunning: { type: Boolean, required: true },
  locked: { type: Boolean, required: true },
  roster: { type: Object, required: true },
  rosterIsAuto: { type: Boolean, required: true },
  driversSettling: { type: Boolean, required: true },
  rosterError: { type: String, default: "" },
  sizing: { type: Object, default: null },
  riderMax: { type: Number, required: true },
  driverMax: { type: Number, required: true },
  job: { type: Object, required: true },
  scenarios: { type: Array, required: true },
});

const liveRate = defineModel("liveRate", { type: Number, required: true });
const sliderRiders = defineModel("sliderRiders", {
  type: Number,
  required: true,
});
const sliderDrivers = defineModel("sliderDrivers", {
  type: Number,
  required: true,
});
const duration = defineModel("duration", { type: String, required: true });
const confirmFull = defineModel("confirmFull", {
  type: Boolean,
  required: true,
});

defineEmits([
  "start-live",
  "stop-live",
  "reset-auto",
  "roster-input",
  "run-scenario",
  "show-output",
]);

const PANES = [
  { id: "live", label: "Live" },
  { id: "scenarios", label: "Scenarios" },
];

const pane = ref("live");
const selectedId = ref(props.scenarios[0].id);
const scenario = computed(() => props.scenarios.find(s => s.id === selectedId.value) ?? props.scenarios[0]);
const seed = ref(scenario.value.seeds[0]);
const captureProfile = ref("hybrid");
watch(scenario, current => { seed.value = current.seeds[0]; });
watch([duration, scenario], () => {
  confirmFull.value = false;
});
</script>

<template>
  <section class="panel view-panel tabbed-panel">
    <p v-if="stackReady" class="hint">
      {{ activeTopology
        ? `Traffic uses the running topology: ${activeTopology}.`
        : "Traffic is disabled until the running topology can be verified." }}
    </p>
    <PaneTabs
      v-model="pane"
      id-prefix="traffic"
      label="Live traffic and scored scenarios"
      :panes="PANES"
    />

    <div
      v-show="pane === 'live'"
      id="traffic-panel-live"
      class="pane"
      role="tabpanel"
      aria-labelledby="traffic-tab-live"
    >
      <div class="panel-body traffic-body">
        <p class="hint">
          {{
            stackReady
              ? "Runs until stopped."
              : "Launch the gateway on Stack to enable traffic."
          }}
        </p>
        <div class="traffic-actions">
          <button
            class="go live"
            type="button"
            :disabled="!canTraffic"
            @click="$emit('start-live')"
          >
            Start live traffic
          </button>
          <button
            class="stop"
            type="button"
            :disabled="!liveRunning"
            @click="$emit('stop-live')"
          >
            Stop live traffic
          </button>
        </div>

        <fieldset class="roster">
          <legend>
            City size
            <span v-if="rosterIsAuto" class="badge auto">Auto</span>
            <span v-else-if="roster.running" class="badge live-badge"
              >Live</span
            >
            <button
              v-if="!rosterIsAuto"
              class="link"
              type="button"
              @click="$emit('reset-auto')"
            >
              Reset to auto
            </button>
          </legend>

          <label class="slider-row" for="live-rate">
            <span class="slider-label"
              >Rider actions<span class="slider-value"
                >{{ liveRate }}/s</span
              ></span
            >
            <input
              id="live-rate"
              type="range"
              min="0.5"
              max="20"
              step="0.5"
              v-model.number="liveRate"
              :aria-valuetext="`${liveRate} rider actions per second`"
              :disabled="roster.running || locked"
            />
          </label>

          <label class="slider-row" for="live-riders">
            <span class="slider-label">
              Customers<span class="slider-value">{{ sliderRiders }}</span>
            </span>
            <input
              id="live-riders"
              type="range"
              min="1"
              :max="riderMax"
              step="1"
              v-model.number="sliderRiders"
              @input="$emit('roster-input')"
              :disabled="locked && !roster.running"
            />
          </label>

          <label class="slider-row" for="live-drivers">
            <span class="slider-label">
              Drivers<span class="slider-value">
                {{ sliderDrivers }}
                <em v-if="driversSettling"
                  >→ {{ roster.applied.drivers }} on shift</em
                >
              </span>
            </span>
            <input
              id="live-drivers"
              type="range"
              min="1"
              :max="driverMax"
              step="1"
              v-model.number="sliderDrivers"
              @input="$emit('roster-input')"
              :disabled="locked && !roster.running"
            />
          </label>

          <p v-if="rosterError" class="hint error" role="alert">
            {{ rosterError }}
          </p>
          <p v-else-if="roster.running" class="hint">
            Roster limit:
            {{ roster.ceiling.riders }} customers and
            {{ roster.ceiling.drivers }} drivers. Shift changes apply gradually.
          </p>
          <p v-else-if="sizing" class="hint">
            {{ sizing.bookingRate.toFixed(2) }} bookings/s needs about
            {{ sizing.drivers }} drivers for
            {{ sizing.concurrentRides.toFixed(0) }} concurrent rides. Registration limit: {{ sizing.ceilingFactor }}× the initial roster.
          </p>
        </fieldset>
      </div>
    </div>

    <div
      v-show="pane === 'scenarios'"
      id="traffic-panel-scenarios"
      class="pane"
      role="tabpanel"
      aria-labelledby="traffic-tab-scenarios"
    >
      <div class="panel-body traffic-body">
        <label for="scenario-choice">Scenario</label>
        <select id="scenario-choice" v-model="selectedId" class="select" :disabled="locked">
          <option v-for="item in scenarios" :key="item.id" :value="item.id">
            {{ item.id }} · {{ item.name }}
          </option>
        </select>
        <label for="scenario-seed">Published seed</label>
        <select id="scenario-seed" v-model="seed" class="select" :disabled="locked">
          <option v-for="value in scenario.seeds" :key="value">{{ value }}</option>
        </select>
        <div>
          <div id="duration-label" class="hint control-label">Duration</div>
          <Segmented
            v-model="duration"
            labelledby="duration-label"
            :disabled="locked"
            :options="[
              { value: 'quick', label: 'QUICK' },
              { value: 'full', label: 'Full' },
            ]"
          />
        </div>
        <ToggleRow
          v-if="duration !== 'quick'"
          v-model="confirmFull"
          label="I confirm a full-duration run"
          :disabled="locked"
        />
        <label for="scenario-evidence">Evidence to save</label>
        <select id="scenario-evidence" v-model="captureProfile" class="select" :disabled="locked">
          <option value="hybrid">Hybrid · source and telemetry</option>
          <option value="static">Static · source</option>
          <option value="dynamic">Dynamic · telemetry</option>
          <option value="">Workload results only</option>
        </select>
        <p id="scenario-effect" class="hint">
          Each run replaces fixture data. The scored window lasts
          {{ duration === 'quick' ? '10 seconds' : scenario.durationSeconds / 60 + ' minutes' }},
          plus setup, warm-up and drain.
          <template v-if="captureProfile">Captured evidence requires separate architectural admission.</template>
        </p>
        <button class="go" type="button" aria-describedby="scenario-effect"
          :disabled="!canTraffic || (duration !== 'quick' && !confirmFull)"
          @click="$emit('run-scenario', { id: scenario.id, seed, captureProfile })">
          Run {{ scenario.id }}{{ captureProfile ? ' and capture evidence' : '' }}
        </button>
        <p v-if="!stackReady" class="hint">Launch the benchmark on Stack to enable scenarios.</p>
        <div v-if="job.kind === 'scenario' && job.recipe?.length">
          <p role="status">{{ job.recipe[0] }} · {{ job.status }}</p>
          <p v-if="job.status === 'ok' && job.recipe.length > 1" class="hint">
            Evidence saved in <code>{{ job.recipe[1] }}</code>.
          </p>
          <button type="button" class="ghost" @click="$emit('show-output')">View job output</button>
        </div>
      </div>
    </div>
  </section>
</template>
