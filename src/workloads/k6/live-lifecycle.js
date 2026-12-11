import { check } from "k6";
import { BASE } from "./ride.js";
import { authed } from "./live-sessions.js";
import {
  cancelSeconds,
  pickupSeconds,
  tripSeconds,
  distanceMeters,
  ratingSeconds,
  unit,
} from "./live-model.js";
import { CANCEL_RATE, RATING_RATE } from "./live-sizing.mjs";
import { TRANSITION_ATTEMPTS, RETRY_BACKOFF_MS } from "./live-options.js";
export function createLifecycle({
  journal,
  driverFor,
  ridesForced,
  ridesStranded,
}) {
  function forceSettle(entry) {
    const cancelled = authed(
      "PATCH",
      `${BASE}/rides/${entry.rideId}/cancel`,
      { reason: "passenger_cancelled" },
      entry.rider,
    );
    if (cancelled.status === 200 || cancelled.status === 404) {
      ridesForced.add(1);
      return;
    }
    if (entry.driver) {
      const completed = authed(
        "PATCH",
        `${BASE}/rides/${entry.rideId}/complete`,
        {
          completedAt: new Date().toISOString(),
          distanceMeters: distanceMeters(entry.trip || tripSeconds(entry.key)),
        },
        entry.driver,
      );
      if (
        completed.status === 200 ||
        completed.status === 409 ||
        completed.status === 404
      ) {
        ridesForced.add(1);
        return;
      }
    }
    ridesStranded.add(1);
    console.warn(
      `live: could not settle ride ${entry.rideId}; its driver stays reserved`,
    );
  }

  // Puts a failed transition back with a widening delay, and forces the ride to a
  // terminal state once it has had its attempts.
  async function retryOrSettle(stage, entry, now) {
    const attempts = (entry.attempts || 0) + 1;
    if (attempts > TRANSITION_ATTEMPTS) {
      forceSettle(entry);
      return;
    }
    await journal.schedule(stage, {
      ...entry,
      attempts,
      dueAt: now + attempts * RETRY_BACKOFF_MS,
    });
  }

  async function settleMatching(data, entry, now) {
    const got = authed(
      "GET",
      `${BASE}/rides/${entry.rideId}`,
      null,
      entry.rider,
    );
    if (got.status === 404) {
      return;
    }
    if (got.status !== 200) {
      await retryOrSettle("matching", entry, now);
      return;
    }
    const ride = JSON.parse(got.body);
    if (ride.status === "accepted") {
      const cancels = unit("cancel", entry.key) < CANCEL_RATE;
      const wait = cancels
        ? cancelSeconds(entry.key)
        : pickupSeconds(entry.key);
      await journal.schedule("pickup", {
        rideId: entry.rideId,
        rider: entry.rider,
        driver: driverFor(data, ride.driverId),
        key: entry.key,
        cancels,
        dueAt: now + wait * 1000,
      });
      return;
    }
    if (ride.status !== "requested") {
      return; // Already terminal — matching failed, or a sweep retired it.
    }
    if (now >= entry.expiresAt) {
      // Matching has had longer than its own 30s budget. Leaving the ride in
      // `requested` would keep a non-terminal row for the rest of the run, and a
      // rider who waits a minute for a car that never comes gives up anyway.
      forceSettle(entry);
      return;
    }
    await journal.schedule("matching", { ...entry, dueAt: now + 2000 });
  }

  async function advancePickup(entry, now) {
    if (entry.cancels) {
      const res = authed(
        "PATCH",
        `${BASE}/rides/${entry.rideId}/cancel`,
        { reason: "passenger_cancelled" },
        entry.rider,
      );
      check(res, { "cancel 200": (r) => r.status === 200 });
      if (res.status === 200 || res.status === 404) {
        return;
      }
      if (res.status === 409) {
        // No longer cancellable, so it is already under way and still holds its
        // driver; completing is the only route left.
        forceSettle(entry);
        return;
      }
      await retryOrSettle("pickup", entry, now);
      return;
    }
    const res = authed(
      "PATCH",
      `${BASE}/rides/${entry.rideId}/start`,
      { startedAt: new Date().toISOString() },
      entry.driver,
    );
    check(res, { "start 200": (r) => r.status === 200 });
    if (res.status === 404) {
      return;
    }
    if (res.status !== 200 && res.status !== 409) {
      await retryOrSettle("pickup", entry, now);
      return;
    }
    // A 409 means the ride is no longer `accepted`. Scheduling the trip anyway
    // settles it either way: the completion succeeds if it was already started,
    // and conflicts harmlessly if it was cancelled.
    const trip = tripSeconds(entry.key);
    await journal.schedule("trip", {
      ...entry,
      attempts: 0,
      dueAt: now + trip * 1000,
      trip,
    });
  }

  async function advanceTrip(entry, now) {
    const res = authed(
      "PATCH",
      `${BASE}/rides/${entry.rideId}/complete`,
      {
        completedAt: new Date().toISOString(),
        distanceMeters: distanceMeters(entry.trip),
      },
      entry.driver,
    );
    check(res, { "complete 200": (r) => r.status === 200 });
    if (res.status === 409 || res.status === 404) {
      return; // Already terminal.
    }
    if (res.status !== 200) {
      await retryOrSettle("trip", entry, now);
      return;
    }
    if (unit("rates", entry.key) < RATING_RATE) {
      await journal.schedule("rating", {
        rideId: entry.rideId,
        rider: entry.rider,
        key: entry.key,
        dueAt: now + ratingSeconds(entry.key) * 1000,
      });
    }
  }

  function submitRating(entry) {
    const score = unit("score", entry.key) < 0.82 ? 5 : 4;
    const res = authed(
      "POST",
      `${BASE}/rides/${entry.rideId}/rating`,
      { score, comment: score === 5 ? "Great ride." : "Fine." },
      entry.rider,
    );
    check(res, { "rating 201": (r) => r.status === 201 });
  }

  /**
   * One transition per iteration, latest stage first so drivers are released
   * before more rides are matched onto them.
   */
  async function lifecycleFlow(data) {
    const now = Date.now();
    const trip = await journal.takeDue("trip", now);
    if (trip) {
      await advanceTrip(trip, now);
      return;
    }
    const pickup = await journal.takeDue("pickup", now);
    if (pickup) {
      await advancePickup(pickup, now);
      return;
    }
    const matching = await journal.takeDue("matching", now);
    if (matching) {
      await settleMatching(data, matching, now);
      return;
    }
    const rating = await journal.takeDue("rating", now);
    if (rating) {
      submitRating(rating);
    }
  }

  return lifecycleFlow;
}
