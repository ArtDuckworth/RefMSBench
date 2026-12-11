<script setup>
import LinksView from "./components/LinksView.vue";
import HeatmapView from "./components/HeatmapView.vue";
import CityView from "./components/CityView.vue";
import TrafficView from "./components/TrafficView.vue";
import StackView from "./components/StackView.vue";
import JobPanel from "./components/JobPanel.vue";
import PaneTabs from "./components/PaneTabs.vue";
import ConfirmDialog from "./components/ConfirmDialog.vue";
import HeaderMenu from "./components/HeaderMenu.vue";
import {
  VIEWS,
  CONSOLES,
  APP_LOGINS,
  THEME_OPTIONS,
} from "./options.js";
import { useCommandCentre } from "./composables/useCommandCentre.js";
const scenarios = __SCENARIO_CATALOG__;
const {
  stack,
  obs,
  uis,
  openBrowsers,
  topology,
  activeTopology,
  duration,
  confirmFull,
  wipeToken,
  followService,
  job,
  lines,
  services,
  known,
  lastRun,
  help,
  composeError,
  busy,
  view,
  riderFilter,
  driverFilter,
  heatmap,
  riderView,
  driverView,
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
  logEl,
  running,
  stackReady,
  stackUp,
  canTraffic,
  confirmStop,
  liveRunning,
  pillClass,
  pillLabel,
  recipe,
  launchEnabled,
  onLogScroll,
  lineClass,
  launch,
  onRosterInput,
  resetRosterToAuto,
  startLive,
  runScenario,
  requestAction,
  confirmReset,
  resetFixtures,
  stopJob,
  toggleLogs,
  wipe,
  confirmStopBenchmark,
  updatesPaused,
  actionError,
  connectionError,
} = useCommandCentre();
</script>

<template>
  <div class="shell">
    <a class="skip" href="#main">Skip to main content</a>
    <header class="top">
      <h1 class="brand">Command centre</h1>
      <span class="pill" :class="pillClass" role="status">{{ pillLabel }}</span>
      <button
        v-if="job.status === 'running' || job.cleanupPending"
        type="button"
        class="ghost"
        :disabled="busy"
        @click="stopJob"
      >
        {{
          job.cleanupPending ? "Retry traffic cleanup" : "Cancel current job"
        }}
      </button>
      <nav class="header-menus" aria-label="Theme">
        <HeaderMenu label="Theme" align="end" list-label="Colour theme">
          <li role="none" v-for="opt in THEME_OPTIONS" :key="opt.value">
            <button
              type="button"
              class="header-menu-item"
              role="menuitemradio"
              :aria-checked="theme === opt.value"
              @click="theme = opt.value"
            >
              {{ opt.label }}
            </button>
          </li>
        </HeaderMenu>
      </nav>
      <button
        class="ghost"
        type="button"
        :aria-pressed="updatesPaused"
        @click="updatesPaused = !updatesPaused"
      >
        {{ updatesPaused ? "Resume updates" : "Pause updates" }}
      </button>
    </header>

    <PaneTabs v-model="view" label="Command centre views" :panes="VIEWS" />

    <div class="feedback" aria-live="polite">
      <p v-if="composeError" class="hint error">{{ composeError }}</p>
      <p v-if="connectionError" class="hint">{{ connectionError }}</p>
      <p v-if="updatesPaused" class="hint">
        City, services and new log lines paused. Job status stays live.
      </p>
      <p v-if="actionError" class="hint error" role="alert">
        {{ actionError }}
      </p>
    </div>
    <main
      id="main"
      class="board"
      tabindex="-1"
    >
      <LinksView
        v-show="view === 'links'"
        id="panel-links"
        role="tabpanel"
        tabindex="0"
        aria-labelledby="tab-links"
        :consoles="CONSOLES"
        :apps="APP_LOGINS"
      />
      <HeatmapView
        v-show="view === 'services'"
        id="panel-services"
        role="tabpanel"
        tabindex="0"
        aria-labelledby="tab-services"
        :cells="heatmap.cells"
        :error="heatmap.error"
        :max-rps="heatmap.maxRps"
      />
      <CityView
        v-show="view === 'city'"
        id="panel-city"
        role="tabpanel"
        tabindex="0"
        aria-labelledby="tab-city"
        :riders="riderView.riders"
        :riders-error="riderView.error"
        :drivers="driverView.drivers"
        :drivers-error="driverView.error"
        v-model:rider-filter="riderFilter"
        v-model:driver-filter="driverFilter"
      />
      <TrafficView
        v-show="view === 'traffic'"
        id="panel-traffic"
        role="tabpanel"
        tabindex="0"
        aria-labelledby="tab-traffic"
        :stack-ready="stackReady"
        :active-topology="activeTopology"
        :can-traffic="canTraffic"
        :live-running="liveRunning"
        :locked="running"
        :roster="roster"
        :roster-is-auto="rosterIsAuto"
        :drivers-settling="driversSettling"
        :roster-error="rosterError"
        :sizing="sizing"
        :rider-max="riderMax"
        :driver-max="driverMax"
        :scenarios="scenarios[activeTopology ?? topology]"
        :job="job"
        @show-output="view = 'stack'"
        v-model:live-rate="liveRate"
        v-model:slider-riders="sliderRiders"
        v-model:slider-drivers="sliderDrivers"
        v-model:duration="duration"
        v-model:confirm-full="confirmFull"
        @start-live="startLive"
        @stop-live="stopJob"
        @reset-auto="resetRosterToAuto"
        @roster-input="onRosterInput"
        @run-scenario="runScenario"
      />
      <div
        v-show="view === 'stack'"
        class="stack-layout"
        id="panel-stack"
        role="tabpanel"
        aria-labelledby="tab-stack"
        tabindex="0"
      >
        <StackView
          v-model:stack="stack"
          v-model:obs="obs"
          v-model:uis="uis"
          v-model:openBrowsers="openBrowsers"
          v-model:topology="topology"
          v-model:followService="followService"
          v-model:stackPane="stackPane"
          :stack-up="stackUp"
          :active-topology="activeTopology"
          :launch-enabled="launchEnabled"
          :job="job"
          :running="running"
          :recipe="recipe"
          :last-run="lastRun"
          :compose-error="composeError"
          :services="services"
          :known="known"
          :help="help"
          @launch="launch"
          @stop-benchmark="confirmStop = true"
          @stop-job="stopJob"
          @toggle-logs="toggleLogs"
        />
        <JobPanel
          :lines="lines"
          :running="running"
          :line-class="lineClass"
          :set-log-el="(el) => (logEl = el)"
          v-model:wipe-token="wipeToken"
          @action="requestAction"
          @wipe="wipe"
          @log-scroll="onLogScroll"
        />
      </div>
    </main>
    <ConfirmDialog
      v-if="confirmReset"
      title="Reset benchmark fixtures?"
      confirm-label="Reset fixtures"
      danger
      @confirm="resetFixtures"
      @cancel="confirmReset = false"
    >
      <p>
        Replace benchmark fixture data with the initial seed. Current rides and
        other scenario data will be lost.
      </p>
    </ConfirmDialog>
    <ConfirmDialog
      v-if="confirmStop"
      title="Stop benchmark?"
      confirm-label="Stop benchmark"
      danger
      @confirm="confirmStopBenchmark"
      @cancel="confirmStop = false"
    >
      <p>
        This runs <code>make down</code>: Compose stops and volumes are kept.
        Live traffic and scored jobs are cancelled first. Wipe is a separate
        control if you also want the volumes gone.
      </p>
    </ConfirmDialog>
  </div>
</template>
