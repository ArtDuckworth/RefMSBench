import { AsyncLocalStorage } from "node:async_hooks";

const DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const ADMIN_PATHS = ["/healthz", "/readyz", "/metrics"];
const KIND_CLIENT = 3;

export const spanAls = new AsyncLocalStorage();

const counters = new Map();
const histograms = new Map();

const META = {
  refmsbench_http_server_requests_total: ["HTTP server requests", "counter"],
  refmsbench_http_server_duration_seconds: ["HTTP server duration", "histogram"],
  refmsbench_http_client_requests_total: ["HTTP client requests", "counter"],
  refmsbench_http_client_duration_seconds: ["HTTP client duration", "histogram"],
  refmsbench_grpc_server_requests_total: ["gRPC server requests", "counter"],
  refmsbench_grpc_server_duration_seconds: ["gRPC server duration", "histogram"],
  refmsbench_grpc_client_requests_total: ["gRPC client requests", "counter"],
  refmsbench_grpc_client_duration_seconds: ["gRPC client duration", "histogram"],
  refmsbench_broker_messages_published_total: ["Broker publishes", "counter"],
  refmsbench_broker_messages_consumed_total: ["Broker consumes", "counter"],
  refmsbench_broker_message_duration_seconds: ["Broker message duration", "histogram"],
  refmsbench_datastore_operations_total: ["Datastore operations", "counter"],
  refmsbench_errors_total: ["Errors", "counter"],
  refmsbench_otlp_export_failures_total: ["OTLP export failures", "counter"],
};

export function skipAdminSpan(name) {
  return ADMIN_PATHS.some((p) => String(name || "").includes(p));
}

const LOG_EXTRAS = [
  "ride_id",
  "driver_id",
  "passenger_id",
  "fare_estimate_id",
  "payment_id",
  "command_id",
  "event_id",
];

export function logJson(fields) {
  const row = {
    timestamp: new Date().toISOString(),
    "service.name": process.env.SERVICE_NAME || "unknown",
    level: fields.level || "info",
    message: fields.message || "",
    trace_id: fields.trace_id || "",
    span_id: fields.span_id || "",
    correlation_id: fields.correlation_id || "",
    run_id: fields.run_id || process.env.RUN_ID || "",
    scenario_id: fields.scenario_id || process.env.SCENARIO_ID || "",
    operation: fields.operation || "",
  };
  if (row.level === "error" && fields["error.type"]) row["error.type"] = fields["error.type"];
  for (const key of LOG_EXTRAS) {
    if (fields[key]) row[key] = String(fields[key]);
  }
  console.log(JSON.stringify(row));
}

export function incCounter(name, labels) {
  const key = `${name}\t${JSON.stringify(labels)}`;
  counters.set(key, (counters.get(key) || 0) + 1);
}

export function observeDuration(name, labels, seconds) {
  const key = `${name}\t${JSON.stringify(labels)}`;
  let h = histograms.get(key);
  if (!h) {
    h = { count: 0, sum: 0, buckets: new Array(DURATION_BUCKETS.length).fill(0) };
    histograms.set(key, h);
  }
  h.count += 1;
  h.sum += seconds;
  for (let i = 0; i < DURATION_BUCKETS.length; i += 1) {
    if (seconds <= DURATION_BUCKETS[i]) {
      h.buckets[i] += 1;
      break;
    }
  }
}

export function error(operation, errorType) {
  incCounter("refmsbench_errors_total", { operation, error_type: String(errorType) });
}

export function otlpExportFailure(reason) {
  incCounter("refmsbench_otlp_export_failures_total", { reason: String(reason) });
}

function durationSeconds(startMs, endMs) {
  const start = startMs ?? endMs ?? Date.now();
  const end = endMs ?? Date.now();
  return Math.max(0, (end - start) / 1000);
}

function messageType(routingKey) {
  return String(routingKey).includes("command") ? "command" : "event";
}

const HTTP_PREFIX = "HTTP ";
const GRPC_PREFIX = "gRPC ";
const PUBLISH_PREFIX = "RabbitMQ publish ";
const CONSUME_PREFIX = "RabbitMQ consume ";

const GRPC_STATUS_NAMES = ["OK", "CANCELLED", "UNKNOWN", "INVALID_ARGUMENT", "DEADLINE_EXCEEDED", "NOT_FOUND", "ALREADY_EXISTS", "PERMISSION_DENIED", "RESOURCE_EXHAUSTED", "FAILED_PRECONDITION", "ABORTED", "OUT_OF_RANGE", "UNIMPLEMENTED", "INTERNAL", "UNAVAILABLE", "DATA_LOSS", "UNAUTHENTICATED"];

