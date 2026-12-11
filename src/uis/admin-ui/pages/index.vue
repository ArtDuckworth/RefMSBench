<template>
  <section>
    <div class="panel">
      <h1>Health</h1>
      <p class="status">
        {{ health.status || "unknown" }} ·
        <a href="http://localhost:9090" target="_blank" rel="noreferrer"
          >Prometheus</a
        >
        ·
        <a href="http://localhost:16686" target="_blank" rel="noreferrer"
          >Jaeger</a
        >
      </p>
      <div
        class="table-scroll"
        role="region"
        aria-label="Health checks"
        tabindex="0"
      >
        <table>
          <thead>
            <tr>
              <th scope="col">Service</th>
              <th scope="col">Probe</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(status, name) in health.checks || {}" :key="name">
              <td>{{ name }}</td>
              <td :class="status === 'ok' ? 'ok' : 'err'">{{ status }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="row">
        <button
          type="button"
          class="secondary"
          @click="runCommand(polling.refresh)"
          :disabled="busy"
        >
          Refresh
        </button>
        <button type="button" class="secondary" @click="logout">Log out</button>
      </div>
    </div>
    <ResourceTable title="Rides" :columns="['Ride', 'Status', 'Passenger', 'Driver']">
      <tr v-for="ride in rides" :key="ride.rideId">
        <td>{{ ride.rideId }}</td>
        <td>{{ ride.status }}</td>
        <td>{{ ride.passengerId }}</td>
        <td>{{ ride.driverId || "—" }}</td>
      </tr>
    </ResourceTable>
    <ResourceTable title="Drivers" :columns="['Driver', 'Availability']">
      <tr v-for="d in drivers" :key="d.driverId">
        <td>{{ d.displayName || d.driverId }}</td>
        <td>{{ d.availability }}</td>
      </tr>
    </ResourceTable>
    <ResourceTable title="Passengers" :columns="['Passenger', 'Status']">
      <tr v-for="p in passengers" :key="p.passengerId">
        <td>{{ p.displayName || p.passengerId }}</td>
        <td>{{ p.status }}</td>
      </tr>
    </ResourceTable>
    <ResourceTable title="Recent notifications" :columns="['When', 'Key']">
      <tr v-for="(n, i) in notifications" :key="i">
        <td>{{ n.at }}</td>
        <td>{{ n.routingKey }}</td>
      </tr>
    </ResourceTable>
  </section>
</template>

<script setup lang="ts">
import { createPoller } from "../../shared/lib/gateway.mjs";

const { client } = defineProps<{ client: ReturnType<typeof useGateway> }>();
const { session, busy, logout, request, runCommand } = client;
const pollMs = Number(useRuntimeConfig().public.pollMs);
const health = ref<any>({});
const rides = ref<any[]>([]);
const drivers = ref<any[]>([]);
const passengers = ref<any[]>([]);
const notifications = ref<any[]>([]);

async function refreshSnapshot() {
  if (!session.token) return;
  const [h, r, d, p, n] = await Promise.all(
    [
      "/admin/health",
      "/admin/rides",
      "/admin/drivers",
      "/admin/passengers",
      "/admin/notifications",
    ].map((path) => request(path)),
  );
  if ((h.ok || h.status === 503) && h.body?.checks) health.value = h.body;
  if (r.ok) rides.value = r.body.rides || [];
  if (d.ok) drivers.value = d.body.drivers || [];
  if (p.ok) passengers.value = p.body.passengers || [];
  if (n.ok) notifications.value = n.body.notifications || [];
}

const polling = createPoller(refreshSnapshot, pollMs);
onMounted(polling.start);
onBeforeUnmount(polling.stop);
</script>

<style scoped>
section :deep(th), section :deep(td) { white-space: nowrap; }
section :deep(.table-scroll) { max-height: 24rem; overflow: auto; }
section :deep(th) { position: sticky; top: 0; background: var(--panel); }
</style>
