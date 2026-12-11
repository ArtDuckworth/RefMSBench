import { fileURLToPath } from "node:url";

export default defineNuxtConfig({
  ssr: false,
  compatibilityDate: "2024-11-01",
  nitro: { preset: "static" },
  css: [fileURLToPath(new URL("./assets/tokens.css", import.meta.url))],
  runtimeConfig: {
    public: {
      gatewayUrl: process.env.NUXT_PUBLIC_GATEWAY_URL || "http://localhost:8080",
      pollMs: Number(process.env.NUXT_PUBLIC_POLL_MS || 2000),
    },
  },
  app: { head: { htmlAttrs: { lang: "en" } } },
});
