import { send, readJson } from "./http.mjs";
import {
  buildLaunchRecipe,
  buildTrafficRecipe,
  allowedEnv,
} from "./recipes.mjs";
import { composeStatus, readRoster, writeRoster } from "./compose.mjs";
import { heatmap as heatmapView, city } from "./views.mjs";
import { scoredGeneratorRunning } from "./workload.mjs";
import { isJobActive } from "../src/job-state.js";
const ACTIONS = new Set(["doctor", "smoke", "reset", "obs-proof", "down"]);
const SERVICE_RE = /^[a-z][a-z0-9-]{0,48}$/;

const KNOWN_SERVICES = [
  "postgres-identity",
  "mysql-passenger",
  "mysql-driver",
  "postgres-fare",
  "postgres-ride",
  "postgres-payment",
  "redis",
  "redis-location",
  "redis-matching",
  "mongo",
  "rabbitmq",
  "otel-collector",
  "prometheus",
  "jaeger",
  "grafana",
  "kibana",
  "elasticsearch",
  "vector",
  "api-gateway",
  "identity-service",
  "passenger-service",
  "driver-service",
  "location-service",
  "fare-service",
  "ride-service",
  "matching-service",
  "payment-service",
  "notification-service",
  "promo-service",
  "user-ui",
  "driver-ui",
  "admin-ui",
];

export function createApiHandler({
  jobPublic,
  runRecipe,
  stopMake,
  startLogFollow,
  stopLogFollow,
  parseLastRun,
  getHelp,
  streamEvents,
}) {
  const routes = {
    "GET /api/events": streamEvents,
    "GET /api/status": async (req, res, url, body) => {
      const compose = await composeStatus();
      send(res, 200, {
        job: jobPublic(),
        lastRun: parseLastRun(),
        compose,
        services: KNOWN_SERVICES,
      });
      return;
    },
    "GET /api/help": async (req, res, url, body) => {
      send(res, 200, { help: getHelp() });
      return;
    },
    "GET /api/views/heatmap": async (req, res, url, body) => {
      const compose = await composeStatus();
      const view = await heatmapView(compose.services);
      view.error = [compose.error, view.error].filter(Boolean).join("; ");
      send(res, 200, view);
      return;
    },
    "GET /api/views/city": async (req, res, url, body) => {
      const pause = (error) => send(res, 200, {
        generatedAt: new Date().toISOString(),
        riders: { riders: [], error },
        drivers: { drivers: [], error },
      });
      const runningScenario = () => {
        const job = jobPublic();
        return job.kind === "scenario" && (isJobActive(job) || job.cleanupPending);
      };
      const workloadMessage = "City polling is paused during a scored scenario to protect its request counts.";
      if (runningScenario()) return pause(workloadMessage);
      const compose = await composeStatus();
      if (compose.error || !compose.activeTopology) {
        return pause("City data is unavailable until this project's gateway and topology are verified.");
      }
      // The host gateway port is shared. Do not sample another project's stack
      // or issue application requests during this project's scored workload.
      try {
        if (await scoredGeneratorRunning() || runningScenario()) return pause(workloadMessage);
      } catch {
        return pause("City polling is paused because benchmark activity could not be verified.");
      }
      send(res, 200, await city());
    },
    "POST /api/go": async (req, res, url, body) => {
      let steps;
      try {
        steps = buildLaunchRecipe(body);
      } catch (e) {
        send(res, 400, { error: e.message });
        return;
      }
      runRecipe(steps, "launch");
      send(res, 202, {
        ok: true,
        recipe: steps.map((s) => s.label || s.target),
      });
      return;
    },
    "GET /api/live/roster": async (req, res, url, body) => {
      send(res, 200, await readRoster());
      return;
    },
    "POST /api/live/roster": async (req, res, url, body) => {
      try {
        send(res, 200, await writeRoster(body));
      } catch (e) {
        send(res, 409, { error: e.message });
      }
      return;
    },
    "POST /api/traffic": async (req, res, url, body) => {
      let steps;
      try {
        steps = buildTrafficRecipe(body);
      } catch (e) {
        send(res, 400, { error: e.message });
        return;
      }
      const kind = body.kind === "scenario" ? "scenario" : "live";
      runRecipe(steps, kind);
      send(res, 202, {
        ok: true,
        recipe: steps.map((s) => s.label || s.target),
      });
      return;
    },
    "POST /api/action": async (req, res, url, body) => {
      const name = body.action;
      if (!ACTIONS.has(name)) {
        send(res, 400, { error: "unknown action" });
        return;
      }
      const env = allowedEnv({ topology: body.topology, quick: body.quick });
      if (name === "down" && body.wipe) {
        if (body.confirm !== "wipe") {
          send(res, 400, { error: "type wipe to confirm volume wipe" });
          return;
        }
        env.WIPE = "1";
      }
      runRecipe([{ target: name, env, label: name }], name);
      send(res, 202, { ok: true });
      return;
    },
    "POST /api/stop": async (req, res, url, body) => {
      await stopMake();
      send(res, 200, { ok: true });
      return;
    },
    "POST /api/logs/follow": async (req, res, url, body) => {
      let service = body.service || "";
      if (service) {
        if (!SERVICE_RE.test(service) || !KNOWN_SERVICES.includes(service)) {
          send(res, 400, { error: "unknown service" });
          return;
        }
      } else {
        service = "";
      }
      startLogFollow(service);
      send(res, 202, { ok: true });
      return;
    },
    "POST /api/logs/stop": async (req, res, url, body) => {
      stopLogFollow();
      send(res, 200, { ok: true });
      return;
    },
  };
  return async (req, res, url) => {
    const handler = routes[`${req.method} ${url.pathname}`];
    if (!handler) {
      send(res, 404, { error: "not found" });
      return;
    }
    const body = req.method === "POST" ? await readJson(req) : {};
    await handler(req, res, url, body);
  };
}
