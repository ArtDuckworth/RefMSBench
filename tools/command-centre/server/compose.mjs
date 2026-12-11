import { execFile } from "node:child_process";
import { REPO_ROOT, PROJECT } from "./config.mjs";
import { singleFlight } from "../src/api.js";

// Reuse the public operator's Compose-file selection; no source imports from services.
export function composeInvocation(args) {
  return {
    command: "bash",
    args: [
      "-c",
      'source "$1"; shift; compose "$@"',
      "command-centre",
      `${REPO_ROOT}/src/scripts/common/compose.sh`,
      ...args,
    ],
    options: {
      cwd: REPO_ROOT,
      env: { ...process.env, COMPOSE_PROJECT_NAME: PROJECT, TOPOLOGY: "v2" },
    },
  };
}

function dockerCompose(args) {
  const call = composeInvocation(args);
  return new Promise((resolve) => {
    execFile(
      call.command,
      call.args,
      { ...call.options, timeout: 8000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          stdout: stdout || "",
          stderr: stderr || "",
          code: err && err.code ? err.code : err ? 1 : 0,
        });
      },
    );
  });
}

function portsFromRow(row) {
  const publishers = row.Publishers || row.publishers;
  let list = [];
  if (Array.isArray(publishers) && publishers.length) {
    list = publishers
      .map((p) => {
        const pub = p.PublishedPort || p.published_port;
        const tgt = p.TargetPort || p.target_port;
        if (!pub) {
          return "";
        }
        return tgt && String(tgt) !== String(pub)
          ? `${pub}→${tgt}`
          : String(pub);
      })
      .filter(Boolean);
  } else {
    const ports = row.Ports || row.ports || "";
    list = typeof ports === "string" && ports ? ports.split(/,\s*/) : [];
  }
  return [...new Set(list)];
}

function rowFromPs(row) {
  return {
    name: row.Name || row.name,
    service: row.Service || row.service,
    state: String(row.State || row.state || "").toLowerCase(),
    status: row.Status || row.status || "",
    ports: portsFromRow(row),
  };
}

export function parseComposePs(stdout) {
  const t = stdout.trim();
  if (!t) return [];
  const items = t.startsWith("[")
    ? JSON.parse(t)
    : t
        .split(/\r?\n/)
        .filter((line) => line.trim())
        .map(JSON.parse);
  if (
    items.some(
      (row) => !row || typeof row !== "object" || !(row.Service || row.service),
    )
  )
    throw new Error("invalid Compose service row");
  return items
    .map(rowFromPs)
    .sort((a, b) => String(a.service).localeCompare(String(b.service)));
}

export const composeStatus = singleFlight(async () => {
  const r = await dockerCompose(["ps", "--all", "--format", "json"]);
  if (!r.ok) {
    return {
      services: [],
      error: r.stderr.trim() || "docker compose ps failed",
    };
  }
  try {
    const services = parseComposePs(r.stdout);
    let activeTopology = null;
    if (services.some((row) => row.service === "api-gateway" && row.state === "running")) {
      const probe = await dockerCompose(["exec", "-T", "api-gateway", "printenv", "TOPOLOGY_VERSION"]);
      const reported = probe.stdout.trim();
      if (probe.ok && (reported === "v1" || reported === "v2")) activeTopology = reported;
    }
    return { services, error: null, activeTopology };
  } catch {
    return { services: [], error: "invalid docker compose ps response" };
  }
});

// Sliders adjust the active subset of accounts registered by live k6 setup.
const LIVE_NS = "refmsbench:live:city";
const ROSTER_KEYS = [
  "active:riders",
  "active:drivers",
  "ceiling:riders",
  "ceiling:drivers",
  "applied:drivers",
];
const ROSTER_MAX = 20000;

function redisCli(args) {
  return dockerCompose(["exec", "-T", "redis", "redis-cli", ...args]);
}

function positiveInt(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= ROSTER_MAX ? n : null;
}

export async function readRoster() {
  const r = await redisCli([
    "mget",
    ...ROSTER_KEYS.map((k) => `${LIVE_NS}:${k}`),
  ]);
  if (!r.ok) {
    return { running: false, error: r.stderr.trim() || "redis unreachable" };
  }
  const lines = r.stdout.split(/\r?\n/);
  const value = (i) => {
    const n = Number((lines[i] || "").trim());
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const ceiling = { riders: value(2), drivers: value(3) };
  return {
    // Live traffic publishes the ceiling in setup, so its presence is how we
    // know a run has got as far as having a roster to adjust.
    running: ceiling.riders !== null && ceiling.drivers !== null,
    active: { riders: value(0), drivers: value(1) },
    ceiling,
    applied: { drivers: value(4) },
  };
}

export async function writeRoster(body) {
  const current = await readRoster();
  if (!current.running) {
    throw new Error(
      "live traffic is not running, so there is no roster to adjust",
    );
  }
  const wanted = {
    riders: positiveInt(body.riders) ?? current.active.riders,
    drivers: positiveInt(body.drivers) ?? current.active.drivers,
  };
  const applied = {
    riders: Math.min(wanted.riders, current.ceiling.riders),
    drivers: Math.min(wanted.drivers, current.ceiling.drivers),
  };
  const r = await redisCli([
    "mset",
    `${LIVE_NS}:active:riders`,
    String(applied.riders),
    `${LIVE_NS}:active:drivers`,
    String(applied.drivers),
  ]);
  if (!r.ok) {
    throw new Error(r.stderr.trim() || "could not write the roster");
  }
  return { ...current, active: applied };
}
