import { err, json, sendCaught } from "./http.js";
import { domainId } from "./ids.js";
import { withStore } from "./otel.js";
import { readJson } from "./authorize/shared.js";

const UPSERT_METHOD = `
  INSERT INTO payment.methods (payment_method_id, passenger_id, provider_reference, display_name, status)
  VALUES ($1,$2,$3,$4,'active')
  ON CONFLICT (payment_method_id) DO UPDATE SET
    display_name = EXCLUDED.display_name,
    provider_reference = EXCLUDED.provider_reference
  RETURNING payment_method_id, passenger_id, display_name, status
`;

export async function handleSavePaymentMethod({ req, res, corr, pool }) {
  try {
    const parsed = await readJson(req);
    if (!parsed.ok) {
      json(res, 400, err("validation_failed", "invalid request body", corr));
      return;
    }
    const fields = [parsed.body.passengerId, parsed.body.providerReference, parsed.body.displayName];
    if (!fields.every((value) => typeof value === "string" && value.trim().length > 0)) {
      json(res, 400, err("validation_failed", "passengerId, providerReference, displayName required", corr));
      return;
    }
    const [passengerId, providerReference, displayName] = fields.map((value) => value.trim());
    const paymentMethodId = "pm_" + domainId("payment-method", `${passengerId}:${providerReference}`);
    if (!pool) {
      json(res, 201, { paymentMethodId, passengerId, displayName, status: "active" });
      return;
    }
    const saved = await withStore("Postgres insert payment", () =>
      pool.query(UPSERT_METHOD, [paymentMethodId, passengerId, providerReference, displayName])
    );
    const row = saved.rows[0];
    json(res, 201, {
      paymentMethodId: row.payment_method_id,
      passengerId: row.passenger_id,
      displayName: row.display_name,
      status: row.status,
    });
  } catch (e) {
    sendCaught(res, corr, e, "save payment method failed");
  }
}
