import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

async function fixture(page, { running = false, outage = false, activeTopology = running ? "v1" : null } = {}) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // Keep the stream deterministic; all controls still call real fetch() below.
  await page.addInitScript(() => {
    window.EventSource = class {
      addEventListener() {}
      close() {}
    };
  });
  const posts = [];
  const gets = [];
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (request.method() === "POST") {
      posts.push({ pathname, body: request.postDataJSON() });
      return route.fulfill({
        status: 409,
        json: {
          error: "A job is already running. Try again when it finishes.",
        },
      });
    }
    gets.push(pathname);
    const fixtures = {
      "/api/status": {
        job: { status: "idle", logFollow: false },
        services: ["api-gateway"],
        compose: {
          activeTopology,
          services: running
            ? [{ service: "api-gateway", state: "running", ports: ["8080"] }]
            : [],
          error: outage ? "Docker unavailable; status unknown" : "",
        },
      },
      "/api/help": { help: "make help" },
      "/api/live/roster": {
        running: false,
        active: {},
        applied: {},
        ceiling: {},
      },
      "/api/views/city": {
        riders: {
          riders: [
            {
              passengerId: "rider-one",
              phase: "matching",
              live: true,
              rideStatus: "requested",
              waitMs: 42000,
              tripMs: null,
              paymentStatus: "not_started",
            },
            {
              passengerId: "rider-two",
              phase: "completed",
              live: false,
              rideStatus: "completed",
              paymentStatus: "confirmed",
            },
            {
              passengerId: "rider-three",
              phase: "cancelled",
              live: false,
              rideStatus: "cancelled",
              stale: true,
            },
          ],
          error: "",
        },
        drivers: {
          drivers: [
            {
              driverId: "driver-one",
              availability: "reserved",
              desiredAvailability: "available",
              phase: "assigned",
              live: true,
              rideId: "ride-one",
            },
            {
              driverId: "driver-two",
              availability: "available",
              phase: "available",
              live: false,
            },
          ],
          error: "",
        },
      },
      "/api/views/heatmap": {
        cells: [
          {
            service: "api-gateway",
            state: "running",
            up: true,
            rps: 10,
            intensity: 1,
          },
          {
            service: "ride-service",
            state: "running",
            up: true,
            rps: 1,
            intensity: 0.4,
          },
          {
            service: "payment-service",
            state: "exited",
            up: false,
            rps: 0,
            intensity: 0,
          },
        ],
        maxRps: 10,
        error: "",
      },
    };
    await route.fulfill({ json: fixtures[pathname] || {} });
  });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Command centre" }),
  ).toBeVisible();
  return { errors, posts, gets, stopStack: () => {
    running = false;
    activeTopology = null;
  } };
}

for (const theme of ["light", "dark"]) {
  test(`all views pass automated accessibility checks in ${theme} theme`, async ({
    page,
  }) => {
    const { errors } = await fixture(page, { running: true });
    await page.getByRole("button", { name: "Theme", exact: true }).click();
    await page
      .getByRole("menuitemradio", { name: theme, exact: false })
      .click();
    for (const name of ["Stack", "Traffic", "City", "Services", "Links"]) {
      await page.getByRole("tab", { name, exact: true }).click();
      const result = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(
        result.violations,
        JSON.stringify(result.violations, null, 2),
      ).toEqual([]);
    }
    for (const [parent, child] of [
      ["Stack", "Fleet"],
      ["Traffic", "Scenarios"],
      ["City", "Drivers"],
      ["City", "Lifecycle"],
    ]) {
      await page.getByRole("tab", { name: parent, exact: true }).click();
      await page.getByRole("tab", { name: child, exact: true }).click();
      const result = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(
        result.violations,
        JSON.stringify(result.violations, null, 2),
      ).toEqual([]);
    }
    await page.getByRole("tab", { name: "Stack", exact: true }).click();
    await page.getByRole("tab", { name: "Launch", exact: true }).click();
    await page
      .getByRole("button", { name: "Stop benchmark", exact: true })
      .click();
    const dialogAudit = await new AxeBuilder({ page }).analyze();
    expect(
      dialogAudit.violations,
      JSON.stringify(dialogAudit.violations, null, 2),
    ).toEqual([]);
    await page.keyboard.press("Escape");
    await page.screenshot({
      path: `test-results/desktop-${theme}.png`,
      fullPage: true,
    });
    expect(errors).toEqual([]);
  });
}

