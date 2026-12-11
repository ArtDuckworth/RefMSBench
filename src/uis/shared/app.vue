<template>
  <div>
    <a class="skip" href="#main">Skip to content</a>
    <div class="shell">
      <header class="top">
        <strong>RefMSBench {{ config.public.appName }}</strong>
        <span class="role">{{ role }}</span>
      </header>
      <main id="main">
        <NuxtPage v-if="session.token" :key="session.token" :client="client" />
        <form v-else class="panel" @submit.prevent="submit(false)">
          <h1>{{ heading }} sign-in</h1>
          <p class="status">Fixture <code>{{ fixtureEmail }}</code> / <code>{{ fixturePassword }}</code></p>
          <p v-if="role === 'driver'" class="status">Use <code>OFFER_MODE=client</code> to answer offers.</p>
          <div class="row">
            <label>Email <input v-model="email" type="email" autocomplete="username" required /></label>
            <label>Password <input v-model="password" type="password" autocomplete="current-password" required /></label>
          </div>
          <div class="row">
            <button type="submit" :disabled="busy">Log in</button>
            <button v-if="role !== 'admin'" type="button" class="secondary" :disabled="busy" @click="submit(true)">Register</button>
          </div>
        </form>
        <p role="status" aria-live="polite" aria-atomic="true" class="status" :class="error ? 'err' : 'ok'">{{ message }}</p>
      </main>
    </div>
  </div>
</template>

<script setup lang="ts">
const config = useRuntimeConfig();
const headings = { admin: "Operator", driver: "Driver", passenger: "Passenger" };
const role = config.public.appRole as keyof typeof headings;
const heading = headings[role];
const fixtureEmail = `${role}@refmsbench.local`;
const fixturePassword = role === "admin" ? "refmsbench-admin" : "correct-horse-battery";
const email = ref(fixtureEmail);
const password = ref(fixturePassword);
const client = useGateway();
const { session, busy, message, error } = client;

function submit(register: boolean) {
  return client.runCommand(() => client.authenticate({ email: email.value, password: password.value }, register));
}
</script>
