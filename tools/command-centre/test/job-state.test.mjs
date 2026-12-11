import { test } from "node:test";
import assert from "node:assert/strict";
import {
  initialJob,
  transitionJob,
  isJobActive,
  createJobReceiver,
} from "../src/job-state.js";

test("job transitions enforce cancellation and cleanup recovery", () => {
  let job = initialJob("server-a");
  job = transitionJob(job, {
    type: "start",
    kind: "scenario",
    recipe: ["S04"],
  });
  job = transitionJob(job, { type: "stop" });
  assert.equal(job.status, "stopping");
  assert.equal(isJobActive(job), true);
  assert.throws(
    () => transitionJob(job, { type: "finish", code: 0 }),
    /Cannot finish/,
  );
  job = transitionJob(job, { type: "cleanupFailed" });
  assert.equal(job.cleanupPending, true);
  assert.throws(
    () => transitionJob(job, { type: "start", kind: "doctor" }),
    /Cannot start/,
  );
  job = transitionJob(job, { type: "stop" });
  job = transitionJob(job, { type: "stopped" });
  assert.equal(job.status, "idle");
  assert.equal(job.cleanupPending, false);
  job = transitionJob(job, { type: "start", kind: "doctor", recipe: [] });
  job = transitionJob(job, { type: "finish", code: 0 });
  assert.equal(job.status, "ok");
  assert.equal(job.revision, 7);
});

test("older poll and retired process cannot replace new job state", () => {
  const receive = createJobReceiver();
  const first = { ...initialJob("first"), revision: 4, status: "running" };
  assert.equal(receive(first), first);
  assert.equal(receive({ ...first, revision: 3, status: "idle" }), first);
  const second = initialJob("second");
  assert.equal(receive(second), second);
  assert.equal(receive({ ...first, revision: 99, status: "fail" }), second);
  assert.equal(
    receive(transitionJob(second, { type: "logs", following: true })).logFollow,
    true,
  );
});
