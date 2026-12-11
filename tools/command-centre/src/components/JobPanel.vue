<script setup>
import { ref } from "vue";
import { JOB_ACTIONS } from "../options.js";
defineProps({
  lines: { type: Array, default: () => [] },
  running: { type: Boolean, required: true },
  lineClass: { type: Function, required: true },
  setLogEl: { type: Function, required: true },
});
defineEmits(["action", "wipe", "log-scroll"]);
const wipeToken = defineModel("wipeToken", { type: String, required: true });
const announceLogs = ref(false);
</script>
<template>
  <section class="panel job-panel">
    <h2>Job</h2>
    <label class="log-announcements"
      ><input type="checkbox" v-model="announceLogs" /> Announce new log
      lines</label
    >
    <div class="panel-body">
      <div
        :ref="setLogEl"
        class="log"
        tabindex="0"
        role="log"
        aria-label="Job output"
        aria-relevant="additions"
        :aria-live="announceLogs ? 'polite' : 'off'"
        @scroll="$emit('log-scroll')"
      >
        <div v-if="lines.length === 0" class="prompt">
          No job output yet.
        </div>
        <div v-for="entry in lines" :key="entry.id" :class="lineClass(entry)">
          {{ entry.line }}
        </div>
      </div>
      <div class="actions">
        <button
          v-for="act in JOB_ACTIONS"
          :key="act.id"
          class="ghost"
          :disabled="running"
          type="button"
          @click="$emit('action', act.id)"
        >
          {{ act.label }}
        </button>
      </div>
      <p id="wipe-help" class="hint">
        Delete all benchmark volumes and stored data. Type wipe to enable.
      </p>
      <div class="wipe">
        <label class="sr-only" for="wipe-token"
          >Type wipe to confirm volume reset</label
        >
        <input
          id="wipe-token"
          v-model="wipeToken"
          class="field"
          placeholder="type wipe"
          aria-describedby="wipe-help"
          autocomplete="off"
          :disabled="running"
        />
        <button
          class="ghost danger"
          type="button"
          :disabled="running || wipeToken !== 'wipe'"
          @click="$emit('wipe')"
        >
          Delete volumes
        </button>
      </div>
    </div>
  </section>
</template>
