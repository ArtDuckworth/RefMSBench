import http from "node:http";
import { handleAuthorize, handleAuthorizeFinal } from "./authorize.js";
import { handleSavePaymentMethod } from "./methods.js";
import { err, json, LOCAL_CORRELATION_ID } from "./http.js";
import { newSpanId, parseTraceparent, withHttpSpan } from "./otel.js";

export function createPublicServer({ pool, grpc: fareGrpc, channel, exchange }) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://payment");
    const corr = req.headers["x-correlation-id"] || LOCAL_CORRELATION_ID;
    const runId = req.headers["x-refmsbench-run-id"] || process.env.RUN_ID || "";
    const tp = parseTraceparent(req.headers.traceparent);
    const spanId = newSpanId();
    const route = url.pathname;
    await withHttpSpan(req, res, route, corr, async () => {
      const ctx = { req, res, corr, runId, tp, spanId, pool, fareGrpc, channel, exchange };
      if (req.method === "POST" && url.pathname === "/payment-methods") {
        await handleSavePaymentMethod(ctx);
        return;
      }
      if (req.method === "POST" && url.pathname === "/payments/authorize") {
        await handleAuthorize(ctx);
        return;
      }
      if (req.method === "POST" && url.pathname === "/payments/authorize-final") {
        await handleAuthorizeFinal(ctx);
        return;
      }
      json(res, 404, err("not_found", "not found", corr));
    });
  });
}
