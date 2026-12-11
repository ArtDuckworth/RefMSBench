import { matchingScenario } from "./matching.js";

export const { setup, requestRide, updateLocation } = matchingScenario("s04", "1004");
export { options, teardown } from "./matching.js";
export { handleSummary } from "./checked.js";
