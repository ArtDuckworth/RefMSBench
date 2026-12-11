// Real browser/application proof. Requires an owned stack with OFFER_MODE=client,
// seeded fixtures and all three production UIs. No HTTP responses are mocked.
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import net from "node:net";
const require = createRequire(
  process.env.UI_TEST_MODULE_ROOT ||
    new URL("../command-centre/package.json", import.meta.url),
);
const { chromium, expect } = require("@playwright/test");
const AxeBuilder = require("@axe-core/playwright").default;
const out = path.resolve(process.env.UI_PROOF_OUT || "/tmp/refmsbench-live-ui");
await mkdir(out, { recursive: true });
// Preserve the production localhost origins inside a Docker browser container.
// These are byte-for-byte TCP tunnels to real containers, not HTTP mocks.
const tunnels = [];
async function startTunnels() {
  for (const [port, host, target] of [
    [8080, "api-gateway", 8080],
    [3101, "user-ui", 80],
    [3102, "driver-ui", 80],
    [3103, "admin-ui", 80],
  ]) {
    const server = net.createServer((socket) => {
      const upstream = net.connect(target, host);
      socket.on("error", () => upstream.destroy());
      upstream.on("error", () => socket.destroy());
      socket.pipe(upstream).pipe(socket);
    });
    tunnels.push(server);
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", resolve);
    });
  }
}
let browser;
const pages = {};
const errors = [];
const responses = [];
const requestFailures = [];
const proof = { mockedResponses: false, status: "failed", steps: [] };
const urls = {
  passenger: process.env.USER_UI_URL || "http://localhost:3101",
  driver: process.env.DRIVER_UI_URL || "http://localhost:3102",
  admin: process.env.ADMIN_UI_URL || "http://localhost:3103",
};
async function capture(name, page) {
  if (name.startsWith("driver-"))
    assert.equal(
      await page.locator(".status.err").count(),
      0,
      "Idle/completed driver state is not an error",
    );
  await page.screenshot({
    path: path.join(out, name + ".png"),
    fullPage: true,
  });
  const violations = (await new AxeBuilder({ page }).analyze()).violations;
  assert.deepEqual(violations, [], name + " accessibility");
  await page.setViewportSize({ width: 320, height: 800 });
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
    name + " horizontal overflow",
  );
  await page.screenshot({
    path: path.join(out, name + "-mobile.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 1280, height: 900 });
}
async function action(page, label, pathname, method) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === pathname &&
        r.request().method() === method,
    ),
    page.getByRole("button", { name: label, exact: true }).click(),
  ]);
  assert(
    response.ok(),
    `${label}: HTTP ${response.status()} ${await response.text()}`,
  );
  return response.json();
}

async function completeRide(passenger, driver) {
  await action(driver, "Send location", "/drivers/location", "POST");
  await action(passenger, "Estimate fare", "/fares/estimate", "POST");
  const { rideId } = await action(passenger, "Request ride", "/rides", "POST");
  await driver.bringToFront();
  const offer = driver.getByRole("row").filter({ hasText: rideId });
  await expect(
    offer.getByRole("button", { name: "Accept", exact: true }),
  ).toBeVisible({ timeout: 10000 });
  const [accepted] = await Promise.all([
    driver.waitForResponse(
      (r) =>
        /\/offers\/[^/]+\/response$/.test(new URL(r.url()).pathname) &&
        r.request().method() === "POST",
    ),
    offer.getByRole("button", { name: "Accept", exact: true }).click(),
  ]);
  assert(accepted.ok(), "Driver acceptance failed");
  await expect(
    driver.getByRole("button", { name: "Start", exact: true }),
  ).toBeEnabled({ timeout: 10000 });
  await action(driver, "Start", `/rides/${rideId}/start`, "PATCH");
  await action(driver, "Complete", `/rides/${rideId}/complete`, "PATCH");
  await expect(
    passenger.getByRole("button", { name: "Rate 5", exact: true }),
  ).toBeEnabled({ timeout: 10000 });
  return rideId;
}

