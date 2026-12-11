<script setup>
defineProps({
  consoles: { type: Array, required: true },
  apps: { type: Array, required: true },
});
</script>

<template>
  <section class="panel view-panel" aria-labelledby="links-heading">
    <h2 id="links-heading">Links</h2>
    <div class="panel-body">
      <p class="hint">
        Enable dashboards and product apps on Stack. Links open in a new tab.
      </p>
      <div class="link-groups">
        <section class="link-group" aria-labelledby="links-consoles">
          <h3 id="links-consoles">Consoles</h3>
          <ul class="link-list">
            <li v-for="item in consoles" :key="item.href">
              <a
                class="text-link"
                :href="item.href"
                :aria-label="`${item.label} (opens in new tab)`"
                target="_blank"
                rel="noopener noreferrer"
              >
                {{ item.label }}
              </a>
            </li>
          </ul>
        </section>
        <section class="link-group" aria-labelledby="links-apps">
          <h3 id="links-apps">Apps</h3>
          <div class="logins">
            <div v-for="app in apps" :key="app.href" class="login-row">
              <a
                class="text-link"
                :href="app.href"
                :aria-label="`${app.label} (opens in new tab)`"
                target="_blank"
                rel="noopener noreferrer"
              >
                {{ app.label }}
              </a>
              <code>{{ app.email }}</code>
              <code>{{ app.password }}</code>
            </div>
          </div>
        </section>
      </div>
    </div>
  </section>
</template>
