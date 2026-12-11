import { withStore } from "../otel.js";
import { confirmation } from "../metrics.js";
import { confirmFailed } from "../provider.js";

const AUTH_STATUS_AUTHORIZED = "authorized";

export async function confirmAuthorization(pool, payload) {
  const failed = { status: "failed", publish: true };
  if (!validConfirmation(payload)) {
    confirmation("failed");
    return failed;
  }
  if (!pool) {
    confirmation("confirmed");
    return { status: "confirmed", publish: true };
  }
  const found = await withStore("Postgres select payment", () =>
    pool.query(
      "SELECT authorization_id, ride_id, passenger_id, amount_cents, currency, status, confirmation FROM payment.authorizations WHERE authorization_id=$1",
      [payload.authorizationId]
    )
  );
  if (found.rowCount === 0) {
    confirmation("failed");
    return failed;
  }
  const row = found.rows[0];
  if (!matchesConfirm(row, payload)) {
    confirmation("failed");
    return failed;
  }
  if (row.confirmation === "confirmed" || row.confirmation === "failed") {
    // A durable outcome does not prove that either outgoing message reached
    // RabbitMQ. Replay both with their stable IDs; downstream effects deduplicate.
    confirmation(row.confirmation);
    return { status: row.confirmation, publish: true };
  }
  if (confirmFailed(payload.authorizationId)) {
    return claimConfirmation(pool, payload.authorizationId, "failed");
  }
  return claimConfirmation(pool, payload.authorizationId, "confirmed");
}

function validConfirmation(payload) {
  return payload !== null && typeof payload === "object"
    && [payload.authorizationId, payload.rideId, payload.passengerId, payload.currency]
      .every((value) => typeof value === "string" && value.trim().length > 0)
    && Number.isSafeInteger(payload.amountCents) && payload.amountCents >= 0;
}

function matchesConfirm(row, payload) {
  return row.status === AUTH_STATUS_AUTHORIZED
    && row.ride_id === payload.rideId
    && row.passenger_id === payload.passengerId
    && row.amount_cents === payload.amountCents
    && row.currency === payload.currency;
}

async function claimConfirmation(pool, authorizationId, next) {
  const updated = await withStore("Postgres update payment", () =>
    pool.query(
      `UPDATE payment.authorizations SET confirmation=$2 WHERE authorization_id=$1 AND confirmation=''`,
      [authorizationId, next]
    )
  );
  if (updated.rowCount === 1) {
    confirmation(next);
    return { status: next, publish: true };
  }
  const again = await withStore("Postgres select payment", () =>
    pool.query(
      "SELECT confirmation FROM payment.authorizations WHERE authorization_id=$1",
      [authorizationId]
    )
  );
  const stored = again.rows[0]?.confirmation;
  if (stored === "confirmed" || stored === "failed") {
    confirmation(stored);
    return { status: stored, publish: true };
  }
  throw new Error("confirmation claim race");
}