test("keyboard tabs, theme focus and modal cancel restore focus", async ({
  page,
}) => {
  const { posts } = await fixture(page, { running: true });
  const stack = page.getByRole("tab", { name: "Stack", exact: true });
  await stack.focus();
  await page.keyboard.press("ArrowRight");
  await expect(
    page.getByRole("tab", { name: "Traffic", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("End");
  await expect(
    page.getByRole("tab", { name: "Links", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Home");
  await expect(stack).toBeFocused();
  const theme = page.getByRole("button", { name: "Theme", exact: true });
  await theme.focus();
  await page.keyboard.press("ArrowDown");
  await expect(
    page.getByRole("menuitemradio", { name: "Light", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(theme).toBeFocused();
  const stop = page.getByRole("button", {
    name: "Stop benchmark",
    exact: true,
  });
  await stop.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Cancel", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(
    page.getByRole("dialog").getByRole("button", { name: "Stop benchmark" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(stop).toBeFocused();
  expect(posts).toHaveLength(0);
});

test("reset is confirmed, wipe explains data loss, action errors visible on Traffic", async ({
  page,
}) => {
  const { posts } = await fixture(page, { running: true });
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Current rides");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(posts).toHaveLength(0);
  await expect(
    page.getByRole("button", { name: "Delete volumes" }),
  ).toBeDisabled();
  await expect(page.locator("#wipe-help")).toContainText("stored data");
  await page.getByRole("tab", { name: "Traffic", exact: true }).click();
  await page
    .getByRole("button", { name: "Start live traffic", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("already running");
});

test("outage is not presented as a stopped stack", async ({ page }) => {
  await fixture(page, { outage: true });
  await expect(
    page.getByRole("button", { name: "Launch benchmark" }),
  ).toBeDisabled();
  await page.getByRole("tab", { name: "Fleet", exact: true }).click();
  await expect(
    page.getByRole("cell", { name: "Status unavailable." }),
  ).toBeVisible();
});

test("QUICK default, full duration confirmation, pause updates and heatmap link semantics", async ({
  page,
}) => {
  await fixture(page, { running: true });
  await page.getByRole("button", { name: "Pause updates" }).click();
  await expect(
    page.getByRole("button", { name: "Resume updates" }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Resume updates" }).click();
  await page.getByRole("tab", { name: "Traffic", exact: true }).click();
  await page.getByRole("tab", { name: "Scenarios", exact: true }).click();
  await page.getByLabel("Scenario", { exact: true }).selectOption({ label: "S04 · Ride request with successful match" });
  await page.getByLabel("Published seed").selectOption("1104");
  await expect(page.getByRole("radio", { name: "QUICK" })).toBeChecked();
  await page.getByRole("radio", { name: "Full", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Run S04 and capture evidence" }),
  ).toBeDisabled();
  await page
    .getByRole("switch", { name: "I confirm a full-duration run" })
    .check();
  await expect(
    page.getByRole("button", { name: "Run S04 and capture evidence" }),
  ).toBeEnabled();
  // Never execute a full benchmark: this only checks the control state.
  await page.getByLabel("Scenario", { exact: true }).selectOption("S08");
  await expect(page.getByRole("switch", { name: "I confirm a full-duration run" })).not.toBeChecked();
  await page.getByRole("radio", { name: "QUICK" }).click();
  await page.getByLabel("Published seed").selectOption("1108");
  await page.getByLabel("Evidence to save").selectOption("dynamic");
  const posted = page.waitForRequest(request => request.url().endsWith("/api/traffic") && request.method() === "POST");
  await page.getByRole("button", { name: "Run S08 and capture evidence" }).click();
  expect((await posted).postDataJSON()).toMatchObject({ id: "S08", seed: "1108", quick: true, captureProfile: "dynamic" });
  await page.getByRole("tab", { name: "Services", exact: true }).click();
  await expect(
    page.getByRole("link", { name: /gateway.*Grafana/ }),
  ).toBeVisible();
});

test("320 CSS pixel reflow and reduced motion", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { errors } = await fixture(page, { running: true });
  for (const name of ["Stack", "Traffic", "City", "Services", "Links"]) {
    await page.getByRole("tab", { name, exact: true }).click();
    if (name === "Traffic") await page.getByRole("tab", { name: "Scenarios" }).click();
    const overflow = await page.evaluate(() =>
      [...document.querySelectorAll("body *")]
        .filter(
          (el) =>
            el.getBoundingClientRect().right > 320 &&
            el.getBoundingClientRect().width > 0,
        )
        .map((el) => ({
          tag: el.tagName,
          cls: el.className,
          width: el.getBoundingClientRect().width,
        })),
    );
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
      JSON.stringify(overflow),
    ).toBeLessThanOrEqual(320);
    await page.screenshot({
      path: `test-results/mobile-${name}.png`,
      fullPage: true,
    });
  }
  expect(errors).toEqual([]);
});

test("roster sizing is local and manual choices persist until reset", async ({
  page,
}) => {
  const { gets } = await fixture(page, { running: true });
  await page.getByRole("tab", { name: "Traffic", exact: true }).click();
  const demand = page.locator("#live-rate");
  const riders = page.locator("#live-riders");
  await expect(riders).toHaveValue("91");
  await demand.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(riders).toHaveValue("179");
  await expect(page.locator("#live-drivers")).toHaveValue("117");
  await riders.focus();
  await page.keyboard.press("ArrowLeft");
  await demand.focus();
  await page.keyboard.press("ArrowRight");
  await expect(riders).toHaveValue("178");
  await page.getByRole("button", { name: "Reset to auto" }).click();
  await expect(riders).not.toHaveValue("178");
  expect(gets.some((path) => path.includes("sizing"))).toBe(false);
});

test("a delayed City read neither blocks Services nor updates a paused view", async ({
  page,
}) => {
  const { gets, errors } = await fixture(page, { running: true });
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  let started = false;
  await page.route("**/api/views/city", async (route) => {
    started = true;
    await pending;
    await route.fallback();
  });
  await page.getByRole("tab", { name: "City", exact: true }).click();
  await expect.poll(() => started).toBe(true);
  await page.getByRole("tab", { name: "Services", exact: true }).click();
  await expect(
    page.getByRole("link", { name: /gateway.*Grafana/ }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "City", exact: true }).click();
  await page.getByRole("button", { name: "Pause updates" }).click();
  const response = page.waitForResponse("**/api/views/city");
  release();
  await response;
  await expect(
    page.getByRole("cell", { name: "rider-one", exact: true }),
  ).toHaveCount(0);
  expect(gets.filter((path) => path === "/api/views/city")).toHaveLength(1);
  await page.getByRole("button", { name: "Resume updates" }).click();
  await expect(
    page.getByRole("cell", { name: "rider-one", exact: true }),
  ).toBeVisible();
  expect(gets.some((path) => /views\/(riders|drivers)$/.test(path))).toBe(
    false,
  );
  expect(errors).toEqual([]);
});

test("late roster reads and writes cannot overwrite a newer slider choice", async ({
  page,
}) => {
  const { errors } = await fixture(page, { running: true });
  let releaseRead, releaseWrite;
  const read = new Promise((resolve) => {
    releaseRead = resolve;
  });
  const write = new Promise((resolve) => {
    releaseWrite = resolve;
  });
  let reads = 0;
  const writes = [];
  const roster = {
    running: true,
    active: { riders: 91, drivers: 59 },
    ceiling: { riders: 200, drivers: 120 },
    applied: { drivers: 59 },
  };
  await page.route("**/api/live/roster", async (route) => {
    const request = route.request();
    if (request.method() === "GET") {
      if (++reads === 2) await read;
      return route.fulfill({ json: roster });
    }
    const body = request.postDataJSON();
    writes.push(body);
    if (writes.length === 1) await write;
    await route.fulfill({ json: { ...roster, active: body } });
  });
  await page.getByRole("tab", { name: "Traffic", exact: true }).click();
  const riders = page.locator("#live-riders");
  await expect(riders).toHaveAttribute("max", "200");
  await page.getByRole("tab", { name: "Stack", exact: true }).click();
  await page.getByRole("tab", { name: "Traffic", exact: true }).click();
  await expect.poll(() => reads).toBe(2);
  const choose = (value) =>
    riders.evaluate((input, value) => {
      input.value = String(value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, value);
  await choose(120);
  await expect.poll(() => writes.length).toBe(1);
  await choose(140);
  const posted = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/live/roster") && r.request().method() === "POST",
  );
  releaseWrite();
  await posted;
  await expect(riders).toHaveValue("140");
  const polled = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/live/roster") && r.request().method() === "GET",
  );
  releaseRead();
  await polled;
  await expect(riders).toHaveValue("140");
  await expect.poll(() => writes.at(-1)?.riders).toBe(140);
  expect(errors).toEqual([]);
});

test("running topology is separate from next launch and drives traffic", async ({ page }) => {
  const { posts } = await fixture(page, { running: true, activeTopology: "v2" });
  await expect(page.getByText("Running topology: v2", { exact: true })).toBeVisible();
  const topology = page.getByRole("radiogroup", { name: "Next launch topology" });
  await expect(topology.getByRole("radio", { name: "v2" })).toBeChecked();
  await topology.getByRole("radio", { name: "v1" }).click();
  await expect(page.getByText("Running topology: v2", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Traffic", exact: true }).click();
  await page.getByRole("button", { name: "Start live traffic" }).click();
  await expect.poll(() => posts.find(({ pathname }) => pathname === "/api/traffic")?.body.topology).toBe("v2");
});

test("unknown running topology blocks traffic rather than assuming v1", async ({ page }) => {
  await fixture(page, { running: true, activeTopology: null });
  await expect(page.getByText("Running topology: unknown", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Traffic", exact: true }).click();
  await expect(page.getByRole("button", { name: "Start live traffic" })).toBeDisabled();
});

test("City identifies the two elapsed-time columns as live timers", async ({ page }) => {
  await fixture(page, { running: true });
  await page.getByRole("tab", { name: "City", exact: true }).click();
  await page.getByRole("radio", { name: "All", exact: true }).click();
  await expect(page.getByRole("columnheader", { name: "Live waiting" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Live trip" })).toBeVisible();
  await expect(page.getByRole("row", { name: /rider-two.*completed/ })).toBeVisible();
  await expect(page.getByText(/live timers, not historical durations/)).toBeVisible();
});

test("stopping an observed v2 stack keeps v2 selected for relaunch", async ({ page }) => {
  const { stopStack } = await fixture(page, { running: true, activeTopology: "v2" });
  await expect(page.getByText("Running topology: v2", { exact: true })).toBeVisible();
  stopStack();
  await expect(page.getByRole("button", { name: "Launch benchmark", exact: true })).toBeVisible();
  await expect(page.getByRole("radiogroup", { name: "Next launch topology" })
    .getByRole("radio", { name: "v2" })).toBeChecked();
});
