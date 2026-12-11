import { spanStatus } from "../node/catalog.js";
import { parseTraceparent } from "../node/otel.js";
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createExporter } from '../node/otlp.js';

async function collector(handler, work) {
  const sockets = new Set();
  const server = http.createServer(handler);
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try { await work(`http://127.0.0.1:${server.address().port}`); }
  finally { for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)); }
}

const cases = JSON.parse(readFileSync(new URL("./responses.json", import.meta.url), "utf8"));
for (const { name, statuses, body, padding = 0, failure } of cases) {
  test(name, async () => {
    let calls = 0;
    await collector((_req, res) => {
      res.writeHead(statuses[Math.min(calls++, statuses.length - 1)]);
      res.end(body + " ".repeat(padding));
    }, async endpoint => {
      const failures = [];
      const exporter = createExporter(reason => failures.push(reason));
      exporter.send(endpoint, "{}");
      assert.equal(await exporter.flush(), true);
      assert.deepEqual(failures, failure ? [failure] : []);
      assert.equal(calls, statuses.length);
    });
  });
}

test('OTLP pending work and shutdown losses are bounded and counted', async () => {
  await collector(() => {}, async endpoint => {
    const failures = [];
    const exporter = createExporter(reason => failures.push(reason), { capacity: 2, concurrency: 1, timeoutMs: 1000 });
    for (let i = 0; i < 10; i++) exporter.send(endpoint, '{}');
    assert.equal(exporter.pending, 2);
    assert.equal(failures.filter(x => x === 'queue_full').length, 8);
    assert.equal(await exporter.flush(20), true);
    assert.equal(exporter.pending, 0);
    assert.equal(failures.filter(x => x === 'shutdown').length, 2);
    exporter.send(endpoint, '{}');
    assert.equal(failures.filter(x => x === 'shutdown').length, 3);
  });
});

test("a stalled request that times out during drain counts as a timeout", async () => {
  await collector(() => {}, async endpoint => {
    const failures = [];
    const exporter = createExporter(reason => failures.push(reason), { timeoutMs: 20 });
    exporter.send(endpoint, "{}");
    assert.equal(await exporter.flush(100), true);
    assert.deepEqual(failures, ["timeout"]);
  });
});

test('OTLP shutdown during retry backoff cannot start a new request', async () => {
  let calls = 0, seen;
  const firstAttempt = new Promise(resolve => { seen = resolve; });
  await collector((_req, res) => {
    calls++;
    if (calls === 1) { res.statusCode = 503; res.end('{}'); seen(); }
    // A second request would stall until timeout: cancellation must prevent it.
  }, async endpoint => {
    const failures = [];
    const exporter = createExporter(reason => failures.push(reason), { timeoutMs: 2000 });
    exporter.send(endpoint, '{}');
    await firstAttempt;
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(await exporter.flush(5), true);
    assert.equal(exporter.pending, 0);
    assert.equal(calls, 1);
    assert.deepEqual(failures, ['shutdown']);
  });
});

test('span errors distinguish server refusals, client failures and consumer outcomes', () => {
  assert.equal(spanStatus(2, {"http.status_code": "404"}).code, 0);
  assert.equal(spanStatus(3, {"http.status_code": "404"}).code, 2);
  assert.equal(spanStatus(2, {"http.status_code": "500"}).code, 2);
  assert.equal(spanStatus(2, {"grpc.status_code": "5"}).code, 2);
  assert.equal(spanStatus(5, {result:"rejected"}).code, 2);
  assert.equal(spanStatus(5, {result:"duplicate"}).code, 0);
});
test('unsupported or invalid traceparents start a valid independent trace', () => {
  const trace='a'.repeat(32), parent='b'.repeat(16);
  assert.deepEqual(parseTraceparent(`00-${trace}-${parent}-01`), {traceId:trace,parentSpanId:parent});
  for (const invalid of [`00-${'0'.repeat(32)}-${parent}-01`, `00-${trace}-${'0'.repeat(16)}-01`, `00-${'z'.repeat(32)}-${parent}-01`, `00-${trace}-${parent}-xx`]) {
    const result=parseTraceparent(invalid);
    assert.match(result.traceId,/^[0-9a-f]{32}$/); assert.notEqual(result.traceId,'0'.repeat(32)); assert.equal(result.parentSpanId,'');
  }
});
