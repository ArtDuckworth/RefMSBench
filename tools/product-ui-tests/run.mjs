// Runs against a production UI image, with a controlled gateway transport.
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
const require = createRequire(
  process.env.UI_TEST_MODULE_ROOT ||
    new URL("../command-centre/package.json", import.meta.url),
);
const { chromium, expect } = require("@playwright/test");
const AxeBuilder = require("@axe-core/playwright").default;
const ui = process.argv[2];
assert(
  ["user-ui", "driver-ui", "admin-ui"].includes(ui),
  "Specify a product UI",
);
const role = {
  "user-ui": "passenger",
  "driver-ui": "driver",
  "admin-ui": "admin",
}[ui];
const name = `refmsbench-ui-check-${ui}-${process.pid}`;
const docker = (...args) =>
  execFileSync("docker", args, { encoding: "utf8", timeout: 120000 }).trim();
let browser,
  started = false;
try {
  docker(
    "run",
    "--rm",
    "-d",
    "--name",
    name,
    "-p",
    "127.0.0.1::80",
    `refmsbench/${ui}:dev`,
  );
  started = true;
  const port = docker("port", name, "80/tcp").split(":").at(-1);
  browser = await chromium.launch({
    channel: process.env.CC_BROWSER_CHANNEL || undefined,
    headless: true,
    executablePath: process.env.UI_TEST_BROWSER_EXECUTABLE || undefined,
    args: JSON.parse(process.env.UI_TEST_BROWSER_ARGS || "[]"),
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const requests = [];
  let loginRole = role;
  let degraded = false;
  let writes = 0,
    delayMutation = false,
    badPayload = false,
    expired = false,
    delayedRead = false,
    pendingReads = 0,
    maxReads = 0;
  await page.route("http://localhost:8080/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    requests.push({
      path,
      method: request.method(),
      body: request.postData() ? request.postDataJSON() : null,
    });
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "*",
      "access-control-allow-methods": "*",
      "content-type": "application/json",
    };
    if (request.method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers });
      return;
    }
    const auth = path === "/auth/login";
    const mutation = !["GET", "HEAD"].includes(request.method());
    if (mutation) {
      writes++;
      if (delayMutation) await new Promise((r) => setTimeout(r, 300));
    }
    if (!auth && delayedRead) {
      pendingReads++;
      maxReads = Math.max(maxReads, pendingReads);
      await new Promise((r) => setTimeout(r, 3000));
      pendingReads--;
    }
    let body = auth
      ? {
          accessToken: "token",
          user: { role: loginRole, email: "fixture@example.com" },
        }
      : {
          status: "ready",
          displayName: "Test Rider",
          phoneNumber: "123",
          availability: "available",
          checks: { gateway: "ok" },
          rides: [],
          drivers: Array.from({ length: 400 }, (_, i) => ({
            driverId: `driver-${i}`,
            availability: "available",
          })),
          passengers: [],
          notifications: [],
          offers: [],
          rideId: "ride-1",
          fareEstimateId: "fare-1",
          paymentMethodId: "pm_owned",
        };
    if (degraded && path === "/admin/health")
      body = { status: "degraded", checks: { gateway: "down" } };
    if (degraded && path === "/admin/rides")
      body = { rides: [{ rideId: "still-visible", status: "requested" }] };
    const failedOffers = degraded && path === "/drivers/me/offers";
    const idleDriver = !degraded && path === "/drivers/me/ride";
    if (failedOffers) body = { error: { message: "Offers unavailable" } };
    if (degraded && path === "/drivers/me") body = { availability: "unavailable" };
    if (degraded && path === "/drivers/me/ride") body = { rideId: "assigned-ride", status: "accepted" };
    if (idleDriver)
      body = {
        error: { code: "not_found", message: "no active ride for driver" },
      };
    const status =
      expired && !auth
        ? 401
        : failedOffers || (degraded && path === "/admin/health")
          ? 503
          : idleDriver
            ? 404
            : 200;
    await route
      .fulfill({
        status,
        headers,
        body:
          badPayload && !auth ? "<html>invalid</html>" : JSON.stringify(body),
      })
      .catch(() => {});
  });
  await page.goto(
    `http://${process.env.UI_TEST_BASE_HOST || "127.0.0.1"}:${port}`,
  );
  if (process.env.UI_TEST_OUTPUT_DIR) {
    await mkdir(process.env.UI_TEST_OUTPUT_DIR, { recursive: true });
    await page.screenshot({
      path: path.join(process.env.UI_TEST_OUTPUT_DIR, `${ui}-signin.png`),
      fullPage: true,
    });
  }
  loginRole = role === "passenger" ? "driver" : "passenger";
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await page
    .getByRole("status")
    .filter({ hasText: /requires|account/ })
    .waitFor();
  assert.equal(
    await page.getByRole("button", { name: "Log in", exact: true }).count(),
    1,
  );
  loginRole = role;
  await page.getByLabel("Password").press("Enter");
  await page.getByRole("button", { name: "Log out", exact: true }).waitFor();
  await page.waitForTimeout(100);
  assert.deepEqual(
    (await new AxeBuilder({ page }).analyze()).violations,
    [],
    `${ui} accessibility`,
  );
  await page.setViewportSize({ width: 320, height: 800 });
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
    `${ui} reflow`,
  );
  if (process.env.UI_TEST_OUTPUT_DIR)
    await page.screenshot({
      path: path.join(process.env.UI_TEST_OUTPUT_DIR, `${ui}-mobile.png`),
      fullPage: true,
    });
  if (ui === "driver-ui")
    assert.equal(
      await page.locator(".status.err").count(),
      0,
      "idle driver is not an error",
    );
  if (ui === "admin-ui")
    assert(
      await page
        .getByRole("region", { name: "Drivers", exact: true })
        .evaluate(
          (el) => el.clientHeight <= 400 && el.scrollHeight > el.clientHeight,
        ),
      "long fleet has a bounded scroll region",
    );
  // Submission guard: a slow action must disable its trigger and send only once.
  const action =
    ui === "user-ui"
      ? "Save profile"
      : ui === "driver-ui"
        ? "Go online"
        : "Refresh";
  delayMutation = true;
  const before = writes;
  await page.getByRole("button", { name: action, exact: true }).click();
  if (ui !== "admin-ui") {
    assert(
      await page
        .getByRole("button", { name: action, exact: true })
        .isDisabled(),
    );
    await expect(
      page.getByRole("button", { name: action, exact: true }),
    ).toBeEnabled();
    assert.equal(writes, before + 1);
  }
  delayMutation = false;
  if (ui === "user-ui") {
    await page
      .getByRole("button", { name: "Estimate fare", exact: true })
      .click();
    await expect(page.getByText(/Estimate fare-1/)).toBeVisible();
    assert.equal(
      await page
        .getByRole("button", { name: "Request ride", exact: true })
        .isDisabled(),
      true,
    );
    await page
      .getByRole("button", { name: "Save payment method", exact: true })
      .click();
    await expect(
      page.getByText("Payment method saved", { exact: true }),
    ).toBeVisible();
    await page.getByLabel("Pickup lat", { exact: true }).fill("50.46");
    assert.equal(
      await page
        .getByRole("button", { name: "Request ride", exact: true })
        .isDisabled(),
      true,
      "edited route invalidates quote",
    );
    await page
      .getByRole("button", { name: "Estimate fare", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Request ride", exact: true }),
    ).toBeEnabled();
    await page
      .getByRole("button", { name: "Request ride", exact: true })
      .click();
    await expect
      .poll(() =>
        requests.some((x) => x.path === "/rides" && x.method === "POST"),
      )
      .toBe(true);
    assert.equal(
      requests.find((x) => x.path === "/rides" && x.method === "POST").body
        .paymentMethodId,
      "pm_owned",
    );
    assert.equal(
      requests.find(
        (x) => x.path === "/passengers/me" && x.body?.defaultPaymentMethodId,
      ).body.defaultPaymentMethodId,
      "pm_owned",
    );
    assert.equal(
      await page
        .getByRole("button", { name: "Request ride", exact: true })
        .isDisabled(),
      true,
      "quote consumed on ride creation",
    );
    await page.getByRole("button", { name: "Log out", exact: true }).click();
    await page.getByRole("button", { name: "Log in", exact: true }).click();
    await page.getByRole("button", { name: "Log out", exact: true }).waitFor();
  }
  if (ui === "admin-ui") {
    degraded = true;
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await page
      .getByRole("region", { name: "Health checks", exact: true })
      .getByText("down", { exact: true })
      .waitFor();
    await page.getByText("still-visible", { exact: true }).waitFor();
    degraded = false;
  }
  if (ui === "driver-ui") {
    degraded = true;
    await expect(page.getByRole("status")).toContainText("Offers unavailable");
    await expect(page.getByText(/availability unavailable/)).toBeVisible();
    await expect(page.getByText(/assigned-ride · accepted/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Start", exact: true })).toBeEnabled();
    degraded = false;
  }
  // Invalid successful JSON must surface without dereference exceptions.
  badPayload = true;
  await page
    .getByRole("button", {
      name:
        ui === "user-ui"
          ? "Refresh profile"
          : ui === "driver-ui"
            ? "Send location"
            : "Refresh",
      exact: true,
    })
    .click();
  await page
    .getByRole("status")
    .filter({ hasText: "invalid response" })
    .waitFor();
  badPayload = false;
  // An outstanding read cannot repopulate a logged-out screen.
  delayedRead = true;
  if (ui === "user-ui")
    await page
      .getByRole("button", { name: "Refresh profile", exact: true })
      .click();
  // Wait for the complete read batch before cancelling it; polling is scheduled
  // after the previous refresh, so a fixed sleep can miss its start.
  const expectedReads = ui === "admin-ui" ? 5 : ui === "driver-ui" ? 3 : 1;
  await expect.poll(() => pendingReads, { timeout: 10000 }).toBe(expectedReads);
  await page.getByRole("button", { name: "Log out", exact: true }).click();
  assert.equal(
    await page
      .getByRole("button", { name: "Log in", exact: true })
      .isDisabled(),
    false,
    "logout releases the previous command guard",
  );
  await expect.poll(() => pendingReads, { timeout: 10000 }).toBe(0);
  await page.getByRole("button", { name: "Log in", exact: true }).waitFor();
  assert.equal(maxReads, expectedReads, `${ui} overlapping refresh cycles`);
  assert.deepEqual(errors, []);
  assert.deepEqual(
    (await new AxeBuilder({ page }).analyze()).violations,
    [],
    `${ui} sign-in accessibility`,
  );
  delayedRead = false;
  expired = true;
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await page
    .getByRole("status")
    .filter({ hasText: "session expired" })
    .waitFor();
  console.log(
    `${ui}: keyboard submit, accessibility, 320px reflow, mutation guard, protocol failure, session cancellation and expiry passed`,
  );
} finally {
  try {
    await browser?.close();
  } finally {
    if (started) docker("rm", "-f", name);
  }
}
