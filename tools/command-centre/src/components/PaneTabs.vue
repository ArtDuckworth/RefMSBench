<script setup>
import { nextTick, ref } from "vue";
import { nextIndex, ROW_KEYS } from "../keys.js";

const props = defineProps({
  panes: { type: Array, required: true },
  label: { type: String, required: true },
  idPrefix: { type: String, default: "" },
});

const model = defineModel({ type: String, required: true });
const root = ref(null);

function aid(kind, id) {
  return props.idPrefix ? `${props.idPrefix}-${kind}-${id}` : `${kind}-${id}`;
}

function onKey(event) {
  if (!ROW_KEYS.includes(event.key)) return;
  event.preventDefault();
  const i = props.panes.findIndex((p) => p.id === model.value);
  model.value = props.panes[nextIndex(i, props.panes.length, event.key)].id;
  nextTick(() => {
    const selected = root.value?.querySelector('[aria-selected="true"]');
    if (selected instanceof HTMLElement) selected.focus();
  });
}
</script>

<template>
  <div
    ref="root"
    class="pane-tabs"
    role="tablist"
    :aria-label="label"
    @keydown="onKey"
  >
    <button
      v-for="pane in panes"
      :key="pane.id"
      type="button"
      role="tab"
      :id="aid('tab', pane.id)"
      :aria-selected="model === pane.id"
      :aria-controls="aid('panel', pane.id)"
      :tabindex="model === pane.id ? 0 : -1"
      @click="model = pane.id"
    >
      {{ pane.label }}
    </button>
  </div>
</template>
