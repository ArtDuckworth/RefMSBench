import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

import { scenarioCatalog } from "./server/scenarios.mjs";

export default defineConfig({
  plugins: [vue()],
  base: "/",
  define: { __SCENARIO_CATALOG__: JSON.stringify(scenarioCatalog) },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
  },
});
