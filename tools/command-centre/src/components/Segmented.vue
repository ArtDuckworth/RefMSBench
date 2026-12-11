<script setup>
import { nextTick, ref } from "vue";
import { CROSS_KEYS, nextIndex } from "../keys.js";

const model = defineModel({ type: [String, Boolean], required: true });
const props = defineProps({
  options: { type: Array, required: true },
  disabled: { type: Boolean, default: false },
  labelledby: { type: String, default: "" },
  label: { type: String, default: "" },
});
const root = ref(null);

async function select(value) {
  if (props.disabled) return;
  model.value = value;
  await nextTick();
  const selected = root.value?.querySelector('[aria-checked="true"]');
  if (selected instanceof HTMLElement) selected.focus();
}

function onKeydown(event) {
  if (props.disabled) return;
  if (!CROSS_KEYS.includes(event.key)) return;
  event.preventDefault();
  const i = props.options.findIndex((opt) => opt.value === model.value);
  select(props.options[nextIndex(i, props.options.length, event.key)].value);
}
</script>

<template>
  <div
    ref="root"
    class="seg"
    role="radiogroup"
    :aria-labelledby="labelledby || undefined"
    :aria-label="labelledby ? undefined : label || undefined"
    :aria-disabled="disabled || undefined"
    @keydown="onKeydown"
  >
    <button
      v-for="opt in options"
      :key="String(opt.value)"
      type="button"
      role="radio"
      :aria-checked="model === opt.value"
      :tabindex="disabled ? -1 : model === opt.value ? 0 : -1"
      :class="{ on: model === opt.value }"
      :disabled="disabled"
      @click="select(opt.value)"
    >
      {{ opt.label }}
    </button>
  </div>
</template>
