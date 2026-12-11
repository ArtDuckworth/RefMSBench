import http from "node:http";

export const DEFAULT_HTTP_PORT = 80;
export const HTTP_CLIENT_ERROR_MIN = 400;
export const BAD_GATEWAY = 502;
const JSON_LIMIT_BYTES = 1 << 20;
const UPSTREAM_MAX_BYTES = 1 << 20;
const UPSTREAM_MAX_SOCKETS = 64;
const upstreamAgent = new http.Agent({ keepAlive: true, maxSockets: UPSTREAM_MAX_SOCKETS });
const ACTOR_ID_HEADER = "x-refmsbench-actor-id";
const ACTOR_ROLE_HEADER = "x-refmsbench-actor-role";

export function env(name) {
  const v = process.env[name];
  if (!v) throw new Error(`missing ${name}`);
  return v;
}

export function header(req, name) {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}

export function actorHeaders(jwt) {
  if (!jwt?.sub || !jwt?.role) return {};
  return { [ACTOR_ID_HEADER]: jwt.sub, [ACTOR_ROLE_HEADER]: jwt.role };
}

export function err(code, message, correlationId) {
  return { error: { code, message, correlationId } };
}

export function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let exceeded = false;
    req.on("data", (c) => {
      if (exceeded) return;
      size += c.length;
      if (size > JSON_LIMIT_BYTES) {
        const err = new Error("body too large");
        err.code = "PAYLOAD_TOO_LARGE";
        exceeded = true;
        chunks.length = 0;
        reject(err);
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

// Keep-alive pins Node to one resolved address, which would hide the second
// replica of a scaled service from traces (NFR-13). fare-service is the only
// hostname Compose scales today; set NO_KEEPALIVE_HOSTS when scaling others.
export function agentFor(url, exceptions = process.env.NO_KEEPALIVE_HOSTS ?? "fare-service") {
  const disableKeepAlive = exceptions.split(",").some(host => host.trim() === url.hostname);
  return disableKeepAlive ? false : upstreamAgent;
}

export function upstreamTimeoutMs() {
  const n = Number(process.env.UPSTREAM_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : 10_000;
}

export function forward(url, { method, body, headers }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      fn(arg);
    };
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port || DEFAULT_HTTP_PORT,
        path: `${url.pathname}${url.search}`,
        method,
        agent: agentFor(url),
        headers: { ...headers, "Content-Length": Buffer.byteLength(body) },
      },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on("data", (c) => {
          size += c.length;
          if (size > UPSTREAM_MAX_BYTES) {
            chunks.length = 0;
            req.destroy(new Error("upstream response too large"));
            return;
          }
          chunks.push(c);
        });
        res.on("error", (err) => finish(reject, err));
        res.on("aborted", () => finish(reject, new Error("upstream response aborted")));
        res.on("end", () =>
          finish(resolve, { status: res.statusCode || BAD_GATEWAY, body: Buffer.concat(chunks).toString("utf8") })
        );
      }
    );
    req.on("error", (err) => finish(reject, err));
    req.setTimeout(upstreamTimeoutMs(), () => {
      req.destroy();
      const err = new Error("upstream timeout");
      err.code = "UPSTREAM_TIMEOUT";
      finish(reject, err);
    });
    req.end(body);
  });
}
