import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { buildTrafficRecipe, allowedEnv } from "../server/recipes.mjs";
import { startPolling, singleFlight } from "../src/api.js";
import { parseComposePs } from "../server/compose.mjs";

test("Compose JSON formats are accepted; malformed status never means stopped", () => {
  const row = {
    Service: "api-gateway",
    Name: "gateway",
    State: "running",
    Publishers: [{ PublishedPort: 8080, TargetPort: 8080 }],
  };
  const expected = [
    {
      name: "gateway",
      service: "api-gateway",
      state: "running",
      status: "",
      ports: ["8080"],
    },
  ];
  assert.deepEqual(parseComposePs(JSON.stringify([row])), expected);
  assert.deepEqual(parseComposePs(JSON.stringify(row) + "\n"), expected);
  assert.deepEqual(parseComposePs(""), []);
  for (const bad of [
    "garbage",
    "[",
    "[null]",
    "{}",
    JSON.stringify(row) + "\nbroken",
  ])
    assert.throws(() => parseComposePs(bad));
});

test("recipes default to QUICK and preserve volumes; full mode is explicit", () => {
  assert.equal(allowedEnv({}).WIPE, "0");
  assert.equal(allowedEnv({}).QUICK, "1");
  const body = { kind: "scenario", id: "S04", seed: "1004" };
  assert.equal(buildTrafficRecipe(body)[0].env.QUICK, "1");
  assert.throws(
    () => buildTrafficRecipe({ ...body, quick: false }),
    /confirmFull/,
  );
  assert.equal(
    buildTrafficRecipe({ ...body, quick: false, confirmFull: true })[0].env
      .QUICK,
    "0",
  );
  assert.throws(() => buildTrafficRecipe({ kind: "typo" }), /unknown/);
});

test("polling serializes slow work and disposal prevents rescheduling", async () => {
  let active = 0,
    max = 0,
    calls = 0;
  const stop = startPolling(async () => {
    active++;
    calls++;
    max = Math.max(max, active);
    await delay(20);
    active--;
  }, 2);
  await delay(55);
  stop();
  const stoppedAt = calls;
  await delay(35);
  assert.equal(max, 1);
  assert.equal(calls, stoppedAt);
});

test("tab changes and polls share the in-flight request", async () => {
  let calls = 0;
  const read = singleFlight(async () => {
    calls++;
    await delay(10);
    return 42;
  });
  assert.deepEqual(await Promise.all([read(), read(), read()]), [42, 42, 42]);
  assert.equal(calls, 1);
  await read();
  assert.equal(calls, 2);
});

