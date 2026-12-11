import { err, json, sendCaught } from "../http.js";
import { isFareNotFound } from "../fare.js";
import { authorization } from "../metrics.js";
import { readJson, rejectMethod, rejectValidation } from "./shared.js";
import { authorizeEstimate, EstimateRejected } from "./estimate-operation.js";

export async function handleAuthorize(context) {
  try { await authorizeRequest(context); }
  catch (error) { rejectAuthorization(context, error); }
}

async function authorizeRequest({ req, res, corr, ...dependencies }) {
  const parsed = await readJson(req);
  if (!parsed.ok) return rejectValidation(res, corr, "estimate", "invalid request body");
  const input = parseEstimateBody(parsed.body);
  if (!input) return rejectValidation(res, corr, "estimate", "passengerId, paymentMethodId, fareEstimateId required");
  const response = await authorizeEstimate(input, { ...dependencies, corr });
  authorization("estimate", "authorized");
  json(res, 200, response);
}

function parseEstimateBody({ passengerId, paymentMethodId, fareEstimateId }) {
  if (![passengerId, paymentMethodId, fareEstimateId].every(value => typeof value === "string" && value.trim().length > 0)) return null;
  return { passengerId, paymentMethodId, fareEstimateId };
}

function rejectAuthorization({ res, corr }, error) {
  if (isFareNotFound(error)) error = new EstimateRejected("invalid_fare");
  if (!(error instanceof EstimateRejected)) {
    authorization("estimate", "error");
    return sendCaught(res, corr, error, "authorize failed");
  }
  if (error.reason === "method") return rejectMethod(res, corr, error.method, "estimate");
  const failures = {
    unavailable: [503, "unavailable", "fare-service unavailable", "unavailable"],
    invalid_fare: [402, "payment_required", "fare estimate is not valid", "invalid_fare"],
    declined: [402, "payment_required", "authorization declined", "rejected"],
  };
  const [status, code, message, metric] = failures[error.reason];
  authorization("estimate", metric);
  json(res, status, err(code, message, corr));
}