// Pre-stable keys that the stable conventions replace, removed only when an
// area is opted in without /dup.
const SUPERSEDED_KEYS = {
  http: ["http.method", "http.status_code"],
  rpc: ["grpc.status_code"],
  messaging: ["messaging.destination"],
};

function semconvArea(name) {
  if (name.startsWith(HTTP_PREFIX)) return "http";
  if (name.startsWith(GRPC_PREFIX)) return "rpc";
  if (name.startsWith(PUBLISH_PREFIX) || name.startsWith(CONSUME_PREFIX)) return "messaging";
  return null;
}

// OTEL_SEMCONV_STABILITY_OPT_IN is the opt-in switch defined by the semantic
// conventions themselves: `<area>` selects the stable names, `<area>/dup` emits
// both vintages, and an absent area keeps the pre-stable names.
function semconvMode(area) {
  const optIn = String(process.env.OTEL_SEMCONV_STABILITY_OPT_IN || "").split(",").map((v) => v.trim());
  if (optIn.includes(`${area}/dup`)) return "dup";
  if (optIn.includes(area)) return "stable";
  return "legacy";
}

function stableAttributes(area, name, attrs) {
  if (area === "http") {
    const rest = name.slice(HTTP_PREFIX.length);
    const sp = rest.indexOf(" ");
    return {
      "http.request.method": sp === -1 ? rest : rest.slice(0, sp),
      "http.response.status_code": String(attrs["http.status_code"] || ""),
    };
  }
  if (area === "rpc") {
    const code = Number(attrs["grpc.status_code"] || 0);
    return {
      "rpc.system.name": "grpc",
      "rpc.method": name.slice(GRPC_PREFIX.length),
      "rpc.response.status_code": GRPC_STATUS_NAMES[code] || String(code),
    };
  }
  const publish = name.startsWith(PUBLISH_PREFIX);
  const stable = {
    "messaging.system": "rabbitmq",
    "messaging.destination.name": name.slice((publish ? PUBLISH_PREFIX : CONSUME_PREFIX).length),
    "messaging.operation.type": publish ? "send" : "process",
  };
  // A conversation id belongs only to an exchange that expects a reply, which
  // is what separates a command-response from a published event.
  const conversation = attrs["refmsbench.offer.command_id"];
  if (conversation) stable["messaging.message.conversation_id"] = conversation;
  return stable;
}

// Attributes as exported on the span. Metrics keep reading the pre-stable keys,
// so recordSpan must be called with the original map.
export function exportedAttributes(name, attributes) {
  const attrs = attributes || {};
  const area = name ? semconvArea(name) : null;
  if (!area) return attrs;
  const mode = semconvMode(area);
  if (mode === "legacy") return attrs;
  const merged = { ...attrs, ...stableAttributes(area, name, attrs) };
  if (mode === "dup") return merged;
  for (const key of SUPERSEDED_KEYS[area]) delete merged[key];
  return merged;
}

