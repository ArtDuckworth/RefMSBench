import http from "node:http";
import { listOpenOffers, recentHistory } from "../offers.js";
import { withHttpSpan } from "../otel.js";
import { json } from "./admin.js";
import { handleOfferResponse } from "./offerResponse.js";

const LOCAL_CORRELATION_ID = "corr-local";

export function createPublicServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://notification");
    const corr = req.headers["x-correlation-id"] || LOCAL_CORRELATION_ID;
    const respond = url.pathname.match(/^\/offers\/([^/]+)\/response$/);
    const route = url.pathname === "/offers" ? "/offers" : respond ? "/offers/{id}/response" : url.pathname;
    await withHttpSpan(req, res, route, corr, () => handlePublic(req, res, url, corr, respond));
  });
}

async function handlePublic(req, res, url, corr, respond) {
  try {
    if (req.method === "GET" && url.pathname === "/offers") return await listOffers(res, url, corr);
    if (req.method === "POST" && respond) return await handleOfferResponse(req, res, url, decodeURIComponent(respond[1]), corr);
    if (req.method === "GET" && url.pathname === "/notifications") {
      json(res, 200, { notifications: await recentHistory() });
      return;
    }
  } catch (e) {
    if (e?.code === "PAYLOAD_TOO_LARGE") {
      json(res, 413, { error: { code: "too_large", message: "request body too large", correlationId: corr } });
      return;
    }
    json(res, 503, { error: { code: "unavailable", message: "offer handling failed", correlationId: corr } });
    return;
  }
  json(res, 404, { error: { code: "not_found", message: "not found", correlationId: corr } });
}

async function listOffers(res, url, corr) {
  const driverId = url.searchParams.get("driverId");
  if (!driverId) {
    json(res, 400, { error: { code: "validation_failed", message: "driverId required", correlationId: corr } });
    return;
  }
  json(res, 200, { offers: await listOpenOffers(driverId) });
}