test("HTTP execution boundary, concurrency, cancellation and inherited environment", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "command-centre-test-"));
  const log = path.join(dir, "commands.jsonl");
  const make = path.join(dir, "make");
  await writeFile(
    make,
    `#!${process.execPath}\nconst fs = require('node:fs');
const target = process.argv[2];
if (target === 'help') { console.log('help'); process.exit(0); }
const line = Buffer.from('split Україна log\\nfinal fragment');
process.stdout.write(line.subarray(0, 7));
setTimeout(() => process.stdout.write(line.subarray(7)), 40);
fs.appendFileSync(process.env.CC_TEST_LOG, JSON.stringify({target, wipe:process.env.WIPE, quick:process.env.QUICK, runId:process.env.RUN_ID})+'\\n');
process.on('SIGTERM', () => setTimeout(() => process.exit(0), 100));
setTimeout(() => process.exit(0), 1000);\n`,
    { mode: 0o755 },
  );
  await writeFile(
    path.join(dir, "docker"),
    `#!${process.execPath}\nconst args = process.argv.slice(2);
if (args[0] === 'compose' && !args.includes('-f')) { console.error('missing Compose configuration'); process.exit(2); }
const fs = require('node:fs');
const modePath = process.env.CC_TEST_LOG + '.mode';
const mode = fs.existsSync(modePath) ? fs.readFileSync(modePath, 'utf8') : '';
if (args[0] === 'ps') { console.log(mode === 'busy' ? 'refmsbench-k6-live' : mode === 'scored-city' ? 'refmsbench-k6' : ''); }
else if (args.includes('printenv')) { console.log('v2'); }
else if (args[0] === 'inspect') {
  const last = JSON.parse(fs.readFileSync(process.env.CC_TEST_LOG, 'utf8').trim().split('\\n').at(-1));
  console.log(JSON.stringify(['RUN_ID=' + (mode === 'foreign' ? 'external-owner' : last.runId)]));
} else if (args[0] === 'stop') {
  if (mode === 'stop-fails') { console.error('daemon unavailable'); process.exit(1); }
  fs.appendFileSync(process.env.CC_TEST_LOG + '.stops', args.at(-1)+'\\n');
} else {
  fs.appendFileSync(process.env.CC_TEST_LOG + '.compose', 'ps\\n');
  setTimeout(() => {
    if (mode === 'partial-status') { console.log('[]'); console.error('daemon unavailable'); process.exit(1); }
    console.log(mode === 'invalid-status' ? 'invalid' : mode === 'scored-city' ? JSON.stringify([{Service:'api-gateway',State:'running'}]) : '[]');
  }, 80);
}\n`,
    { mode: 0o755 },
  );
  // Ask the OS for an available test port rather than colliding with an operator.
  const probe = http.createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: new URL("../", import.meta.url),
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      MAKE: make,
      OPEN: "0",
      WIPE: "1",
      COMMAND_CENTRE_PORT: String(port),
      COMMAND_CENTRE_BIND: "127.0.0.1",
      CC_TEST_LOG: log,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  try {
    await Promise.race([
      once(child.stdout, "data"),
      delay(5000).then(() => {
        throw new Error(`server failed: ${output}`);
      }),
    ]);
    const base = `http://127.0.0.1:${port}`;
    const post = (endpoint, body, headers = {}) =>
      fetch(base + endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      });
    await t.test(
      "invalid bodies and foreign origins cannot execute commands",
      async () => {
        assert.equal(
          (await post("/api/action", { text: "x".repeat(70000) })).status,
          413,
        );
        for (const body of ["null", "[]", "true", "{"])
          assert.equal((await post("/api/action", body)).status, 400);
        assert.equal(
          (
            await post(
              "/api/action",
              { action: "doctor" },
              { origin: "https://example.org" },
            )
          ).status,
          403,
        );
        assert.equal(
          (
            await post(
              "/api/action",
              { action: "doctor" },
              { "content-type": "text/plain" },
            )
          ).status,
          415,
        );
        assert.equal(
          (await post("/api/action", { action: "down", wipe: true })).status,
          400,
        );
        assert.equal(
          (
            await post("/api/traffic", {
              kind: "scenario",
              id: "S08",
              seed: "1008",
              quick: false,
            })
          ).status,
          400,
        );
        await assert.rejects(readFile(log), /ENOENT/);
      },
    );
    await t.test("City never polls a foreign gateway or a scored generator", async () => {
      const read = async () => (await fetch(base + "/api/views/city")).json();
      let snapshot = await read();
      assert.match(snapshot.riders.error, /this project's gateway/);
      assert.deepEqual(snapshot.drivers.drivers, []);
      const modeFile = log + ".mode";
      await writeFile(modeFile, "scored-city");
      try {
        snapshot = await read();
        assert.match(snapshot.riders.error, /scored scenario/);
        assert.equal(snapshot.drivers.error, snapshot.riders.error);
      } finally {
        await writeFile(modeFile, "");
        await writeFile(log + ".compose", "");
      }
    });
    await t.test(
      "two slowly uploaded requests admit exactly one job",
      async () => {
        function slow() {
          let req;
          const result = new Promise((resolve, reject) => {
            req = http.request(
              base + "/api/action",
              {
                method: "POST",
                headers: { "content-type": "application/json" },
              },
              (res) => {
                res.resume();
                resolve(res.statusCode);
              },
            );
            req.on("error", reject);
            req.write('{"action":');
          });
          return { finish: () => req.end('"doctor"}'), result };
        }
        const a = slow(),
          b = slow();
        await delay(30);
        a.finish();
        b.finish();
        assert.deepEqual(
          (await Promise.all([a.result, b.result])).sort(),
          [202, 409],
        );
        // Wait for process startup (not a platform-dependent fixed sleep).
        for (let i = 0; i < 100; i++) {
          try {
            if ((await readFile(log, "utf8")).trim()) break;
          } catch {
            /* child not scheduled yet */
          }
          await delay(20);
        }
        const commands = (await readFile(log, "utf8"))
          .trim()
          .split("\n")
          .map(JSON.parse);
        assert.equal(commands.length, 1);
        assert.equal(commands[0].wipe, "0");
      },
    );
    await t.test(
      "stop completes before next job, and old job cannot overwrite new state",
      async () => {
        assert.equal((await post("/api/stop", {})).status, 200);
        assert.equal(
          (await post("/api/action", { action: "smoke" })).status,
          202,
        );
        await delay(150);
        const status = await (await fetch(base + "/api/status")).json();
        assert.equal(status.job.kind, "smoke");
        assert.equal(status.job.status, "running");
        assert.equal((await post("/api/stop", {})).status, 200);
      },
    );
    await t.test(
      "concurrent status reads share Compose and report invalid or partial output",
      async () => {
        const count = async () =>
          (await readFile(log + ".compose", "utf8")).trim().split("\n").length;
        const before = await count();
        const replies = await Promise.all(
          Array.from({ length: 6 }, () =>
            fetch(base + "/api/status").then((r) => r.json()),
          ),
        );
        assert.equal(await count(), before + 1);
        assert(replies.every((r) => r.compose.error === null));
        for (const mode of ["invalid-status", "partial-status"]) {
          await writeFile(log + ".mode", mode);
          const status = await (await fetch(base + "/api/status")).json();
          assert(status.compose.error);
          assert.deepEqual(status.compose.services, []);
        }
        await writeFile(log + ".mode", "");
      },
    );
    await t.test(
      "job output preserves split UTF-8 lines and flushes the final fragment",
      async () => {
        const controller = new AbortController();
        const stream = await fetch(base + "/api/events", {
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(5000),
          ]),
        });
        let output = "";
        try {
          for await (const bytes of stream.body) {
            output += new TextDecoder().decode(bytes);
            if (output.includes('"line":"final fragment"')) break;
          }
        } finally {
          controller.abort();
        }
        assert(output.includes('"line":"split Україна log"'));
        assert(!output.includes("�"));
      },
    );
    await t.test(
      "external generator is refused before starting make",
      async () => {
        await writeFile(log + ".mode", "busy");
        const before = await readFile(log, "utf8");
        assert.equal(
          (await post("/api/traffic", { kind: "live", rate: 1 })).status,
          202,
        );
        for (let i = 0; i < 100; i++) {
          const status = await (await fetch(base + "/api/status")).json();
          if (status.job.status === "fail") break;
          await delay(20);
        }
        assert.equal(await readFile(log, "utf8"), before);
      },
    );
    await t.test(
      "cancellation does not stop a container with a different run owner",
      async () => {
        await writeFile(log + ".mode", "foreign");
        assert.equal(
          (await post("/api/traffic", { kind: "live", rate: 1 })).status,
          202,
        );
        await delay(300);
        assert.equal((await post("/api/stop", {})).status, 200);
        await assert.rejects(readFile(log + ".stops"), /ENOENT/);
      },
    );
    await t.test("owned cleanup failure is visible and retryable", async () => {
      await writeFile(log + ".mode", "stop-fails");
      assert.equal(
        (await post("/api/traffic", { kind: "live", rate: 1 })).status,
        202,
      );
      await delay(300);
      assert.equal((await post("/api/stop", {})).status, 500);
      const failed = await (await fetch(base + "/api/status")).json();
      assert.equal(failed.job.cleanupPending, true);
      assert.equal(
        (await post("/api/action", { action: "doctor" })).status,
        409,
      );
      await writeFile(log + ".mode", "");
      assert.equal((await post("/api/stop", {})).status, 200);
      assert.match(
        await readFile(log + ".stops", "utf8"),
        /refmsbench-k6-live/,
      );
      const recovered = await (await fetch(base + "/api/status")).json();
      assert.equal(recovered.job.cleanupPending, false);
    });
    assert.equal(output, "");
  } finally {
    child.kill("SIGTERM");
    await once(child, "exit");
    await rm(dir, { recursive: true, force: true });
  }
});
