import { MEAN_TRIP_METERS } from "./ride-model.mjs";

const QUEUE_BOUND = 256;

// Pending lifecycle entries are retained even on overload. Completed entries are
// optional rating candidates: keep the newest bounded pool, consuming it FIFO.
const RETAIN_COMPLETED = `
redis.call('LPUSH', KEYS[1], ARGV[1])
redis.call('LTRIM', KEYS[1], 0, tonumber(ARGV[2]) - 1)
return redis.call('LLEN', KEYS[1])
`;

export function createRideQueues(redisClient, runId, generatorFailure) {
  const key = (name) => `refmsbench:${runId}:${name}`;
  return {
    async push(name, rideId, meters) {
      const k = key(name);
      let size;
      try {
        size = name === "completed"
          ? await redisClient.sendCommand("EVAL", RETAIN_COMPLETED, 1, k, `${rideId}|${meters}`, QUEUE_BOUND)
          : await redisClient.lpush(k, `${rideId}|${meters}`);
      } catch (err) { generatorFailure(`S08 queue push failed: ${err}`); }
      if (size > QUEUE_BOUND) generatorFailure(`S08 queue ${name} exceeded capacity; entry retained`);
    },
    async pop(name) {
      try {
        const value = await redisClient.rpop(key(name));
        if (!value) return null;
        const sep = value.lastIndexOf("|");
        if (sep < 0) return { rideId: value, meters: MEAN_TRIP_METERS };
        const meters = Number(value.substring(sep + 1));
        return {
          rideId: value.substring(0, sep),
          meters: Number.isFinite(meters) ? meters : MEAN_TRIP_METERS,
        };
      } catch (err) {
        // k6's Redis adapter reports a missing list item as redis.Nil.
        // Only that sentinel is an empty queue; transport failures invalidate the run.
        if (/^(?:(?:Error|GoError): )?redis: nil$/.test(String(err))) return null;
        generatorFailure(`S08 queue pop failed: ${err}`);
      }
    },
  };
}