export function recordSpan({ name, kind, attributes, startMs, endMs }) {
  if (!name || skipAdminSpan(name)) return;
  const attrs = attributes || {};
  const seconds = durationSeconds(startMs, endMs);
  const httpStatus = attrs["http.status_code"] || "0";
  const grpcStatus = attrs["grpc.status_code"] || "0";
  if (name.startsWith("HTTP ")) {
    const rest = name.slice(5);
    const sp = rest.indexOf(" ");
    const method = sp === -1 ? rest : rest.slice(0, sp);
    if (kind === KIND_CLIENT) {
      const labels = { method, server_address: attrs["server.address"] || "", status_code: String(httpStatus) };
      incCounter("refmsbench_http_client_requests_total", labels);
      observeDuration("refmsbench_http_client_duration_seconds", labels, seconds);
      if (Number(httpStatus) >= 500) error("http_client", `status_${httpStatus}`);
      return;
    }
    const route = sp === -1 ? attrs["url.path"] || "/" : rest.slice(sp + 1);
    const labels = { method, route, status_code: String(httpStatus) };
    incCounter("refmsbench_http_server_requests_total", labels);
    observeDuration("refmsbench_http_server_duration_seconds", labels, seconds);
    if (Number(httpStatus) >= 500) error("http_server", `status_${httpStatus}`);
    return;
  }
  if (name.startsWith("gRPC ")) {
    const rpc = name.slice(5);
    const slash = rpc.lastIndexOf("/");
    const grpcService = slash === -1 ? rpc : rpc.slice(0, slash);
    const method = slash === -1 ? "" : rpc.slice(slash + 1);
    if (kind === KIND_CLIENT) {
      const labels = {
        server_address: attrs["server.address"] || "",
        grpc_service: grpcService,
        method,
        status_code: String(grpcStatus),
      };
      incCounter("refmsbench_grpc_client_requests_total", labels);
      observeDuration("refmsbench_grpc_client_duration_seconds", labels, seconds);
      return;
    }
    const labels = { grpc_service: grpcService, method, status_code: String(grpcStatus) };
    incCounter("refmsbench_grpc_server_requests_total", labels);
    observeDuration("refmsbench_grpc_server_duration_seconds", labels, seconds);
    return;
  }
  if (name.startsWith("RabbitMQ publish ")) {
    const routingKey = name.slice("RabbitMQ publish ".length);
    const mt = messageType(routingKey);
    incCounter("refmsbench_broker_messages_published_total", { message_type: mt, routing_key: routingKey });
    observeDuration(
      "refmsbench_broker_message_duration_seconds",
      { message_type: mt, routing_key: routingKey, operation: "publish", result: attrs.result || "ok" },
      seconds
    );
    return;
  }
  if (name.startsWith("RabbitMQ consume ")) {
    const routingKey = name.slice("RabbitMQ consume ".length);
    const mt = messageType(routingKey);
    const result = attrs.result || "ok";
    incCounter("refmsbench_broker_messages_consumed_total", { message_type: mt, routing_key: routingKey, result });
    observeDuration(
      "refmsbench_broker_message_duration_seconds",
      { message_type: mt, routing_key: routingKey, operation: "consume", result },
      seconds
    );
    return;
  }
  if (name.startsWith("Postgres ") || name.startsWith("MySQL ") || name.startsWith("Redis ") || name.startsWith("MongoDB ")) {
    const datastore = name.startsWith("Postgres ")
      ? "postgres"
      : name.startsWith("MySQL ")
        ? "mysql"
        : name.startsWith("Redis ")
          ? "redis"
          : "mongodb";
    const rest = name.slice(name.indexOf(" ") + 1);
    const operation = rest.split(" ")[0] || "op";
    incCounter("refmsbench_datastore_operations_total", { datastore, operation, result: attrs.result || "ok" });
  }
}

function esc(v) {
  return String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function formatLabels(serviceName, labels) {
  const parts = [`service="${esc(serviceName)}"`];
  for (const [k, v] of Object.entries(labels || {})) parts.push(`${k}="${esc(v)}"`);
  return parts.join(",");
}

function parseKey(key) {
  const tab = key.indexOf("\t");
  return { name: key.slice(0, tab), labels: JSON.parse(key.slice(tab + 1)) };
}

export function renderCommon(serviceName) {
  const names = new Set([...counters.keys(), ...histograms.keys()].map((k) => parseKey(k).name));
  let out = "";
  for (const name of Object.keys(META)) {
    if (!names.has(name)) continue;
    const [help, type] = META[name];
    out += `# HELP ${name} ${help}\n# TYPE ${name} ${type}\n`;
    if (type === "counter") {
      for (const [key, n] of counters) {
        const parsed = parseKey(key);
        if (parsed.name !== name) continue;
        out += `${name}{${formatLabels(serviceName, parsed.labels)}} ${n}\n`;
      }
    } else {
      for (const [key, h] of histograms) {
        const parsed = parseKey(key);
        if (parsed.name !== name) continue;
        const base = formatLabels(serviceName, parsed.labels);
        let cum = 0;
        for (let i = 0; i < DURATION_BUCKETS.length; i += 1) {
          cum += h.buckets[i];
          out += `${name}_bucket{${base},le="${DURATION_BUCKETS[i]}"} ${cum}\n`;
        }
        out += `${name}_bucket{${base},le="+Inf"} ${h.count}\n`;
        out += `${name}_sum{${base}} ${h.sum}\n`;
        out += `${name}_count{${base}} ${h.count}\n`;
      }
    }
  }
  return out;
}

export function spanStatus(kind, attributes = {}) {
  const status = Number(attributes["http.status_code"] || 0);
  return { code: attributes["error.type"] || ["error", "rejected"].includes(attributes.result)
    || Number(attributes["grpc.status_code"] || 0) !== 0
    || status >= (kind === KIND_CLIENT ? 400 : 500) ? 2 : 0 };
}
