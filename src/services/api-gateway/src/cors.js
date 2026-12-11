const CORS_MAX_AGE_SECONDS = "600";
const DEFAULT_CORS_ORIGINS =
  "http://localhost:3101,http://localhost:3102,http://localhost:3103,http://127.0.0.1:3101,http://127.0.0.1:3102,http://127.0.0.1:3103";

function corsOrigins() {
  return (process.env.CORS_ORIGINS || DEFAULT_CORS_ORIGINS)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function corsHeaders(req, header) {
  const origin = header(req, "origin");
  if (!origin || !corsOrigins().includes(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Correlation-Id, X-Refmsbench-Run-Id, traceparent",
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, OPTIONS",
    "Access-Control-Expose-Headers": "X-Correlation-Id",
    "Access-Control-Max-Age": CORS_MAX_AGE_SECONDS,
    Vary: "Origin",
  };
}
