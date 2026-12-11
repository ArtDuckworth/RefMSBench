import { matchingScenario } from "./matching.js";

export const { setup, requestRide, updateLocation } = matchingScenario("s05", "1005");
export { options, teardown } from "./matching.js";
export { handleSummary } from "./checked.js";
