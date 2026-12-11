/**
 * Roster sizing for live (unscored) traffic.
 *
 * This module is deliberately free of k6 imports so that Command centre's Node
 * server can import the same arithmetic it runs. The sliders on the Traffic tab
 * show the roster a given demand needs, and that number has to be the one
 * live.js will actually use — a second copy of Little's Law in the UI would
 * drift the first time either side was tuned.
 *
 * The ride durations the sizing is built on live in `ride-model.mjs`, which
 * scored scenarios import too, and are re-exported here so live callers keep one
 * import. `.mjs` rather than `.js` because no package.json governs this
 * directory, so Node would otherwise read it as CommonJS and reject the exports.
 * k6 resolves imports by path and does not mind the extension.
 *
 * The figures form part of the public workload configuration.
 */
import {
  AVERAGE_SPEED_KMH,
  CANCEL_SECONDS,
  PICKUP_SECONDS,
  RATING_SECONDS,
  TRIP_SECONDS,
  meanOf,
  triangular,
} from "./ride-model.mjs";

export {
  AVERAGE_SPEED_KMH,
  CANCEL_SECONDS,
  PICKUP_SECONDS,
  RATING_SECONDS,
  TRIP_SECONDS,
  triangular,
};

// Matched rides cancelled by the passenger. Mature markets report 6-10%.
export const CANCEL_RATE = 0.08;
// Completions the passenger rates. 29.8% on the current Uber UI.
export const RATING_RATE = 0.33;
// Share of a driver's session spent online.
export const ONLINE_RATE = 0.85;

/**
 * Business mix for riders who already have an account. Booking is 44% of the
 * fare estimates issued, matching the industry funnel. What happens after
 * booking is driven by the clock rather than by this mix, and rating is driven
 * by drop-off, so neither appears here.
 */
export const RIDER_MIX = [
  ["fareEstimate", 0.524],
  ["rideRequest", 0.44],
  ["paymentAuthorization", 0.03],
  ["passengerProfile", 0.006],
];
export const BOOKING_WEIGHT = RIDER_MIX.find(([name]) => name === "rideRequest")[1];

/**
 * How long a booked ride holds a driver, on the scaled clock. A driver is
 * reserved from the match until drop-off, so this is the term that decides how
 * large a fleet the demand needs.
 */
export function meanOccupancySeconds(cancelRate, timeScale) {
  const completes = meanOf(PICKUP_SECONDS) + meanOf(TRIP_SECONDS);
  return ((1 - cancelRate) * completes + cancelRate * meanOf(CANCEL_SECONDS)) * timeScale;
}

// Sizing discounts and headroom.
export const TARGET_UTILISATION = 0.6; // trip time as a share of online time
export const RIDER_HEADROOM = 3; // riders per concurrent ride, so few ride twice at once
export const PING_INTERVAL_SECONDS = 20; // must stay under the 60s freshness window
export const MIN_RIDERS = 40;
export const TRANSITIONS_PER_RIDE = 6;
// Accounts onboarded relative to the active roster, so the sliders have room to
// move without registering anyone mid-run.
export const CEILING_FACTOR = 2;

/**
 * The roster a given demand needs, by Little's Law: a driver is held from the
 * match until drop-off, so the number concurrently busy is the booking rate
 * times that occupancy. Two discounts on top — drivers are not productive every
 * second they are online, and a share of them is off shift at any moment.
 *
 * Sizing this by hand is not a detail that can be left approximate: 12 drivers
 * against 1.3 bookings per second left 92% of requests with no candidate within
 * the 3 km search radius and made "no match" the dominant outcome.
 */
export function sizeRoster({ rate, timeScale, signupsPerMinute }) {
  const bookingRate = rate * BOOKING_WEIGHT + (signupsPerMinute / 60) * 0.5;
  const occupancySeconds = meanOccupancySeconds(CANCEL_RATE, timeScale);
  const concurrentRides = bookingRate * occupancySeconds;
  const drivers = Math.ceil(concurrentRides / (TARGET_UTILISATION * ONLINE_RATE));
  const riders = Math.max(MIN_RIDERS, Math.ceil(concurrentRides * RIDER_HEADROOM));
  return {
    bookingRate,
    occupancySeconds,
    concurrentRides,
    drivers,
    riders,
    pingRate: Math.max(4, Math.ceil(drivers / PING_INTERVAL_SECONDS)),
    // Each lifecycle iteration performs at most one transition and a ride needs
    // about six, with headroom because iterations that find nothing due still
    // consume their slot.
    lifecycleRate: Math.max(8, Math.ceil(bookingRate * TRANSITIONS_PER_RIDE * 3)),
  };
}
