/**
 * How long a ride takes and how far it goes.
 *
 * One source for both traffic modes. Live traffic plays these on the wall clock
 * at a compressed scale; scored scenarios play them on the frozen domain clock.
 * The figures themselves are a property of urban ride-hailing, not of either
 * runner, and keeping two copies would let a scored run's fare disagree with the
 * distance the same model predicts.
 *
 * `.mjs` because no package.json governs this directory, so Node would
 * otherwise read it as CommonJS; Command centre's server imports the sizing
 * built on top of this. k6 resolves by path and does not mind the extension.
 *
 * The figures form part of the public workload configuration.
 */

// Seconds, before any time scale is applied.
export const PICKUP_SECONDS = [90, 240, 600]; // driver en route: ~4 min typical
export const TRIP_SECONDS = [240, 780, 2400]; // urban trip: ~13 min median
export const RATING_SECONDS = [10, 45, 180]; // rating prompt appears right after drop-off
export const CANCEL_SECONDS = [20, 60, 150]; // riders bail early, while still waiting
export const AVERAGE_SPEED_KMH = 22; // urban ride-hailing average

/**
 * Triangular draw. Ride-hailing pickup and trip durations are right-skewed: a
 * floor set by traffic, a common case, and a long tail. Two parameters cannot
 * express that; three can, without needing a fitted distribution.
 */
export function triangular(u, min, mode, max) {
  const span = max - min;
  const c = (mode - min) / span;
  if (u < c) return min + Math.sqrt(u * span * (mode - min));
  return max - Math.sqrt((1 - u) * span * (max - mode));
}

/** The mean of a triangular draw is the mean of its three parameters. */
export function meanOf(triple) {
  return (triple[0] + triple[1] + triple[2]) / 3;
}

export function metersForSeconds(seconds) {
  return Math.round((seconds / 3600) * AVERAGE_SPEED_KMH * 1000);
}

export function secondsForMeters(meters) {
  return (meters / 1000 / AVERAGE_SPEED_KMH) * 3600;
}

/** Distance of a typical trip. Used where a per-ride figure is not recoverable. */
export const MEAN_TRIP_METERS = metersForSeconds(meanOf(TRIP_SECONDS));

/** Great-circle metres between two `{ latitude, longitude }` points. */
export function metersBetween(from, to) {
  const R = 6371000;
  const rad = Math.PI / 180;
  const dLat = (to.latitude - from.latitude) * rad;
  const dLng = (to.longitude - from.longitude) * rad;
  const h =
    Math.pow(Math.sin(dLat / 2), 2) +
    Math.cos(from.latitude * rad) * Math.cos(to.latitude * rad) * Math.pow(Math.sin(dLng / 2), 2);
  return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(h))));
}
