<template>
  <section>
    <div class="panel">
      <h1>On shift</h1>
      <p class="status">
        {{ session.user?.email }} · availability {{ availability || "unknown" }}
      </p>
      <div class="row">
        <button
          type="button"
          :disabled="busy"
          @click="runCommand(() => setAvailability('available'))"
        >
          Go online
        </button>
        <button
          type="button"
          class="secondary"
          :disabled="busy"
          @click="runCommand(() => setAvailability('unavailable'))"
        >
          Go offline
        </button>
        <button
          type="button"
          class="secondary"
          @click="runCommand(pushLocation)"
          :disabled="busy"
        >
          Send location
        </button>
        <button type="button" class="secondary" @click="logout">Log out</button>
      </div>
    </div>
    <div class="panel">
      <h2>Open offers</h2>
      <p class="status" v-if="!offers.length">
        No open offers.
      </p>
      <div
        v-else
        class="table-scroll"
        role="region"
        aria-label="Open offers"
        tabindex="0"
      >
        <table>
          <thead>
            <tr>
              <th>Command</th>
              <th>Ride</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="offer in offers" :key="offer.commandId">
              <td>{{ offer.commandId }}</td>
              <td>{{ offer.rideId }}</td>
              <td>
                <button
                  type="button"
                  :disabled="busy"
                  @click="runCommand(() => respond(offer.commandId, 'accept'))"
                >
                  Accept
                </button>
                <button
                  type="button"
                  class="danger"
                  :disabled="busy"
                  @click="runCommand(() => respond(offer.commandId, 'decline'))"
                >
                  Decline
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
    <div class="panel">
      <h2>Assigned ride</h2>
      <p class="status">{{ rideId || "none" }} · {{ rideStatus || "idle" }}</p>
      <div class="row">
        <button
          type="button"
          @click="runCommand(startRide)"
          :disabled="busy || rideStatus !== 'accepted'"
        >
          Start
        </button>
        <button
          type="button"
          @click="runCommand(completeRide)"
          :disabled="busy || rideStatus !== 'started'"
        >
          Complete
        </button>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { createPoller } from "../../shared/lib/gateway.mjs";

const { client } = defineProps<{ client: ReturnType<typeof useGateway> }>();
const { session, busy, logout, request, applyResult, runCommand } = client;
const pollMs = Number(useRuntimeConfig().public.pollMs);
const availability = ref("");
const offers = ref<any[]>([]);
const rideId = ref("");
const rideStatus = ref("");
const lat = ref(50.4501);
const lng = ref(30.5234);

async function setAvailability(next: string) {
  const res = await request("/drivers/me/availability", {
    method: "PATCH",
    body: { availability: next },
  });
  applyResult(res, "availability");
  if (res.ok) availability.value = res.body.availability;
}

async function pushLocation() {
  const res = await request("/drivers/location", {
    method: "POST",
    body: {
      latitude: lat.value,
      longitude: lng.value,
      observedAt: new Date().toISOString(),
    },
  });
  applyResult(res, "location");
}

async function respond(commandId: string, decision: string) {
  const res = await request(
    `/drivers/me/offers/${commandId}/response`,
    {
      method: "POST",
      body: { decision },
    },
  );
  applyResult(res, "offer");
  await polling.refresh();
}

async function startRide() {
  const res = await request(`/rides/${rideId.value}/start`, {
    method: "PATCH",
    body: { startedAt: new Date().toISOString() },
  });
  applyResult(res, "start");
  if (res.ok) rideStatus.value = res.body.status;
}

async function completeRide() {
  const res = await request(`/rides/${rideId.value}/complete`, {
    method: "PATCH",
    body: { completedAt: new Date().toISOString(), distanceMeters: 4200 },
  });
  applyResult(res, "complete");
  if (res.ok) rideStatus.value = res.body.status;
}

async function refreshSnapshot() {
  if (!session.token) return;
  const [me, open, ride] = await Promise.all(
    ["/drivers/me", "/drivers/me/offers", "/drivers/me/ride"].map((path) =>
      request(path, {
        expectedStatuses: path === "/drivers/me/ride" ? [404] : [],
      }),
    ),
  );
  if (me.ok) availability.value = me.body.availability;
  if (open.ok) offers.value = open.body.offers || [];
  if (ride.ok) {
    rideId.value = ride.body.rideId;
    rideStatus.value = ride.body.status;
  } else if (ride.status === 404 && rideStatus.value !== "completed") {
    rideId.value = "";
    rideStatus.value = "";
  }
}

const polling = createPoller(refreshSnapshot, pollMs);
onMounted(polling.start);
onBeforeUnmount(polling.stop);
</script>
