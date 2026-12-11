import http from "node:http";
import { render } from "../metrics.js";
import { renderCommon } from "../catalog.js";

const MS_PER_SECOND = 1000;

export function json(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

export function createAdminServer(serviceName, ready) {
  const startedAt = Date.now();
  return http.createServer((req, res) => {
    if (req.method !== "GET") {
      res.writeHead(405).end();
      return;
    }
    if (req.url === "/healthz") json(res, 200, { status: "ok", service: serviceName });
    else if (req.url === "/readyz") {
      Promise.resolve()
        .then(() => (ready ? ready() : true))
        .then((ok) => {
          if (ok === false) json(res, 503, { status: "not_ready", service: serviceName });
          else json(res, 200, { status: "ready", service: serviceName });
        })
        .catch(() => json(res, 503, { status: "not_ready", service: serviceName }));
    }
    else if (req.url === "/metrics") {
      const uptime = (Date.now() - startedAt) / MS_PER_SECOND;
      res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4" });
      res.end(
        `# HELP refmsbench_up 1 if the process is alive\n# TYPE refmsbench_up gauge\nrefmsbench_up{service="${serviceName}"} 1\n# HELP refmsbench_uptime_seconds Seconds since process start\n# TYPE refmsbench_uptime_seconds gauge\nrefmsbench_uptime_seconds{service="${serviceName}"} ${uptime.toFixed(3)}\n` +
        `# HELP refmsbench_passenger_profile_operations_total Passenger profile operations\n` +
        render(serviceName) +
        renderCommon(serviceName)
      );
    } else res.writeHead(404).end();
  });
}
