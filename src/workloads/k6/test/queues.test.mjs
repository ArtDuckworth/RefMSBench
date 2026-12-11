import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { createRideQueues } from '../s08-queue.js';
import { flowForUnit, FLOW_MIX, CANCEL_RATE } from '../s08-policy.mjs';

class MemoryRedis {
  lists = new Map();
  list(key) { if (!this.lists.has(key)) this.lists.set(key, []); return this.lists.get(key); }
  async lpush(key, value) { return this.list(key).unshift(value); }
  async rpop(key) { return this.list(key).pop() ?? null; }
  async sendCommand(command, script, keys, key, value, bound) {
    assert.equal(command, 'EVAL'); assert.equal(keys, 1);
    const list = this.list(key); list.unshift(value); list.splice(bound); return list.length;
  }
}
const fail = message => { throw new Error(message); };

test('completed pool retains newest 256, consumes FIFO, and preserves trip distance', async () => {
  const redis = new MemoryRedis(); const queues = createRideQueues(redis, 'bounded', fail);
  for (let i = 0; i < 400; i++) await queues.push('completed', `ride-${i}`, 5000 + i);
  assert.equal(redis.list('refmsbench:bounded:completed').length, 256);
  for (let i = 144; i < 400; i++) assert.deepEqual(await queues.pop('completed'), { rideId: `ride-${i}`, meters: 5000 + i });
  assert.equal(await queues.pop('completed'), null);
});

test('pending overflow retains every ride and records one failure', async () => {
  for (const stage of ['accepted', 'started']) {
    const redis = new MemoryRedis(); let failures = 0;
    const queues = createRideQueues(redis, stage, message => { failures++; fail(message); });
    for (let i = 0; i < 256; i++) await queues.push(stage, `ride-${i}`, 1000);
    await assert.rejects(queues.push(stage, 'ride-256', 1000), /exceeded capacity; entry retained/);
    assert.equal(failures, 1);
    assert.equal(redis.list(`refmsbench:${stage}:${stage}`).length, 257);
  }
});

test('Redis errors fail once; only missing-list sentinel means no eligible ride', async () => {
  for (const operation of ['lpush', 'sendCommand', 'rpop']) {
    const redis = new MemoryRedis(); let failures = 0;
    redis[operation] = async () => { throw new Error('connection reset'); };
    const queues = createRideQueues(redis, operation, message => { failures++; fail(message); });
    const action = operation === 'rpop' ? queues.pop('completed') : queues.push(operation === 'sendCommand' ? 'completed' : 'accepted', 'ride', 1000);
    await assert.rejects(action, /connection reset/); assert.equal(failures, 1);
  }
  const redis = new MemoryRedis(); redis.rpop = async () => { throw new Error('redis: nil'); };
  assert.equal(await createRideQueues(redis, 'empty', fail).pop('accepted'), null);
});

const unit = (seed, key) => parseInt(createHash('sha256').update(`${seed}:${key}`).digest('hex').slice(0, 8), 16) / 4294967296;

async function simulate(seed, bounded) {
  const redis = new MemoryRedis(); const queues = createRideQueues(redis, `seed-${seed}`, fail);
  // The uncapped comparison executes identical inputs and valid lifecycle outcomes.
  if (!bounded) redis.sendCommand = async (_cmd, _script, _keys, key, value) => redis.lpush(key, value);
  const put = async (stage, id) => {
    if (!bounded && stage === 'completed') await redis.lpush(`refmsbench:seed-${seed}:completed`, `${id}|1000`);
    else await queues.push(stage, id, 1000);
  };
  const states = new Map(); const counts = {}; const peaks = { accepted: 0, started: 0, completed: 0 };
  let sequence = 0;
  for (const [window, iterations] of [['warmup_mix', 150], ['scored_mix', 4500]]) {
    for (let i = 0; i < iterations; i++) {
      const corr = `corr-s08-${window}-${i}`; let flow = flowForUnit(unit(seed, corr));
      if (flow === 'lifecycleTransition') {
        const started = await queues.pop('started');
        if (started) {
          assert.equal(states.get(started.rideId), 'started'); states.set(started.rideId, 'completed'); await put('completed', started.rideId);
        } else {
          const accepted = await queues.pop('accepted');
          if (!accepted) flow = 'rideRequest';
          else {
            assert.equal(states.get(accepted.rideId), 'accepted');
            if (unit(seed, `cancel:${corr}`) < CANCEL_RATE) states.set(accepted.rideId, 'cancelled');
            else { states.set(accepted.rideId, 'started'); await put('started', accepted.rideId); }
          }
        }
      } else if (flow === 'rideRating') {
        const completed = await queues.pop('completed');
        if (!completed) flow = 'rideRequest';
        else { assert.equal(states.get(completed.rideId), 'completed'); states.set(completed.rideId, 'rated'); }
      }
      if (flow === 'rideRequest') {
        const id = `ride-${sequence++}`; states.set(id, 'accepted'); await put('accepted', id);
      }
      if (window === 'scored_mix') counts[flow] = (counts[flow] || 0) + 1;
      for (const stage of Object.keys(peaks)) peaks[stage] = Math.max(peaks[stage], redis.list(`refmsbench:seed-${seed}:${stage}`).length);
    }
  }
  const outcomes = {};
  for (const state of states.values()) outcomes[state] = (outcomes[state] || 0) + 1;
  return { counts, outcomes, peaks };
}

for (const seed of [1008, 1108, 1208, 1308, 1408]) {
  test(`900-second published S08 schedule seed ${seed}: bounded candidates preserve valid outcome counts`, async () => {
    const bounded = await simulate(seed, true); const reference = await simulate(seed, false);
    assert.deepEqual(bounded.counts, reference.counts);
    assert.deepEqual(bounded.outcomes, reference.outcomes);
    assert.equal(Object.values(bounded.counts).reduce((a, b) => a + b, 0), 4500);
    assert.ok(reference.peaks.completed > 256, 'old uniform queue limit must reproduce overflow');
    assert.equal(bounded.peaks.completed, 256);
    assert.ok(bounded.peaks.accepted < 256 && bounded.peaks.started < 256);
    assert.ok(bounded.counts.rideRating > 0 && bounded.outcomes.cancelled > 0);
    console.log(JSON.stringify({ seed, ...bounded, uncappedCompletedPeak: reference.peaks.completed }));
  });
}

test('published weights remain fixed', () => {
  assert.deepEqual(FLOW_MIX, [['fareEstimate', .283], ['paymentAuthorization', .011], ['passengerProfile', .006], ['driverAvailability', .021], ['rideRequest', .212], ['lifecycleTransition', .408], ['rideRating', .059]]);
});
