import http from "node:http";
import https from "node:https";
import { setTimeout as delay } from "node:timers/promises";

const MAX_RESPONSE_BYTES = 65536;
const RETRYABLE = new Set([408, 429, 502, 503, 504]);

function responseFailure(body) {
  try {
    const value = JSON.parse(body, (key, value, context) =>
      key === "rejectedSpans" && typeof value === "number" ? context.source : value);
    if (!isObject(value)) return "invalid_response";
    if (!("partialSuccess" in value)) return null;
    const partial = value.partialSuccess;
    if (!isObject(partial)) return "invalid_response";
    if (!("rejectedSpans" in partial)) return null;
    const count = partial.rejectedSpans;
    if (typeof count !== "string" || !/^\d+$/.test(count)) return "invalid_response";
    const rejected = BigInt(count);
    if (rejected > 9223372036854775807n) return "invalid_response";
    return rejected > 0n ? "partial_success" : null;
  } catch {
    return "invalid_response";
  }
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function post(endpoint, payload, signal) {
  const url = new URL(endpoint);
  const transport = url.protocol === "https:" ? https : http;
  const headers = { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) };
  return new Promise((resolve, reject) => {
    const request = transport.request(url, { method: "POST", headers, signal }, resolve);
    request.once("error", reject);
    request.end(payload);
  });
}

async function readResult(response) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response) {
    bytes += chunk.length;
    if (bytes > MAX_RESPONSE_BYTES) return "invalid_response";
    chunks.push(chunk);
  }
  return responseFailure(Buffer.concat(chunks).toString("utf8"));
}

async function transmit(endpoint, payload, stop, timeoutMs, draining) {
  const url = endpoint.replace(/\/+$/, "") + "/v1/traces";
  for (let attempt = 0; ; attempt++) {
    const timeout = AbortSignal.timeout(timeoutMs);
    let reason;
    try {
      const response = await post(url, payload, AbortSignal.any([stop, timeout]));
      if (response.statusCode === 200) {
        try { return await readResult(response); }
        catch { return stop.aborted ? "shutdown" : "invalid_response"; }
      }
      response.destroy();
      reason = `status_${response.statusCode}`;
      if (!RETRYABLE.has(response.statusCode)) return reason;
    } catch {
      if (stop.aborted) return "shutdown";
      if (timeout.aborted && draining()) return "timeout";
      reason = timeout.aborted ? "timeout" : "transport";
    }
    if (attempt === 2) return reason;
    try {
      await delay(50 * 2 ** attempt, undefined, { signal: stop });
    } catch {
      return "shutdown";
    }
  }
}

export function createExporter(onFailure, { capacity = 256, concurrency = 8, timeoutMs = 2000 } = {}) {
  if (![capacity, concurrency, timeoutMs].every(value => Number.isSafeInteger(value) && value > 0)) {
    throw new RangeError("OTLP capacity, concurrency and timeout must be positive integers");
  }
  const queue = [];
  const stop = new AbortController();
  const drained = Promise.withResolvers();
  let active = 0;
  let closing = false;

  function pump() {
    while (queue.length && active < concurrency) {
      const { endpoint, payload } = queue.shift();
      active++;
      transmit(endpoint, payload, stop.signal, timeoutMs, () => closing).then(reason => {
        if (reason) onFailure(reason);
      }).finally(() => {
        active--;
        pump();
      });
    }
    if (closing && active === 0 && queue.length === 0) drained.resolve(true);
  }

  async function waitForDrain(ms) {
    let timer;
    const deadline = new Promise(resolve => { timer = setTimeout(resolve, ms, false); });
    try { return await Promise.race([drained.promise, deadline]); }
    finally { clearTimeout(timer); }
  }

  return {
    send(endpoint, payload) {
      if (closing) return onFailure("shutdown");
      if (active + queue.length >= capacity) return onFailure("queue_full");
      queue.push({ endpoint, payload });
      pump();
    },
    async flush(budgetMs = 2000) {
      closing = true;
      if (active + queue.length === 0 || await waitForDrain(budgetMs)) return true;
      stop.abort();
      while (queue.length) { queue.pop(); onFailure("shutdown"); }
      return waitForDrain(1000);
    },
    get pending() { return active + queue.length; },
  };
}
