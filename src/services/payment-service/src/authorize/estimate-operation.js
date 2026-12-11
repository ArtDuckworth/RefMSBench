import { publishAuthorized } from "../broker.js";
import { domainId } from "../ids.js";
import { authorizeRejected } from "../provider.js";
import { AUTH_STATUS_AUTHORIZED, authorizedEvent, insertAuthorization, requirePaymentMethod, resolveEstimateFare, storedAuthorization } from "./shared.js";

export class EstimateRejected extends Error {
  constructor(reason, method) { super(reason); this.reason = reason; this.method = method; }
}

export async function authorizeEstimate(input, context) {
  const { pool, fareGrpc } = context;
  if (!fareGrpc) throw new EstimateRejected("unavailable");
  const fare = await resolveEstimateFare(fareGrpc, input.fareEstimateId, input.passengerId, context);
  if (!fare.valid) throw new EstimateRejected("invalid_fare");
  const method = await requirePaymentMethod(pool, input.paymentMethodId, input.passengerId);
  if (!method.ok) throw new EstimateRejected("method", method);
  const authorizationId = "auth_" + domainId("payment-authorization", input.fareEstimateId);
  const fallback = authorizationResponse(input, fare, authorizationId);
  const existing = await storedAuthorization(pool, authorizationId, fallback);
  if (existing) return existing;
  if (authorizeRejected(authorizationId)) throw new EstimateRejected("declined");
  await persistEstimate(input, fare, authorizationId, context);
  return (await storedAuthorization(pool, authorizationId, fallback)) ?? fallback;
}

function authorizationResponse(input, fare, authorizationId) {
  return { authorizationId, passengerId: input.passengerId, fareEstimateId: input.fareEstimateId,
    amountCents: fare.amountCents, currency: fare.currency, status: AUTH_STATUS_AUTHORIZED };
}

async function persistEstimate(input, fare, authorizationId, context) {
  const event = authorizedEvent({ ...context, eventKey: input.fareEstimateId,
    payload: { passengerId: input.passengerId, authorizationId, fareEstimateId: input.fareEstimateId } });
  const inserted = await insertAuthorization(context.pool, [
    authorizationId, input.passengerId, input.fareEstimateId, input.paymentMethodId,
    fare.amountCents, fare.currency, AUTH_STATUS_AUTHORIZED,
  ], "INSERT INTO payment.authorizations (authorization_id, passenger_id, fare_estimate_id, payment_method_id, amount_cents, currency, status) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (authorization_id) DO NOTHING RETURNING authorization_id", event);
  if (inserted && !context.pool) await publishAuthorized({ ...event, channel: context.channel });
}
