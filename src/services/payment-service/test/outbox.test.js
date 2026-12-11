import { test } from "node:test";
import assert from "node:assert/strict";
import { dispatchAuthorizations } from "../src/outbox.js";

test("authorization outbox retains failed sends and fences acknowledgements", async () => {
  const marks = [];
  const event = { event_id: "evt-recovery", envelope: { exchange: "x", payload: { eventId: "evt-recovery" }, tp: { traceId: "a".repeat(32) }, spanId: "b".repeat(16), corr: "c", runId: "r", eventId: "evt-recovery" } };
  const pool = { async query(sql, args) {
    if (sql.includes("RETURNING")) return { rows: [event] };
    marks.push({ sql, args }); return { rows: [] };
  } };
  await assert.rejects(dispatchAuthorizations(pool, { publish() { throw new Error("offline"); } }), /offline/);
  assert.equal(marks.length, 0);
  const ids = [];
  await dispatchAuthorizations(pool, { publish(_ex, _key, _body, options) { ids.push(options.headers.message_id); }, async waitForConfirms() {} });
  assert.deepEqual(ids, ["evt-recovery"]);
  assert.equal(marks.length, 1);
  assert.match(marks[0].sql, /claim_token=\$2/);
});
