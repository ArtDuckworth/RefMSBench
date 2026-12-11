<template>
  <div class="panel">
    <h2>{{ title }}</h2>
    <div class="table-scroll" role="region" :aria-label="title" tabindex="0">
      <table>
        <thead>
          <tr>
            <th v-for="column in columns" :key="column" scope="col">{{ column }}</th>
          </tr>
        </thead>
        <tbody><slot /></tbody>
      </table>
    </div>
  </div>
</template>

<script setup lang="ts">
defineProps<{ title: string; columns: string[] }>();
</script>
