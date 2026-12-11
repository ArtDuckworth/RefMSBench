#!/usr/bin/env node
import { serveStatic } from "./server/static.mjs";
import { REPO_ROOT, MAKE } from "./server/config.mjs";
import { createJobs } from "./server/jobs.mjs";
/**
 * Command centre — host-side operator UI.
 * Host Node binds 127.0.0.1; Docker listens on 0.0.0.0 with host publish
 * 127.0.0.1:3999. Spawns whitelisted `make` / `docker compose`.
 */
import http from "node:http";
import { createApiHandler } from "./server/routes.mjs";
import { send, validateRequest } from "./server/http.mjs";
import fs from "node:fs";
import path from "node:path";
import { spawn, execFile } from "node:child_process";

const PORT = Number(process.env.COMMAND_CENTRE_PORT || 3999);
// Host Node binds loopback. Inside Docker, loopback is unreachable via -p
// (Chrome ERR_EMPTY_RESPONSE); listen on all interfaces and keep the publish
// on 127.0.0.1:3999.
const BIND =
  process.env.COMMAND_CENTRE_BIND ||
  (fs.existsSync("/.dockerenv") ? "0.0.0.0" : "127.0.0.1");
const PUBLIC_URL = `http://127.0.0.1:${PORT}`;

const sseClients = new Set();
const logBuffer = [];
const LOG_CAP = 400;
let logId = 0;

let helpText = "";
const { jobPublic, runRecipe, stopMake, startLogFollow, stopLogFollow } =
  createJobs({ pushLog, broadcast });
function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) {
    if (!client.write(payload)) {
      client.destroy();
      sseClients.delete(client);
    }
  }
}

function pushLog(line, stream = "job") {
  const text = String(line).replace(/\r?\n$/, "");
  if (!text) {
    return;
  }
  const entry = { id: ++logId, t: Date.now(), stream, line: text };
  logBuffer.push(entry);
  if (logBuffer.length > LOG_CAP) {
    logBuffer.shift();
  }
  broadcast("log", entry);
}

function parseLastRun() {
  const file = path.join(REPO_ROOT, "artifacts", "last-run.env");
  try {
    const text = fs.readFileSync(file, "utf8");
    const out = {};
    for (const line of text.split("\n")) {
      const i = line.indexOf("=");
      if (i > 0) {
        out[line.slice(0, i)] = line.slice(i + 1);
      }
    }
    return out;
  } catch {
    return null;
  }
}

function streamEvents(req, res) {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  res.write(":\n\n");
  sseClients.add(res);
  res.write(`event: job\ndata: ${JSON.stringify(jobPublic())}\n\n`);
  for (const entry of logBuffer) {
    res.write(`event: log\ndata: ${JSON.stringify(entry)}\n\n`);
  }
  req.on("close", () => sseClients.delete(res));
}

function loadHelp() {
  execFile(
    MAKE,
    ["help"],
    { cwd: REPO_ROOT, timeout: 5000, maxBuffer: 256 * 1024 },
    (err, stdout, stderr) => {
      helpText = (stdout || stderr || (err && err.message) || "").trim();
    },
  );
}

const handleApi = createApiHandler({
  jobPublic,
  runRecipe,
  stopMake,
  startLogFollow,
  stopLogFollow,
  parseLastRun,
  getHelp: () => helpText,
  streamEvents,
});

const server = http.createServer((req, res) => {
  const denied = validateRequest(req, PORT);
  if (denied) {
    send(res, denied.status, { error: denied.error });
    return;
  }
  let url;
  try {
    url = new URL(req.url || "/", PUBLIC_URL);
  } catch {
    send(res, 400, { error: "invalid URL" });
    return;
  }
  if (url.pathname.startsWith("/api/")) {
    handleApi(req, res, url).catch((e) => {
      send(res, e.status || 500, { error: e.message });
    });
    return;
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    send(res, 405, "method not allowed");
    return;
  }
  serveStatic(req, res);
});

server.listen(PORT, BIND, () => {
  loadHelp();
  console.log(`Command centre ${PUBLIC_URL}`);
  if (process.env.OPEN !== "0") {
    openBrowser(PUBLIC_URL);
  }
});

function openBrowser(url) {
  const child = spawn("bash", [path.join(REPO_ROOT, "src/scripts/ui/open.sh"), url], {
    detached: true, stdio: "ignore",
  });
  child.on("error", () => console.error(`Open ${url} in your browser.`));
  child.unref();
}

async function shutdown() {
  if (shutdown.once) {
    return;
  }
  shutdown.once = true;
  try {
    await stopMake();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
  stopLogFollow();
  for (const client of sseClients) {
    try {
      client.end();
    } catch {
      /* gone */
    }
  }
  sseClients.clear();
  if (typeof server.closeAllConnections === "function") {
    server.closeAllConnections();
  }
  server.close(() => process.exit(process.exitCode || 0));
  setTimeout(() => process.exit(process.exitCode || 0), 300).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
