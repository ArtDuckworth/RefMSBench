import { test } from "node:test";
import assert from "node:assert/strict";
import { persistDelivery } from "../src/consume/persist.js";

const delivery = { key: "ride.lifecycle", payload: {}, messageId: "m1" };

test("duplicate inbox delivery aborts its transaction before deduplication succeeds", async () => {
  let aborted = false;
  let ended = false;
  const duplicate = Object.assign(new Error("duplicate inbox key"), { code: 11000 });
  const mongo = { startSession: () => ({
    async withTransaction(action) {
      try { await action(); }
      catch (error) { aborted = true; throw error; }
      assert.fail("a duplicate-key transaction must not reach commit");
    },
    async endSession() { ended = true; },
  }) };
  const db = { collection(name) {
    assert.equal(name, "message_inbox");
    return { async insertOne() { throw duplicate; }, async findOne() { assert.equal(aborted, true); return { messageId: "m1" }; } };
  } };
  assert.deepEqual(await persistDelivery(mongo, db, delivery), { duplicate: true });
  assert.equal(ended, true);
});

test("unrelated duplicate keys do not silently discard a new delivery", async () => {
  const duplicate = Object.assign(new Error("duplicate outbox key"), { code: 11000 });
  const mongo = { startSession: () => ({ async withTransaction(action) { await action(); }, async endSession() {} }) };
  const db = { collection(name) { return {
    async insertOne() { if (name === "message_outbox") throw duplicate; },
    async findOne() { return null; },
  }; } };
  await assert.rejects(persistDelivery(mongo, db, { ...delivery, outboxDoc: {} }), /duplicate outbox/);
});
