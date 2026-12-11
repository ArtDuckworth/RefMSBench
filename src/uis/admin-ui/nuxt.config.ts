export default defineNuxtConfig({
  extends: ["../shared"],
  runtimeConfig: {
    public: {
      appRole: "admin",
      appName: "Admin",
    },
  },
  app: { head: { title: "RefMSBench Admin" } },
});
