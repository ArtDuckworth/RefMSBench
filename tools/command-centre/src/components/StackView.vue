<script setup>
import ToggleRow from "./ToggleRow.vue";
import Segmented from "./Segmented.vue";
import PaneTabs from "./PaneTabs.vue";
import { STACK_PANES, APP_LOGINS, GRAFANA_VIEWS } from "../options.js";
defineProps({
  stackUp: { type: Boolean, required: true },
  activeTopology: { type: String, default: null },
  launchEnabled: { type: Boolean, required: true },
  job: { type: Object, required: true },
  running: { type: Boolean, required: true },
  recipe: { type: Array, required: true },
  lastRun: { type: Object, default: null },
  composeError: { type: String, default: "" },
  services: { type: Array, default: () => [] },
  known: { type: Array, default: () => [] },
  help: { type: String, default: "" },
});
defineEmits(["launch", "stop-benchmark", "stop-job", "toggle-logs"]);
const stack = defineModel("stack", { type: Boolean, required: true });
const obs = defineModel("obs", { type: Boolean, required: true });
const uis = defineModel("uis", { type: Boolean, required: true });
const openBrowsers = defineModel("openBrowsers", { type: Boolean, required: true });
const topology = defineModel("topology", { type: String, required: true });
const followService = defineModel("followService", { type: String, required: true });
const stackPane = defineModel("stackPane", { type: String, required: true });
</script>
<template>
  <section class="panel tabbed-panel">
    <PaneTabs
      v-model="stackPane"
      id-prefix="stack"
      label="Launch and fleet"
      :panes="STACK_PANES"
    />
    <div
      v-show="stackPane === 'launch'"
      id="stack-panel-launch"
      class="pane"
      role="tabpanel"
      aria-labelledby="stack-tab-launch"
    >
      <div class="panel-cta">
        <button
          v-if="!stackUp"
          class="go"
          type="button"
          :disabled="!launchEnabled"
          @click="$emit('launch')"
        >
          Launch benchmark
        </button>
        <button
          v-else
          class="go stop-bench"
          type="button"
          :disabled="job.kind === 'down' && running"
          aria-haspopup="dialog"
          @click="$emit('stop-benchmark')"
        >
          Stop benchmark
        </button>
        <p class="hint">
          {{
            stackUp
              ? "Stops the stack and keeps volumes."
              : recipe.join(" · ") || "Turn on at least one start option."
          }}
        </p>
        <button
          v-if="job.status === 'running' && job.kind === 'launch' && !stackUp"
          class="stop"
          type="button"
          aria-label="Cancel launch"
          @click="$emit('stop-job')"
        >
          Cancel launch
        </button>
      </div>
      <div class="panel-body" :class="{ frozen: running }">
        <div>
          <p v-if="stackUp" class="hint">
            Running topology: <strong>{{ activeTopology ?? "unknown" }}</strong>
          </p>
          <div id="topology-label" class="hint control-label">Next launch topology</div>
          <Segmented
            v-model="topology"
            labelledby="topology-label"
            :disabled="running"
            :options="[
              { value: 'v1', label: 'v1' },
              { value: 'v2', label: 'v2' },
            ]"
          />
        </div>
        <ToggleRow
          v-model="openBrowsers"
          label="Open browsers"
          hint="After the stack is healthy"
          :disabled="running"
        />
        <details class="more">
          <summary>What to start</summary>
          <ToggleRow
            v-model="stack"
            label="Domain + infra"
            hint="Services, brokers, and databases"
            :disabled="uis || running"
          />
          <ToggleRow
            v-model="obs"
            label="Grafana + Kibana"
            hint="Operator dashboards"
            :disabled="running"
          />
          <ToggleRow
            v-model="uis"
            label="Product apps"
            hint="Passenger, driver, and admin SPAs"
            :disabled="running"
          />
        </details>
        <details class="more">
          <summary>Local logins</summary>
          <div class="logins">
            <div v-for="app in APP_LOGINS" :key="app.label" class="login-row">
              <span>{{ app.label }}</span>
              <code>{{ app.email }}</code>
              <code>{{ app.password }}</code>
            </div>
          </div>
        </details>
      </div>
    </div>

    <div
      v-show="stackPane === 'fleet'"
      id="stack-panel-fleet"
      class="pane"
      role="tabpanel"
      aria-labelledby="stack-tab-fleet"
    >
      <div class="panel-body">
        <div class="last-run" v-if="lastRun">
          Last workload <strong>{{ lastRun.SCENARIO_ID || "—" }}</strong> · seed
          {{ lastRun.SEED || "—" }} ·
          {{ lastRun.SCENARIO_OK === "1" ? "passed" : "failed" }}
          <div>{{ lastRun.RUN_ID }}</div>
        </div>
        <div v-else class="hint">No recorded workload yet.</div>
        <p class="hint">
          <template v-for="(g, i) in GRAFANA_VIEWS" :key="g.href">
            <span v-if="i > 0"> · </span>
            <a
              class="text-link"
              :href="g.href"
              target="_blank"
              rel="noopener noreferrer"
              >{{ g.label }}</a
            >
          </template>
        </p>

        <p v-if="composeError" class="hint" role="alert">{{ composeError }}</p>
        <div class="fleet-wrap">
          <table class="fleet">
            <caption class="sr-only">
              Compose services
            </caption>
            <thead>
              <tr>
                <th scope="col">Service</th>
                <th scope="col">State</th>
                <th scope="col">Ports</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in services" :key="row.name || row.service">
                <td>{{ row.service }}</td>
                <td>
                  <span class="dot" :class="row.state" aria-hidden="true"></span
                  >{{ row.state || "—" }}
                </td>
                <td class="ports">{{ (row.ports || []).join(" · ") }}</td>
              </tr>
              <tr v-if="services.length === 0">
                <td colspan="3" class="hint">
                  {{ composeError ? "Status unavailable." : "Stack is down." }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="row">
          <label class="sr-only" for="follow-service">Follow logs from</label>
          <select id="follow-service" v-model="followService" class="select">
            <option value="">all services</option>
            <option v-for="svc in known" :key="svc" :value="svc">
              {{ svc }}
            </option>
          </select>
          <button class="ghost" type="button" @click="$emit('toggle-logs')">
            {{ job.logFollow ? "Stop logs" : "Follow" }}
          </button>
        </div>

        <details class="docs">
          <summary>Docs</summary>
          <pre>{{
            help ||
            "Loading commands…"
          }}</pre>
        </details>
      </div>
    </div>
  </section>
</template>
