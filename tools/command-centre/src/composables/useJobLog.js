import { ref, nextTick } from "vue";
export function useJobLog() {
  const lines = ref([]);
  const logEl = ref(null);
  let stick = true;
  let logSeq = 0;
  const seen = new Set();
  function onLogScroll() {
    const el = logEl.value;
    if (!el) return;
    stick = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  }

  function appendLog(entry) {
    const eventKey = `${entry.t}:${entry.id}`;
    if (entry.id && seen.has(eventKey)) return;
    if (entry.id) seen.add(eventKey);
    if (seen.size > 5000) seen.delete(seen.values().next().value);
    lines.value.push({ ...entry, id: ++logSeq });
    if (lines.value.length > 2500)
      lines.value.splice(0, lines.value.length - 2000);
    nextTick(() => {
      const el = logEl.value;
      if (el && stick) el.scrollTop = el.scrollHeight;
    });
  }

  function lineClass(entry) {
    const t = entry.line || "";
    if (entry.stream === "compose") return "compose";
    if (t.startsWith("$ ")) return "prompt";
    if (/fail|error|refused/i.test(t) && !/FAIL unless/i.test(t)) return "err";
    return "";
  }

  function readEvent(ev) {
    try {
      return JSON.parse(ev.data);
    } catch {
      return null;
    }
  }

  return { lines, logEl, onLogScroll, appendLog, lineClass, readEvent };
}
