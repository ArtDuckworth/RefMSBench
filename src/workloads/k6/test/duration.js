import { sleep } from "k6";

export const options = {
  scenarios: {
    scored: {
      executor: "constant-arrival-rate", rate: 2, timeUnit: "1s",
      duration: "1s", startTime: "0s", gracefulStop: "1s", preAllocatedVUs: 1,
    },
  },
};

export function setup() { sleep(0.2); }
export default function () { sleep(0.01); }
// Use the benchmark's actual QUICK drain to verify the lower-bound contract.
export function teardown() { sleep(5); }
export { handleSummary } from "../checked.js";
