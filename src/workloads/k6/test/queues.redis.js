import redis from 'k6/experimental/redis';
import { Counter } from 'k6/metrics';
import { createRideQueues } from '../s08-queue.js';

const client = new redis.Client(__ENV.REDIS_URL);
const completedContracts = new Counter('queue_contracts_completed');
export const options = { vus: 1, iterations: 1, thresholds: { queue_contracts_completed: ['count==1'] } };
const require = (value, message) => { if (!value) throw new Error(message); };

export default async function () {
  completedContracts.add(0);
  require(!__ENV.FORCE_QUEUE_TEST_FAILURE, 'intentional assertion failure');
  let failures = 0;
  const queues = createRideQueues(client, 'adapter', message => { failures++; throw new Error(message); });
  for (let i = 0; i < 400; i++) await queues.push('completed', `ride-${i}`, 1000 + i);
  require(await client.sendCommand('LLEN', 'refmsbench:adapter:completed') === 256, 'completed bound');
  for (let i = 144; i < 400; i++) {
    const ride = await queues.pop('completed');
    require(ride.rideId === `ride-${i}` && ride.meters === 1000 + i, 'newest retention/FIFO/distance');
  }
  require(await queues.pop('completed') === null, 'empty pool');
  const writes = Array.from({ length: 600 }, (_, i) => queues.push('completed', `parallel-${i}`, 2000));
  const observations = Array.from({ length: 50 }, async () => {
    const size = await client.sendCommand('LLEN', 'refmsbench:adapter:completed');
    require(size <= 256, 'atomic bound observed during concurrent pushes');
  });
  await Promise.all([...writes, ...observations]);
  require(await client.sendCommand('LLEN', 'refmsbench:adapter:completed') === 256, 'parallel bound');
  for (const stage of ['accepted', 'started']) {
    for (let i = 0; i < 256; i++) await queues.push(stage, `pending-${i}`, 1000);
    try { await queues.push(stage, 'pending-256', 1000); throw new Error('overflow was accepted'); }
    catch (error) { require(String(error).includes('exceeded capacity; entry retained'), 'pending overflow error'); }
    require(await client.sendCommand('LLEN', `refmsbench:adapter:${stage}`) === 257, 'pending work retained');
  }
  require(failures === 2, 'one failure per pending overflow');
  completedContracts.add(1);
  console.log('OK: pinned k6 Redis adapter, atomic completed retention, concurrent bound and pending preservation');
}
