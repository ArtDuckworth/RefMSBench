import { ref, watch, onMounted, onUnmounted } from "vue";
export function useTheme() {
  const theme = ref("auto");
  let themeMql;
  const THEME_KEY = "cc-theme";

  function prefersDark() {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  }

  function applyTheme(mode) {
    const dark = mode === "dark" || (mode === "auto" && prefersDark());
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }

  function onSchemeChange() {
    if (theme.value === "auto") applyTheme("auto");
  }

  watch(theme, (mode) => {
    try {
      localStorage.setItem(THEME_KEY, mode);
    } catch {
      /* ignore quota / private mode */
    }
    applyTheme(mode);
  });

  onMounted(() => {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved === "light" || saved === "dark" || saved === "auto")
        theme.value = saved;
    } catch {
      /* ignore */
    }
    applyTheme(theme.value);
    themeMql = window.matchMedia("(prefers-color-scheme: dark)");
    themeMql.addEventListener("change", onSchemeChange);
  });
  onUnmounted(() => themeMql?.removeEventListener("change", onSchemeChange));
  return { theme };
}
