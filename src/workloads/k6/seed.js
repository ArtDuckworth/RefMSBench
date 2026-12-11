/**
 * Seeded uniform draws for scored scenarios.
 *
 * Its own module because both `ride.js` and `geography.js` need it and they
 * already depend on each other in one direction; putting it in either would
 * make that cycle.
 *
 * Determinism does not require constant values, only that every value be
 * derivable from the seed. That is what lets a scored scenario draw a realistic
 * spread of trip distances and still let the oracle re-derive the run.
 */
import crypto from "k6/crypto";

const UINT32 = 4294967296;

export const SEED = __ENV.SCENARIO_SEED || "";

/**
 * Independent decisions must use distinct salts. S08 already spends
 * sha256(seed:corr) on flow selection, so a second unsalted draw on the same
 * correlation id is confined to that flow's slice of the probability space: a
 * corr that picked lifecycleTransition necessarily hashes above the slice's
 * lower bound, which silently made the S08 cancel branch unreachable.
 *
 * The digest layout is a published contract shared with the evaluator, so
 * the salt concatenates without a separator of its own.
 */
export function seededUnit(salt, key) {
  const digest = crypto.sha256(`${SEED}:${salt}${key}`, "hex");
  return parseInt(digest.substring(0, 8), 16) / UINT32;
}
