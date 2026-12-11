<script setup>
import { onMounted, onBeforeUnmount, ref, useId } from "vue";
defineProps({
  title: { type: String, required: true },
  confirmLabel: { type: String, default: "Confirm" },
  danger: { type: Boolean, default: false },
});
const emit = defineEmits(["confirm", "cancel"]);
const titleId = useId();
const dialog = ref(null);
const cancelBtn = ref(null);
function trapTab(event) {
  if (event.key !== "Tab") return;
  const buttons = [...dialog.value.querySelectorAll("button:not(:disabled)")];
  const first = buttons[0],
    last = buttons.at(-1);
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  }
  if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}
let trigger;
let overflow;
onMounted(() => {
  trigger = document.activeElement;
  overflow = document.body.style.overflow;
  document.body.style.overflow = "hidden";
  dialog.value.showModal();
  cancelBtn.value.focus();
});
onBeforeUnmount(() => {
  dialog.value.close();
  document.body.style.overflow = overflow;
  if (trigger?.isConnected) trigger.focus();
});
</script>
<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="modal"
      :aria-labelledby="titleId"
      :aria-describedby="`${titleId}-body`"
      @keydown="trapTab"
      @cancel.prevent="emit('cancel')"
    >
      <h2 :id="titleId">{{ title }}</h2>
      <div class="modal-body" :id="`${titleId}-body`"><slot /></div>
      <div class="modal-actions">
        <button
          ref="cancelBtn"
          class="ghost"
          type="button"
          @click="emit('cancel')"
        >
          Cancel
        </button>
        <button
          :class="['go', { 'stop-bench': danger }]"
          type="button"
          @click="emit('confirm')"
        >
          {{ confirmLabel }}
        </button>
      </div>
    </dialog>
  </Teleport>
</template>
