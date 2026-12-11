<script setup>
import { nextTick, onMounted, onUnmounted, ref, useId } from "vue";
import { MENU_KEYS, nextIndex } from "../keys.js";

defineProps({
  label: { type: String, required: true },
  align: { type: String, default: "start" },
  listLabel: { type: String, default: "" },
});

const open = ref(false);
const root = ref(null);
const btn = ref(null);
const menu = ref(null);
const menuId = useId();

function links() {
  return menu.value ? [...menu.value.querySelectorAll("a, button")] : [];
}

function close() {
  open.value = false;
}

function openMenu(focusFirst) {
  open.value = true;
  if (!focusFirst) return;
  nextTick(() => links()[0]?.focus());
}

function toggle() {
  if (open.value) close();
  else openMenu(true);
}

function onDocPointer(event) {
  if (!open.value) return;
  if (event.target instanceof Node && root.value?.contains(event.target))
    return;
  close();
}

function onKey(event) {
  if (!open.value) {
    if (event.key === "ArrowDown" && event.target === btn.value) {
      event.preventDefault();
      openMenu(true);
    }
    return;
  }
  if (!MENU_KEYS.includes(event.key)) return;
  event.preventDefault();
  if (event.key === "Escape") {
    close();
    btn.value?.focus();
    return;
  }
  const els = links();
  if (els.length === 0) return;
  els[
    nextIndex(els.indexOf(document.activeElement), els.length, event.key)
  ].focus();
}

function onFocusOut(event) {
  const next = event.relatedTarget;
  if (next instanceof Node && root.value?.contains(next)) return;
  close();
}

function onMenuClick(event) {
  if (event.target instanceof Element && event.target.closest("a, button")) {
    close();
    btn.value?.focus();
  }
}

onMounted(() => document.addEventListener("pointerdown", onDocPointer));
onUnmounted(() => document.removeEventListener("pointerdown", onDocPointer));
</script>

<template>
  <div ref="root" class="header-menu" @keydown="onKey" @focusout="onFocusOut">
    <button
      ref="btn"
      class="chip header-menu-btn"
      type="button"
      :aria-expanded="open"
      :aria-controls="menuId"
      aria-haspopup="menu"
      @click="toggle"
    >
      {{ label }}
      <span class="header-menu-caret" aria-hidden="true"></span>
    </button>
    <ul
      v-show="open"
      :id="menuId"
      ref="menu"
      class="header-menu-list"
      :class="{ end: align === 'end' }"
      role="menu"
      :aria-label="listLabel || undefined"
      @click="onMenuClick"
    >
      <slot />
    </ul>
  </div>
</template>
