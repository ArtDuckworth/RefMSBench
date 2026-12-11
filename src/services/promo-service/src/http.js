import http from "node:http";
import { renderCommon } from "./catalog.js";
import { withHttpSpan } from "./otel.js";

const LOCAL_CORRELATION_ID = "corr-local";
const MS_PER_SECOND = 1000;
export const DEFAULT_DISCOUNT_BPS = 0;

function json(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function err(code, message, corr) {
  return { error: { code, message, correlationId: corr } };
}

export function createAdminServer(serviceName) {
  const startedAt = Date.now();
  return http.createServer((req, res) => {
    if (req.method !== "GET") {
      res.writeHead(405).end();
      return;
    }
    if (req.url === "/healthz") json(res, 200, { status: "ok", service: serviceName });
    else if (req.url === "/readyz") json(res, 200, { status: "ready", service: serviceName });
    else if (req.url === "/metrics") {
      const uptime = (Date.now() - startedAt) / MS_PER_SECOND;
      res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4" });
      res.end(
        `# HELP refmsbench_up 1 if the process is alive\n# TYPE refmsbench_up gauge\nrefmsbench_up{service="${serviceName}"} 1\n# HELP refmsbench_uptime_seconds Seconds since process start\n# TYPE refmsbench_uptime_seconds gauge\nrefmsbench_uptime_seconds{service="${serviceName}"} ${uptime.toFixed(3)}\n` +
          renderCommon(serviceName)
      );
    } else res.writeHead(404).end();
  });
}

export function createPublicServer() {
  return http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://promo");
    const corr = req.headers["x-correlation-id"] || LOCAL_CORRELATION_ID;
    const match = url.pathname.match(/^\/promos\/([^/]+)$/);
    const route = match ? "/promos/{id}" : url.pathname;
    withHttpSpan(req, res, route, corr, () => {
      const { status, body } = lookupPromo(req.method, match, corr);
      json(res, status, body);
    }).catch(() => {
      if (!res.headersSent) json(res, 503, err("unavailable", "promo lookup failed", corr));
    });
  });
}

function lookupPromo(method, match, corr) {
  if (method !== "GET" || !match) return { status: 404, body: err("not_found", "promo not found", corr) };
  try {
    const passengerId = decodeURIComponent(match[1]);
    return { status: 200, body: { passengerId, discountBps: DEFAULT_DISCOUNT_BPS } };
  } catch {
    return { status: 400, body: err("invalid", "invalid passenger id", corr) };
  }
}
