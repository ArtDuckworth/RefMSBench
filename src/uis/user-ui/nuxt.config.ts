export default defineNuxtConfig({
  extends: ["../shared"],
  runtimeConfig: {
    public: {
      appRole: "passenger",
      appName: "User",
    },
  },
  app: { head: { title: "RefMSBench User" } },
});
