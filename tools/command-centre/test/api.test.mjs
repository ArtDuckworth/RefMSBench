import { test } from "node:test";
import assert from "node:assert/strict";
import { requestJson, createApi, isRequestCancelled } from "../src/api.js";

test("request errors distinguish HTTP failures and malformed successful responses", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response('{"error":"Busy"}', { status: 409 }),
  );
  await assert.rejects(
    requestJson("/test"),
    (e) => e.kind === "http" && e.status === 409 && e.message === "Busy",
  );
  globalThis.fetch = async () => new Response("not JSON");
  await assert.rejects(requestJson("/test"), (e) => e.kind === "protocol");
});

test("timeout and scope disposal cancel requests without retrying mutations", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_, options) => {
    calls++;
    return new Promise((_, reject) => {
      if (options.signal.aborted) reject(options.signal.reason);
      else
        options.signal.addEventListener(
          "abort",
          () => reject(options.signal.reason),
          { once: true },
        );
    });
  });
  // Keep the event loop alive while AbortSignal's unreferenced timeout fires.
  const hold = setInterval(() => {}, 100);
  try {
    await assert.rejects(
      requestJson("/test", { method: "POST", timeoutMs: 5 }),
      (e) => e.kind === "timeout",
    );
    const api = createApi();
    const pending = api.post("/test", {});
    api.dispose();
    await assert.rejects(pending, isRequestCancelled);
    assert.equal(calls, 2);
  } finally {
    clearInterval(hold);
  }
});
