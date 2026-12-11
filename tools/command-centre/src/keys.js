/** Shared wrap-around for tablists, segmented controls, and menus. */
export const ROW_KEYS = ["ArrowLeft", "ArrowRight", "Home", "End"];
export const CROSS_KEYS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];
export const MENU_KEYS = ["Escape", "ArrowDown", "ArrowUp", "Home", "End"];

export function nextIndex(current, length, key) {
  if (length <= 0) return 0;
  if (key === "Home") return 0;
  if (key === "End") return length - 1;
  if (current < 0) {
    if (key === "ArrowLeft" || key === "ArrowUp") return length - 1;
    return 0;
  }
  if (key === "ArrowRight" || key === "ArrowDown") return (current + 1) % length;
  if (key === "ArrowLeft" || key === "ArrowUp") return (current - 1 + length) % length;
  return current;
}
