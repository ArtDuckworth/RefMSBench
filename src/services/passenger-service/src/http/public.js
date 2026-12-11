import http from "node:http";
import { DEFAULT_STATUS_ACTIVE } from "../profile.js";
import { inc } from "../metrics.js";
import { withHttpSpan } from "../otel.js";
import { json } from "./admin.js";

const JSON_LIMIT_BYTES = 1 << 20;
const LOCAL_CORRELATION_ID = "corr-local";

function err(code, message, corr) {
  return { error: { code, message, correlationId: corr } };
}

function profileBody(p) {
  const body = {
    passengerId: p.passengerId,
    displayName: p.displayName || p.passengerId,
    phoneNumber: p.phoneNumber || "",
    status: p.status,
  };
  if (p.preferences) body.preferences = p.preferences;
  if (p.defaultPaymentMethodId) body.defaultPaymentMethodId = p.defaultPaymentMethodId;
  return body;
}

export function createPublicServer(store) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://passenger");
    const corr = req.headers["x-correlation-id"] || LOCAL_CORRELATION_ID;
    const rideCtx = url.pathname.match(/^\/passengers\/([^/]+)\/ride-context$/);
    const profile = url.pathname.match(/^\/passengers\/([^/]+)$/);
    const route = rideCtx ? "/passengers/{id}/ride-context" : profile ? "/passengers/{id}" : url.pathname;
    await withHttpSpan(req, res, route, corr, () => handlePublic(store, req, res, url, corr, rideCtx, profile));
  });
}

async function handlePublic(store, req, res, url, corr, rideCtx, profile) {
  try {
    if (req.method === "GET" && rideCtx) return await rideContext(store, res, corr, rideCtx[1]);
    if (req.method === "GET" && profile) return await getProfile(store, res, corr, profile[1]);
    if (req.method === "PUT" && profile) return await putProfile(store, req, res, corr, profile[1]);
    if (req.method === "GET" && url.pathname === "/passengers") return await listPassengers(store, res);
  } catch (error) {
    if (error?.code === "PAYLOAD_TOO_LARGE") return json(res, 413, err("too_large", "request body too large", corr));
    if (error instanceof URIError) return json(res, 400, err("invalid", "invalid passenger id", corr));
    json(res, 503, err("unavailable", "lookup failed", corr));
    return;
  }
  json(res, 404, err("not_found", "not found", corr));
}

async function rideContext(store, res, corr, id) {
  const p = await store.get(decodeURIComponent(id));
  if (!p) return note(res, "ride_context", "not_found", 404, err("not_found", "passenger not found", corr));
  note(res, "ride_context", "ok", 200, {
    passengerId: p.passengerId,
    status: p.status,
    defaultPaymentMethodId: p.defaultPaymentMethodId || undefined,
    allowedToRequestRide: p.status === DEFAULT_STATUS_ACTIVE,
  });
}

async function getProfile(store, res, corr, id) {
  const p = await store.get(decodeURIComponent(id));
  if (!p) return note(res, "get", "not_found", 404, err("not_found", "passenger not found", corr));
  note(res, "get", "ok", 200, profileBody(p));
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validProfileInput(body) {
  return isObject(body)
    && typeof body.displayName === "string" && body.displayName.trim().length > 0
    && typeof body.phoneNumber === "string" && body.phoneNumber.trim().length > 0
    && (body.defaultPaymentMethodId === undefined || typeof body.defaultPaymentMethodId === "string")
    && (body.preferences === undefined || isObject(body.preferences));
}

async function putProfile(store, req, res, corr, id) {
  const raw = await readBody(req);
  let parsed;
  try {
    parsed = raw ? JSON.parse(raw) : {};
  } catch {
    json(res, 400, err("invalid", "invalid request body", corr));
    return;
  }
  if (!validProfileInput(parsed)) {
    return note(res, "put", "validation", 400, err("invalid", "displayName and phoneNumber are required", corr));
  }
  const fields = {
    displayName: parsed.displayName,
    phoneNumber: parsed.phoneNumber,
    defaultPaymentMethodId: parsed.defaultPaymentMethodId,
  };
  if (Object.hasOwn(parsed, "preferences")) fields.preferences = parsed.preferences;
  const saved = await store.upsert(decodeURIComponent(id), fields);
  note(res, "put", "ok", 200, profileBody(saved));
}

async function listPassengers(store, res) {
  const rows = await store.list();
  json(res, 200, { passengers: rows.map((p) => ({ passengerId: p.passengerId, displayName: p.displayName, status: p.status })) });
}

function note(res, operation, result, status, body) {
  inc("refmsbench_passenger_profile_operations_total", { operation, result });
  json(res, status, body);
}

function readBody(req) {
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
