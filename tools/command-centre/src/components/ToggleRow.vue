<script setup>
import { computed, useId } from "vue";

const props = defineProps({
  disabled: { type: Boolean, default: false },
  label: { type: String, required: true },
  hint: { type: String, default: "" },
});
const model = defineModel({ type: Boolean, required: true });

const id = useId();
const hintId = computed(() => (props.hint ? `${id}-hint` : undefined));
</script>

<template>
  <div class="row">
    <div>
      <label :for="id">{{ label }}</label>
      <div v-if="hint" :id="hintId" class="hint">{{ hint }}</div>
    </div>
    <input
      :id="id"
      class="toggle"
      type="checkbox"
      role="switch"
      :aria-checked="model"
      :aria-describedby="hintId"
      v-model="model"
      :disabled="disabled"
    />
  </div>
</template>
