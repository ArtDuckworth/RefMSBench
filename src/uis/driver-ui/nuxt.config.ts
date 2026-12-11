export default defineNuxtConfig({
  extends: ["../shared"],
  runtimeConfig: {
    public: {
      appRole: "driver",
      appName: "Driver",
    },
  },
  app: { head: { title: "RefMSBench Driver" } },
});
