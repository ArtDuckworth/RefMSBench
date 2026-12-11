import { err, json, sendCaught } from "../http.js";
import { authorizationFromRow, publishAuthorized } from "../broker.js";
import { domainId } from "../ids.js";
import { authorization } from "../metrics.js";
import { authorizeRejected } from "../provider.js";
import {
  AUTH_STATUS_AUTHORIZED,
  CURRENCY_CODE,
  authorizationByRide,
  authorizedEvent,
  insertAuthorization,
  readJson,
  rejectMethod,
  rejectValidation,
  requirePaymentMethod,
} from "./shared.js";

const INSERT_FINAL =
  "INSERT INTO payment.authorizations (authorization_id, passenger_id, ride_id, payment_method_id, amount_cents, currency, status) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (authorization_id) DO NOTHING RETURNING authorization_id";

export async function handleAuthorizeFinal({ req, res, corr, runId, tp, spanId, pool, channel, exchange }) {
  try {
    const parsed = await readJson(req);
    if (!parsed.ok) return rejectValidation(res, corr, "final", "invalid request body");
    const input = parseFinalBody(parsed.body);
    if (!input.ok) return rejectValidation(res, corr, "final", "rideId, passengerId, paymentMethodId, amountCents, currency required");
    if (pool) {
      const existing = await authorizationByRide(pool, input.rideId);
      if (existing.rowCount > 0) return replyExistingFinal(res, existing.rows[0], input);
      const method = await requirePaymentMethod(pool, input.paymentMethodId, input.passengerId);
      if (!method.ok) return rejectMethod(res, corr, method, "final");
    }
    const authorizationId = "auth_" + domainId("payment-authorization", input.rideId);
    if (authorizeRejected(authorizationId)) {
      authorization("final", "rejected");
      json(res, 402, err("payment_required", "authorization declined", corr));
      return;
    }
    const event = authorizedEvent({ exchange, tp, spanId, runId, corr, eventKey: input.rideId,
      payload: { rideId: input.rideId, passengerId: input.passengerId, authorizationId } });
    const authorized = { authorizationId, ...input };
    const persisted = await persistFinalAuthorization(pool, authorized, event);
    if (persisted.row) return replyExistingFinal(res, persisted.row, input);
    if (!pool) await publishAuthorized({ ...event, channel });
    return await replyNewFinal(res, authorized, pool);
  } catch (e) {
    authorization("final", "error");
    sendCaught(res, corr, e, "authorize-final failed");
  }
}

function parseFinalBody(body) {
  const { rideId, passengerId, paymentMethodId, amountCents, currency } = body;
  if (![rideId, passengerId, paymentMethodId].every(v => typeof v === "string" && v.trim().length > 0) || !Number.isSafeInteger(amountCents) || amountCents < 0 || amountCents > 2147483647 || typeof currency !== "string" || !CURRENCY_CODE.test(currency)) {
    return { ok: false };
  }
  return { ok: true, rideId, passengerId, paymentMethodId, amountCents, currency };
}

async function persistFinalAuthorization(pool, { authorizationId, rideId, passengerId, paymentMethodId, amountCents, currency }, event) {
  if (!pool) return { inserted: true };
  try {
    const inserted = await insertAuthorization(pool, [
      authorizationId, passengerId, rideId, paymentMethodId, amountCents, currency, AUTH_STATUS_AUTHORIZED,
    ], INSERT_FINAL, event);
    if (inserted) return { inserted: true };
  } catch {
    const raced = await authorizationByRide(pool, rideId);
    if (raced.rowCount > 0) return { row: raced.rows[0] };
    throw new Error("authorize-final insert failed");
  }
  const stored = await authorizationByRide(pool, rideId);
  if (stored.rowCount > 0) return { row: stored.rows[0] };
  throw new Error("authorize-final insert raced without a stored row");
}

function replyExistingFinal(res, row, { rideId }) {
  authorization("final", "authorized");
  json(res, 200, authorizationFromRow(row, { rideId }));
}

async function replyNewFinal(res, { authorizationId, rideId, passengerId, amountCents, currency }, pool) {
  let bodyOut = { authorizationId, rideId, passengerId, amountCents, currency, status: AUTH_STATUS_AUTHORIZED };
  if (pool) {
    const stored = await authorizationByRide(pool, rideId);
    if (stored.rowCount > 0) bodyOut = authorizationFromRow(stored.rows[0], { rideId });
  }
  authorization("final", "authorized");
  json(res, 200, bodyOut);
}