try {
  if (process.env.UI_DOCKER_NETWORK === "1") await startTunnels();
  browser = await chromium.launch({
    headless: true,
    channel: process.env.CC_BROWSER_CHANNEL || undefined,
    executablePath:
      process.env.UI_TEST_BROWSER_EXECUTABLE ||
      process.env.UI_BROWSER_EXECUTABLE ||
      undefined,
    args: JSON.parse(process.env.UI_TEST_BROWSER_ARGS || "[]"),
  });
  for (const [role, url] of Object.entries(urls)) {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
    });
    const page = (pages[role] = await context.newPage());
    page.on("pageerror", (error) =>
      errors.push({ role, error: error.message }),
    );
    page.on("requestfailed", (request) =>
      requestFailures.push({
        role,
        url: request.url(),
        error: request.failure(),
      }),
    );
    page.on("response", (response) => {
      if (new URL(response.url()).port === "8080")
        responses.push({
          role,
          path: new URL(response.url()).pathname,
          method: response.request().method(),
          status: response.status(),
        });
    });
    await page.goto(url);
    await action(page, "Log in", "/auth/login", "POST");
    await expect(
      page.getByRole("button", { name: "Log out", exact: true }),
    ).toBeVisible();
  }
  const { passenger, driver, admin } = pages;
  await action(driver, "Go online", "/drivers/me/availability", "PATCH");
  await action(driver, "Send location", "/drivers/location", "POST");
  proof.steps.push(
    "Three seeded roles authenticated through real gateway; driver online and location saved",
  );
  await capture("passenger-ready", passenger);
  await capture("driver-ready", driver);
  await capture("admin-live", admin);

  proof.rideId = await completeRide(passenger, driver);
  await action(passenger, "Rate 5", `/rides/${proof.rideId}/rating`, "POST");
  proof.steps.push(
    "Passenger estimate/request -> driver accepts/starts/completes -> passenger rates",
  );
  await capture("passenger-completed", passenger);
  await capture("driver-completed", driver);
  await expect(
    admin
      .getByRole("region", { name: "Rides", exact: true })
      .getByRole("row")
      .filter({ hasText: proof.rideId }),
  ).toContainText("completed", { timeout: 10000 });
  await capture("admin-completed", admin);

  await passenger.getByRole("button", { name: "Log out", exact: true }).click();
  await passenger
    .getByLabel("Email", { exact: true })
    .fill(`ui-review-${Date.now()}@refmsbench.local`);
  await passenger
    .getByRole("button", { name: "Register", exact: true })
    .click();
  await expect(
    passenger.getByRole("button", { name: "Log out", exact: true }),
  ).toBeVisible();
  await passenger
    .getByLabel("Display name", { exact: true })
    .fill("UI Review Passenger");
  await action(passenger, "Save profile", "/passengers/me", "PUT");
  await action(passenger, "Save payment method", "/payment-methods", "POST");
  await action(passenger, "Refresh profile", "/passengers/me", "GET");
  proof.newPassengerRideId = await completeRide(passenger, driver);
  // Observe payment status through a real browser fetch using its own session.
  const paymentStatus = await passenger.evaluate(async (rideId) => {
    const token = sessionStorage.getItem("refmsbench.token");
    for (let attempt = 0; attempt < 30; attempt++) {
      const response = await fetch(`http://localhost:8080/rides/${rideId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = await response.json();
      if (body.paymentStatus === "confirmed" || body.paymentStatus === "failed")
        return body.paymentStatus;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return "timeout";
  }, proof.newPassengerRideId);
  assert.equal(
    paymentStatus,
    "confirmed",
    "New passenger must pay with their own method",
  );
  proof.steps.push(
    "New passenger registers, saves profile and owned payment method, completes ride with confirmed payment",
  );
  await capture("passenger-new-account", passenger);
  assert.deepEqual(errors, [], "Browser runtime errors");
  proof.status = "passed";
} catch (error) {
  proof.error = error.stack || String(error);
  for (const [role, page] of Object.entries(pages))
    await page
      .screenshot({
        path: path.join(out, `${role}-failure.png`),
        fullPage: true,
      })
      .catch(() => {});
  throw error;
} finally {
  try {
    await writeFile(
      path.join(out, "proof.json"),
      JSON.stringify(
        { ...proof, errors, requestFailures, responses },
        null,
        2,
      ) + "\n",
    );
  } finally {
    try {
      await browser?.close();
    } finally {
      for (const tunnel of tunnels) tunnel.close();
    }
  }
}
console.log("Live production UI flows, accessibility and mobile reflow passed");
