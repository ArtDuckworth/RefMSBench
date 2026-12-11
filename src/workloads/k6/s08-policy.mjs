// Published cumulative order and weights: changing either changes seeded flows.
export const FLOW_MIX = [
  ["fareEstimate", 0.283],
  ["paymentAuthorization", 0.011],
  ["passengerProfile", 0.006],
  ["driverAvailability", 0.021],
  ["rideRequest", 0.212],
  ["lifecycleTransition", 0.408],
  ["rideRating", 0.059],
];
export const CANCEL_RATE = 0.08;

export function flowForUnit(value) {
  let cumulative = 0;
  for (const [name, weight] of FLOW_MIX) {
    cumulative += weight;
    if (value < cumulative) return name;
  }
  return FLOW_MIX[FLOW_MIX.length - 1][0];
}
