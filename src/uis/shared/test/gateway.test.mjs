import { test } from "node:test";
import assert from "node:assert/strict";
import { authenticateAccount, joinUrl, gatewayRequest, readSession, writeSession, clearSession, createRequestScope, createPoller } from "../lib/gateway.mjs";

test("joinUrl keeps the gateway origin and path", () => {
  assert.equal(joinUrl("http://localhost:8080", "/auth/login"), "http://localhost:8080/auth/login");
  assert.equal(joinUrl("http://localhost:8080/", "fares/estimate"), "http://localhost:8080/fares/estimate");
});

test("gatewayRequest sends Bearer tokens and JSON bodies", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ accessToken: "tok" }),
    };
  };
  const res = await gatewayRequest("http://localhost:8080", "/auth/login", {
    method: "POST",
    token: "abc",
    body: { email: "a@b.c" },
    fetchImpl,
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.accessToken, "tok");
  assert.equal(calls[0].url, "http://localhost:8080/auth/login");
  assert.equal(calls[0].init.headers.Authorization, "Bearer abc");
  assert.equal(calls[0].init.body, JSON.stringify({ email: "a@b.c" }));
});

test("session helpers round-trip token and user", () => {
  const mem = new Map();
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, v),
    removeItem: (k) => mem.delete(k),
  };
  writeSession("tok", { role: "passenger" }, storage);
  assert.deepEqual(readSession(storage), { token: "tok", user: { role: "passenger" } });
  clearSession(storage);
  assert.deepEqual(readSession(storage), { token: "", user: null });
});

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
test("successful malformed payloads become protocol failures", async () => {
  for (const text of ["<html>unavailable</html>", "null", "[]", "", "42"]) {
    const result = await gatewayRequest("http://local", "/profile", {
      fetchImpl: async () => ({ok: true, status: 200, text: async () => text}),
    });
    assert.equal(result.ok, false);
    assert.equal(result.kind, "protocol");
  }
});
test("logout fences delayed responses even if transport ignores abort", async () => {
  const scope = createRequestScope();
  let finish;
  const pending = scope.request("http://local", "/profile", {
    fetchImpl: () => new Promise(resolve => { finish = resolve; }),
  });
  scope.reset();
  finish({ok: true, status: 200, text: async () => '{"user":"old"}'});
  assert.equal((await pending).kind, "cancelled");
  scope.dispose();
});
test("request deadline aborts once without retrying mutations", async () => {
  let calls = 0;
  const pending = gatewayRequest("http://local", "/change", {
    method: "POST", timeoutMs: 5,
    fetchImpl: (_url, {signal}) => { calls++; return new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), {once: true});
    }); },
  });
  await wait(15);
  assert.equal((await pending).kind, "timeout");
  assert.equal(calls, 1);
});
test("polling waits for completion and manual refresh joins the same work", async () => {
  let calls = 0, finish;
  const poll = createPoller(() => { calls++; return new Promise(resolve => {finish = resolve;}); }, 2);
  poll.start();
  await wait(10);
  const joined = poll.refresh();
  assert.equal(calls, 1);
  poll.stop();
  finish();
  await joined;
  await wait(10);
  assert.equal(calls, 1);
});

test("restored sessions reject malformed users and wrong-role accounts", () => {
  const storage = (user) => ({ getItem: key => key.endsWith("token") ? "token" : JSON.stringify(user) });
  for (const user of [null, [], "user", {}, { role: "driver" }]) {
    assert.deepEqual(readSession(storage(user), "passenger"), { token: "", user: null });
  }
  assert.equal(readSession(storage({ role: "passenger" }), "passenger").token, "token");
});

const credentials = { email: "rider@example.com", password: "fixture-password" };
const login = "/auth/login";
const register = "/auth/register";

for (const [label, role, signUp, paths, statuses] of [
  ["existing passenger signs in directly", "passenger", false, [login], [200]],
  ["driver registers before explicit sign-in", "driver", true, [register, login], [201, 200]],
  ["registration failure stops sign-in", "driver", true, [register], [409]],
  ["first-use passenger registers after a missing login", "passenger", false, [login, register, login], [401, 201, 200]],
  ["concurrent registration retries login once", "passenger", false, [login, register, login], [401, 409, 401]],
  ["gateway outage stops first-use sign-in", "driver", false, [login], [503]],
  ["admin sign-in cannot enroll an account", "admin", true, [login], [401]],
]) {
  test(label, async () => {
    const calls = [];
    const result = await authenticateAccount(async (path, options) => {
      const status = statuses[calls.length];
      calls.push(path);
      assert.equal(options.method, "POST");
      assert.deepEqual(options.body, path === register ? { ...credentials, role } : credentials);
      return { status, ok: status >= 200 && status < 300 };
    }, role, credentials, signUp);
    assert.deepEqual(calls, paths);
    assert.equal(result.status, statuses.at(-1));
  });
}
