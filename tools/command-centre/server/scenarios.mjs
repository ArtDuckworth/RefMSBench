import { readFileSync } from "node:fs";
import { parse } from "yaml";

function loadScenarios(topology) {
  const file = new URL(`../../../src/benchmark/workloads/workloads-${topology}.yaml`, import.meta.url);
  const { scenarios } = parse(readFileSync(file, "utf8"));
  return scenarios.map(({ id, name, seeds, durationSeconds }) => ({
    id, name, seeds: seeds.map(String), durationSeconds,
  }));
}

export const scenarioCatalog = { v1: loadScenarios("v1"), v2: loadScenarios("v2") };
