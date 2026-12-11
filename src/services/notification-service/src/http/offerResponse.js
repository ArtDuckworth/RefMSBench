import { decideOffer, normalizeDecision } from "../offers.js";
import { offerResult } from "../metrics.js";
import { json } from "./admin.js";

const JSON_LIMIT_BYTES = 1 << 20;

export async function handleOfferResponse(req, res, url, commandId, corr) {
  const raw = await readBody(req);
  const parsed = parseJson(raw, corr);
  if (!parsed.ok) return json(res, 400, parsed.body);
  const decision = normalizeDecision(parsed.body.decision);
  if (!decision) {
    json(res, 400, { error: { code: "validation_failed", message: "decision must be accept or decline", correlationId: corr } });
    return;
  }
  const callerId = url.searchParams.get("driverId") || parsed.body.driverId;
  if (!callerId) {
    json(res, 403, { error: { code: "forbidden", message: "offer is not assigned to this driver", correlationId: corr } });
    return;
  }
  const saved = await decideOffer(commandId, callerId, decision);
  if (!saved.result) return rejectClaim(res, corr, saved.reason);
  if (!saved.duplicate) offerResult(decision);
  json(res, 200, { commandId, result: decision });
}

function parseJson(raw, corr) {
  try {
    const body = raw ? JSON.parse(raw) : {};
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("object required");
    return { ok: true, body };
  } catch {
    return { ok: false, body: { error: { code: "invalid", message: "invalid request body", correlationId: corr } } };
  }
}

function rejectClaim(res, corr, reason) {
  if (reason === "conflict") {
    json(res, 409, { error: { code: "conflict", message: "offer already has a different decision", correlationId: corr } });
    return;
  }
  if (reason === "forbidden") {
    json(res, 403, { error: { code: "forbidden", message: "offer is not assigned to this driver", correlationId: corr } });
    return;
  }
  if (reason === "expired") {
    json(res, 409, { error: { code: "conflict", message: "offer has expired", correlationId: corr } });
    return;
  }
  json(res, 404, { error: { code: "not_found", message: "offer not found", correlationId: corr } });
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
