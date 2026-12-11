import { PASSENGER_LIST_LIMIT, updateProfile } from "../profile.js";

export function memoryStore(seed = []) {
  const profiles = new Map(seed.map(profile => [profile.passengerId, structuredClone(profile)]));
  return {
    async get(id) {
      return structuredClone(profiles.get(id) ?? null);
    },
    async list() {
      return structuredClone([...profiles.values()].slice(0, PASSENGER_LIST_LIMIT));
    },
    async upsert(id, fields) {
      const next = updateProfile(id, profiles.get(id), structuredClone(fields));
      profiles.set(id, next);
      return structuredClone(next);
    },
  };
}
