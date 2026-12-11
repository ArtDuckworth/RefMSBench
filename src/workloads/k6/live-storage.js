export function createRoster(client, namespace) {
  const key = (name) => `refmsbench:live:${namespace}:${name}`;

  async function readNumber(name, fallback) {
    try {
      const raw = await client.get(key(name));
      const n = Number(raw);
      return Number.isFinite(n) && n >= 0 ? n : fallback;
    } catch (_) {
      return fallback; // Never set, or Redis briefly unreachable.
    }
  }

  function writeNumber(name, value) {
    return client.set(key(name), String(Math.max(0, Math.round(value))), 0);
  }

  // Per-VU, and deliberately stale for a moment. The rider and telemetry flows
  // consult the window every iteration, and at the ping rate a large fleet
  // needs that would be a Redis round trip per ping to read a number a human
  // changes by hand.
  const CACHE_MS = 2000;
  let cache = { at: 0, riders: 0, drivers: 0 };

  return {
    /** Called from setup, so the sliders can bound themselves to what exists. */
    async publish(ceiling, active) {
      await writeNumber("ceiling:riders", ceiling.riders);
      await writeNumber("ceiling:drivers", ceiling.drivers);
      await writeNumber("active:riders", active.riders);
      await writeNumber("active:drivers", active.drivers);
      await writeNumber("applied:drivers", active.drivers);
    },
    async active(fallback) {
      const now = Date.now();
      if (now - cache.at < CACHE_MS) {
        return cache;
      }
      const riders = await readNumber("active:riders", fallback.riders);
      const drivers = await readNumber("active:drivers", fallback.drivers);
      cache = { at: now, riders, drivers };
      return cache;
    },
    // How much of the fleet the roster worker has actually put on shift, which
    // trails the slider while it walks the fleet one driver at a time.
    appliedDrivers: (fallback) => readNumber("applied:drivers", fallback),
    setAppliedDrivers: (n) => writeNumber("applied:drivers", n),
  };
}

export const JOURNAL_BOUND = 512;

export function createJournal(client, namespace) {
  const key = (stage) => `refmsbench:live:${namespace}:${stage}`;
  return {
    async schedule(stage, entry) {
      const k = key(stage);
      await client.lpush(k, JSON.stringify(entry));
      try {
        // Keep the tail. Entries are pushed at the head, so the tail holds the
        // rides closest to finishing: dropping those would strand them in a
        // non-terminal state forever, with no server-side reaper to recover.
        await client.ltrim(k, -JOURNAL_BOUND, -1);
      } catch (_) {
        // Bound is best-effort; the worker still drains without it.
      }
    },
    // Returns the oldest entry that has come due, or null. Durations are drawn
    // per ride, so insertion order only approximates due order: probe a few
    // from the tail so one long pickup cannot block the rides behind it, then
    // put the not-yet-due ones back in the order they were in.
    async takeDue(stage, nowMs, probe = 3) {
      const held = [];
      let found = null;
      for (let i = 0; i < probe; i++) {
        let raw;
        try {
          raw = await client.rpop(key(stage));
        } catch (_) {
          break;
        }
        if (!raw) {
          break;
        }
        let entry;
        try {
          entry = JSON.parse(raw);
        } catch (_) {
          continue; // Drop unparseable entries rather than spin on them.
        }
        if (entry.dueAt <= nowMs) {
          found = entry;
          break;
        }
        held.push(raw);
      }
      for (let i = held.length - 1; i >= 0; i--) {
        await client.rpush(key(stage), held[i]);
      }
      return found;
    },
  };
}
