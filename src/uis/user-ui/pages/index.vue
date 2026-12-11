<template>
  <section>
    <div class="panel">
      <h1>Ride</h1>
      <p class="status">
        Signed in as {{ session.user?.email }} ({{ session.user?.role }})
      </p>
      <div class="row">
        <button type="button" class="secondary" @click="logout">Log out</button>
        <button
          type="button"
          class="secondary"
          @click="runCommand(loadProfile)"
          :disabled="busy"
        >
          Refresh profile
        </button>
      </div>
      <div class="row">
        <label>Display name <input v-model="displayName" /></label>
        <label>Phone <input v-model="phoneNumber" /></label>
      </div>
      <button type="button" @click="runCommand(saveProfile)" :disabled="busy">
        Save profile
      </button>
      <h2 class="payment-title">Demo payment method</h2>
      <p class="status">{{ paymentMethodId ? "Payment method saved" : "Save your profile, then add a demo payment method before requesting a ride." }}</p>
      <div class="row">
        <label>Payment reference <input v-model="paymentReference" /></label>
        <label>Payment label <input v-model="paymentLabel" /></label>
      </div>
      <button type="button" @click="runCommand(savePaymentMethod)" :disabled="busy || !profileReady">Save payment method</button>
    </div>
    <div class="panel">
      <h2>Estimate and request</h2>
      <div class="row">
        <label
          >Pickup lat
          <input v-model.number="pickupLat" type="number" step="0.0001" :disabled="busy"
        /></label>
        <label
          >Pickup lng
          <input v-model.number="pickupLng" type="number" step="0.0001" :disabled="busy"
        /></label>
        <label
          >Dropoff lat
          <input v-model.number="destLat" type="number" step="0.0001" :disabled="busy"
        /></label>
        <label
          >Dropoff lng
          <input v-model.number="destLng" type="number" step="0.0001" :disabled="busy"
        /></label>
      </div>
      <div class="row">
        <button type="button" @click="runCommand(estimate)" :disabled="busy">
          Estimate fare
        </button>
        <button
          type="button"
          @click="runCommand(requestRide)"
          :disabled="busy || !fareEstimateId || !paymentMethodId || activeRide"
        >
          Request ride
        </button>
        <button
          type="button"
          class="danger"
          @click="runCommand(cancelRide)"
          :disabled="busy || !['requested', 'accepted'].includes(rideStatus)"
        >
          Cancel
        </button>
        <button
          type="button"
          @click="runCommand(rateRide)"
          :disabled="busy || rideStatus !== 'completed'"
        >
          Rate 5
        </button>
      </div>
      <p class="status">
        Estimate {{ fareEstimateId || "—" }} · Ride {{ rideId || "—" }} ·
        {{ rideStatus || "idle" }}
      </p>
    </div>
  </section>
</template>

<script setup lang="ts">
import { createPoller } from "../../shared/lib/gateway.mjs";

const { client } = defineProps<{ client: ReturnType<typeof useGateway> }>();
const { session, busy, error, message, logout, request, applyResult, runCommand } = client;
const pollMs = Number(useRuntimeConfig().public.pollMs);
const displayName = ref("");
const phoneNumber = ref("+15550101010");
const pickupLat = ref(50.4501);
const pickupLng = ref(30.5234);
const destLat = ref(50.5126);
const destLng = ref(30.5853);
const fareEstimateId = ref("");
const paymentMethodId = ref("");
const paymentReference = ref("demo-card");
const paymentLabel = ref("Demo card");
const profileReady = ref(false);
const rideId = ref("");
const rideStatus = ref("");
const activeRide = computed(() => ["requested", "accepted", "started"].includes(rideStatus.value));
const trip = computed(() => ({
  pickup: { latitude: pickupLat.value, longitude: pickupLng.value },
  destination: { latitude: destLat.value, longitude: destLng.value },
}));
watch(trip, () => { fareEstimateId.value = ""; });

async function loadProfile() {
  const res = await request("/passengers/me", { expectedStatuses: [404] });
  if (res.status === 404) {
    profileReady.value = false;
    error.value = false;
    message.value = "Save your profile to begin.";
    return;
  }
  applyResult(res, "profile");
  if (res.ok) {
    displayName.value = res.body.displayName || "";
    phoneNumber.value = res.body.phoneNumber || phoneNumber.value;
    paymentMethodId.value = res.body.defaultPaymentMethodId || "";
    profileReady.value = true;
  }
}

async function saveProfile() {
  const res = await request("/passengers/me", {
    method: "PUT",
    body: { displayName: displayName.value, phoneNumber: phoneNumber.value },
  });
  applyResult(res, "save profile");
  if (res.ok) profileReady.value = true;
}

async function savePaymentMethod() {
  const method = await request("/payment-methods", {
    method: "POST",
    body: { providerReference: paymentReference.value, displayName: paymentLabel.value },
  });
  if (!method.ok) return;
  if (typeof method.body.paymentMethodId !== "string" || !method.body.paymentMethodId) {
    error.value = true;
    message.value = "The gateway returned an invalid payment method.";
    return;
  }
  const saved = await request("/passengers/me", {
    method: "PUT",
    body: { displayName: displayName.value, phoneNumber: phoneNumber.value, defaultPaymentMethodId: method.body.paymentMethodId },
  });
  applyResult(saved, "save payment method");
  if (saved.ok) paymentMethodId.value = method.body.paymentMethodId;
}

async function estimate() {
  fareEstimateId.value = "";
  const res = await request("/fares/estimate", {
    method: "POST",
    body: trip.value,
  });
  applyResult(res, "estimate");
  if (res.ok) fareEstimateId.value = res.body.fareEstimateId;
}

async function requestRide() {
  if (activeRide.value || !fareEstimateId.value || !paymentMethodId.value) return;
  const res = await request("/rides", {
    method: "POST",
    body: {
      fareEstimateId: fareEstimateId.value,
      paymentMethodId: paymentMethodId.value,
      ...trip.value,
    },
  });
  applyResult(res, "request");
  if (res.ok) {
    rideId.value = res.body.rideId;
    rideStatus.value = res.body.status;
    fareEstimateId.value = "";
    polling.start();
  }
}

async function cancelRide() {
  const res = await request(`/rides/${rideId.value}/cancel`, {
    method: "PATCH",
    body: { reason: "passenger_cancelled" },
  });
  applyResult(res, "cancel");
  if (res.ok) rideStatus.value = res.body.status || "cancelled";
}

async function rateRide() {
  const res = await request(`/rides/${rideId.value}/rating`, {
    method: "POST",
    body: { score: 5, comment: "RefMSBench demo" },
  });
  applyResult(res, "rate");
}

async function refreshRide() {
  if (!rideId.value || !session.token) return;
  const res = await request(`/rides/${rideId.value}`);
  if (res.ok) {
    rideStatus.value = res.body.status;
    if (["completed", "cancelled", "matching_failed", "failed"].includes(res.body.status))
      polling.stop();
  }
}
const polling = createPoller(refreshRide, pollMs);
onMounted(loadProfile);
onBeforeUnmount(polling.stop);
</script>

<style scoped>
.payment-title { margin-top: 1.25rem; }
</style>
