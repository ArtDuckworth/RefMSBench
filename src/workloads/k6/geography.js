/**
 * Kyiv city fixture geography. Keep the bbox and the 20×20 cell grid in lockstep
 * with src/initial-state/geography-kyiv.json, which is the source for the named
 * landmarks (Maidan → Troieshchyna and the rest); this module works in cell
 * centres spanning the whole bbox, as scored k6 and Redis GEO do.
 *
 * Trips are drawn, not fixed. `destination` used to offset the pickup by half
 * the grid, and because half of 400 cells is a whole number of rows that put
 * every destination in the pickup's own column exactly ten rows away: every ride
 * in every scenario was the same ~21 km journey due north. fare-service was
 * therefore measured at one point in its input space, and any distance band
 * beyond that point was never executed. Distance now comes from the shared ride
 * model, so a scored run spans the same right-skewed spread live traffic does
 * and the settled distance can be derived from the trip that was quoted.
 */
import { seededUnit } from "./seed.js";
import { TRIP_SECONDS, metersBetween, metersForSeconds, triangular } from "./ride-model.mjs";

export const MIN_LAT = 50.213;
export const MAX_LAT = 50.591;
export const MIN_LNG = 30.236;
export const MAX_LNG = 30.826;
export const GRID = 20;
const CELLS = GRID * GRID;

// Distinct salts so trip length and heading are independent of each other and of
// every other seeded decision (see seed.js).
const DISTANCE_SALT = "trip:";
const BEARING_SALT = "bearing:";
const HOME_SALT = "home:";
const JITTER_LAT_SALT = "jitlat:";
const JITTER_LNG_SALT = "jitlng:";

const KM_PER_DEGREE_LAT = 110.574;
const KM_PER_DEGREE_LNG = 111.32;
const CELL_LAT = (MAX_LAT - MIN_LAT) / GRID;
const CELL_LNG = (MAX_LNG - MIN_LNG) / GRID;
// Of a cell half-width, so an offset position stays inside its own cell.
const JITTER_CELLS = 0.4;

export function cell(index) {
  const i = ((index % CELLS) + CELLS) % CELLS;
  const col = i % GRID;
  const row = Math.floor(i / GRID);
  return {
    latitude: MIN_LAT + ((row + 0.5) / GRID) * (MAX_LAT - MIN_LAT),
    longitude: MIN_LNG + ((col + 0.5) / GRID) * (MAX_LNG - MIN_LNG),
  };
}

// S04 and S05 retain accepted reservations. k6 restarts the iteration index
// at measurement, so keep warm-up in the last two rows of the fixture grid.
// The same schedule applies to both conditions and both duration modes.
export function matchingTripIndex(phase, iteration) {
  const warmStart = GRID * (GRID - 2);
  const warm = phase === "warmup_rides";
  if ((!warm && phase !== "scored_rides") || !Number.isSafeInteger(iteration) ||
      iteration < 0 || iteration >= (warm ? CELLS - warmStart : warmStart)) {
    throw new Error("Matching iteration outside the disjoint pickup schedule");
  }
  return (warm ? warmStart : 0) + iteration;
}

export function pickup(iteration = 0) {
  return cell(iteration);
}

/**
 * Folds a coordinate back inside the bbox instead of clamping to its edge.
 * Clamping would pile destinations onto the boundary and shorten every trip that
 * started near it; reflecting preserves the drawn distance distribution.
 */
function reflect(value, min, max) {
  const span = max - min;
  let t = (value - min) % (2 * span);
  if (t < 0) t += 2 * span;
  return min + (t > span ? 2 * span - t : t);
}

/**
 * Trip length for an iteration, in metres, before the bbox is applied. Drawn
 * from the same duration distribution live traffic uses, at the same average
 * speed, so both modes quote trips of the same shape.
 */
function drawnMeters(iteration) {
  const seconds = triangular(seededUnit(DISTANCE_SALT, iteration), TRIP_SECONDS[0], TRIP_SECONDS[1], TRIP_SECONDS[2]);
  return metersForSeconds(seconds);
}

export function destination(iteration = 0) {
  const origin = pickup(iteration);
  const km = drawnMeters(iteration) / 1000;
  const bearing = seededUnit(BEARING_SALT, iteration) * 2 * Math.PI;
  const dLat = (km * Math.cos(bearing)) / KM_PER_DEGREE_LAT;
  const dLng =
    (km * Math.sin(bearing)) / (KM_PER_DEGREE_LNG * Math.cos((origin.latitude * Math.PI) / 180));
  return {
    latitude: reflect(origin.latitude + dLat, MIN_LAT, MAX_LAT),
    longitude: reflect(origin.longitude + dLng, MIN_LNG, MAX_LNG),
  };
}

/**
 * What the driver actually covered, measured on the pair the fare was quoted
 * for. Derived rather than drawn so a completion cannot contradict its own
 * estimate: reflection off the bbox can shorten a trip, and the settled distance
 * has to be the one that survived it.
 */
export function tripMeters(iteration = 0) {
  return metersBetween(pickup(iteration), destination(iteration));
}

/**
 * Offsets a cell centre inside its own cell, from two uniform draws.
 *
 * `cell()` returns exact centres, so every driver reporting the same cell
 * reports the identical coordinate. The nearby search orders candidates by
 * distance and keeps the closest 20, and co-located drivers are all at distance
 * zero from each other, so which 20 come back is a tie-break rather than a
 * choice. Offsetting also happens to be what real fleets look like.
 */
export function jitterWithinCell(base, uLat, uLng) {
  return {
    latitude: base.latitude + (uLat - 0.5) * 2 * JITTER_CELLS * CELL_LAT,
    longitude: base.longitude + (uLng - 0.5) * 2 * JITTER_CELLS * CELL_LNG,
  };
}

/**
 * Where driver `slot` reports itself on its `sequence`th ping.
 *
 * A driver holds a neighbourhood. Ping positions used to walk the grid in
 * iteration order, which put consecutive samples from the same driver a whole
 * cell apart — 2.1 km every 50 ms at S03's rate, and further once a cohort
 * shared the counter. At 22 km/h a driver covers about 730 m across a
 * 120-second scored window, less than one 2.1 km cell, so the cell is the right
 * granularity for a scored run and the jitter carries the per-ping movement.
 *
 * Homes are seeded rather than strided so a small cohort still spreads over the
 * bbox instead of lining up along one column.
 */
export function driverPing(slot, sequence) {
  const home = cell(Math.floor(seededUnit(HOME_SALT, slot) * CELLS));
  const key = `${slot}:${sequence}`;
  return jitterWithinCell(home, seededUnit(JITTER_LAT_SALT, key), seededUnit(JITTER_LNG_SALT, key));
}
