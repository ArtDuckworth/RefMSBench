import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "test/browser",
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:4199",
    browserName: "chromium",
    channel: process.env.CC_BROWSER_CHANNEL || undefined,
    trace: "retain-on-failure",
    launchOptions: {
      executablePath: process.env.CC_BROWSER_EXECUTABLE || undefined,
      args: JSON.parse(process.env.CC_BROWSER_ARGS || "[]"),
    },
  },
  webServer: {
    command: "OPEN=0 COMMAND_CENTRE_PORT=4199 node server.mjs",
    url: "http://127.0.0.1:4199",
    reuseExistingServer: false,
  },
});
