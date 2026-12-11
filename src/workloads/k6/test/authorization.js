import { BASE, authorizeOwnedEstimate } from "../ride.js";

export const options = {
  scenarios: { scored: { executor: "shared-iterations", vus: 1, iterations: 1 } },
  thresholds: { operation_failures: ["count==1"] },
};

const unavailablePayment = {
  post(url) {
    if (url === `${BASE}/fares/estimate`) return { status: 201, body: '{"fareEstimateId":"fixture"}' };
    if (url === `${BASE}/payments/authorize`) return { status: 503 };
    throw new Error(`Unexpected request: ${url}`);
  },
};

export default function () {
  authorizeOwnedEstimate({}, unavailablePayment);
}
