import http from "node:http";
import { DEFAULT_HTTP_PORT, HTTP_CLIENT_ERROR_MIN } from "./proxy.js";

const HEALTH_PROBE_TIMEOUT_MS = 2000;

export async function handleAdminHealth() {
  const checks = {};
  for (const target of healthTargets()) {
    checks[target.name] = await probeHealth(target.url);
  }
  const ok = Object.values(checks).every((status) => status === "ok");
  return { status: ok ? 200 : 503, body: { status: ok ? "ok" : "degraded", checks } };
}

function healthTargets() {
  const raw = process.env.ADMIN_HEALTH_TARGETS || "";
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const cut = entry.indexOf("=");
      if (cut <= 0) return null;
      return { name: entry.slice(0, cut).trim(), url: entry.slice(cut + 1).trim() };
    })
    .filter(Boolean);
}

function probeHealth(url) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (status) => {
      if (settled) return;
      settled = true;
      resolve(status);
    };
    try {
      const u = new URL(url);
      if (u.protocol !== "http:" && u.protocol !== "https:") {
        done("down");
        return;
      }
      const req = http.request(
        {
          hostname: u.hostname,
          port: u.port || DEFAULT_HTTP_PORT,
          path: `${u.pathname}${u.search}` || "/healthz",
          method: "GET",
          timeout: HEALTH_PROBE_TIMEOUT_MS,
        },
        (res) => {
          res.resume();
          done(res.statusCode >= 200 && res.statusCode < HTTP_CLIENT_ERROR_MIN ? "ok" : "down");
        }
      );
      req.on("error", () => done("down"));
      req.on("timeout", () => {
        req.destroy();
        done("down");
      });
      req.end();
    } catch {
      done("down");
    }
  });
}
