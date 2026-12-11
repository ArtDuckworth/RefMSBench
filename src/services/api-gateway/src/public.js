import http from "node:http";
import crypto from "node:crypto";
import { verifyBearer } from "./jwt.js";
import { emitSpan, logJson, newIds, parseTraceparent, traceparent, SPAN_KIND_SERVER, SPAN_KIND_CLIENT } from "./otel.js";
import { corsHeaders } from "./cors.js";
import { actorHeaders, err, forward, header, HTTP_CLIENT_ERROR_MIN, readBody } from "./proxy.js";
import { ROUTES } from "./routes.js";

export function createPublicServer(_serviceName) {
  return http.createServer((req, res) => handlePublic(req, res));
}

async function handlePublic(req, res) {
  const ctx = requestContext(req);
  try {
    if (req.method === "OPTIONS") return replyOptions(res, ctx);
    const route = ROUTES.find((r) => r.match(req.method, ctx.url.pathname));
    if (!route) return replyJson(res, ctx, 404, err("not_found", "not found", ctx.corr));
    ctx.metricRoute = route.metricRoute ?? ctx.url.pathname;
    const auth = authorize(req, route, ctx.corr);
    if (auth.error) return replyJson(res, ctx, auth.status, auth.body);
    if (route.handler) {
      const result = await route.handler();
      return replyJson(res, ctx, result.status, result.body);
    }
    const parsed = await readRouteBody(req, ctx.corr);
    if (parsed.error) return replyJson(res, ctx, parsed.status, parsed.body);
    const status = await proxyRoute(req, res, ctx, route, auth.payload, parsed.body);
    ctx.finish(status);
  } catch (e) {
    if (e?.code === "PAYLOAD_TOO_LARGE") return replyJson(res, ctx, 413, err("too_large", "request body too large", ctx.corr));
    replyJson(res, ctx, 503, err("unavailable", "downstream unavailable", ctx.corr));
  }
}

function requestContext(req) {
  const url = new URL(req.url || "/", "http://gateway");
  const cors = corsHeaders(req, header);
  const corr = header(req, "x-correlation-id") || crypto.randomUUID();
  const runId = header(req, "x-refmsbench-run-id") || process.env.RUN_ID || "";
  const incoming = parseTraceparent(header(req, "traceparent"));
  const ids = incoming ? { traceId: incoming.traceId, spanId: newIds().spanId, parentSpanId: incoming.parentSpanId } : { ...newIds() };
  const start = Date.now();
  return {
    url,
    cors,
    corr,
    runId,
    ids,
    metricRoute: req.method === "OPTIONS" ? "<preflight>" : "<unmatched>",
    finish(status) {
      emitSpan({
        name: `HTTP ${req.method} ${url.pathname}`,
        metricName: `HTTP ${req.method} ${this.metricRoute}`,
        kind: SPAN_KIND_SERVER,
        traceId: ids.traceId,
        spanId: ids.spanId,
        parentSpanId: ids.parentSpanId,
        startMs: start,
        endMs: Date.now(),
        attributes: { "http.method": req.method, "url.path": url.pathname, "http.status_code": status },
      });
      logJson({
        level: status >= 500 ? "error" : "info",
        "error.type": status >= 500 ? `status_${status}` : undefined,
        message: `${req.method} ${url.pathname} ${status}`,
        operation: url.pathname,
        trace_id: ids.traceId,
        span_id: ids.spanId,
        correlation_id: corr,
      });
    },
  };
}

function replyOptions(res, ctx) {
  res.writeHead(204, { ...ctx.cors, "Content-Length": "0" });
  res.end();
  ctx.finish(204);
}

function replyJson(res, ctx, status, body) {
  res.writeHead(status, { "Content-Type": "application/json", "X-Correlation-Id": ctx.corr, ...ctx.cors });
  res.end(JSON.stringify(body));
  ctx.finish(status);
}

function authorize(req, route, corr) {
  if (!route.auth) return { payload: null };
  const v = verifyBearer(header(req, "authorization"));
  if (v.error) return { error: true, status: 401, body: err("unauthorized", "invalid token", corr) };
  const roles = route.roles || (route.role ? [route.role] : null);
  if (roles && !roles.includes(v.payload.role)) return { error: true, status: 403, body: err("forbidden", "insufficient role", corr) };
  return { payload: v.payload };
}

async function readRouteBody(req, corr) {
  if (req.method === "GET" || req.method === "HEAD") return { body: {} };
  const body = await readBody(req);
  try {
    const parsed = body ? JSON.parse(body) : {};
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("object required");
    return { body: parsed };
  } catch {
    return { error: true, status: 400, body: err("invalid", "invalid request body", corr) };
  }
}

async function proxyRoute(req, res, ctx, route, jwt, parsed) {
  const body = route.inject ? route.inject(jwt, parsed) : parsed;
  const destPath = typeof route.path === "function" ? route.path(ctx.url.pathname, jwt) : route.path;
  const skipBody = req.method === "GET" || req.method === "HEAD";
  const payload = skipBody ? "" : JSON.stringify(body);
  const base = route.target();
  const target = new URL(destPath, base.endsWith("/") ? base : `${base}/`);
  const child = newIds();
  const cStart = Date.now();
  let upstream;
  let failure;
  try {
    upstream = await forward(target, {
      method: req.method,
      body: payload,
      headers: {
        "content-type": "application/json",
        "x-correlation-id": ctx.corr,
        "x-refmsbench-run-id": ctx.runId,
        traceparent: traceparent(ctx.ids.traceId, child.spanId),
        ...actorHeaders(jwt),
      },
    });
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    if (!route.skipClientSpan) emitSpan({
      name: `HTTP ${req.method}`,
      kind: SPAN_KIND_CLIENT,
      traceId: ctx.ids.traceId,
      spanId: child.spanId,
      parentSpanId: ctx.ids.spanId,
      startMs: cStart,
      endMs: Date.now(),
      attributes: {
        "server.address": target.hostname,
        "url.path": target.pathname,
        "http.method": req.method,
        "http.status_code": String(upstream?.status || 0),
        ...(failure ? { "error.type": failure.code || failure.name || "Error" } : {}),
      },
    });
  }
  let out = upstream.body;
  if (route.project && upstream.status < HTTP_CLIENT_ERROR_MIN) {
    try {
      out = JSON.stringify(route.project(JSON.parse(upstream.body || "{}")));
    } catch {}
  }
  res.writeHead(upstream.status, { "Content-Type": "application/json", "X-Correlation-Id": ctx.corr, ...ctx.cors });
  res.end(out);
  return upstream.status;
}
