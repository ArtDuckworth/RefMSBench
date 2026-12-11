export function send(res, status, body, headers = {}) {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-type":
      typeof body === "string"
        ? "text/plain; charset=utf-8"
        : "application/json; charset=utf-8",
    ...headers,
  });
  res.end(payload);
}

// Localhost is not authentication: reject foreign sites before parsing or executing commands.
export function validateRequest(req, port) {
  const hosts = new Set([
    `127.0.0.1:${port}`,
    `localhost:${port}`,
    `[::1]:${port}`,
  ]);
  if (!hosts.has(req.headers.host))
    return { status: 403, error: "local host required" };
  const origin = req.headers.origin;
  if (origin && origin !== `http://${req.headers.host}`)
    return { status: 403, error: "same origin required" };
  if (req.headers["sec-fetch-site"] === "cross-site")
    return { status: 403, error: "cross-site request refused" };
  if (
    req.method === "POST" &&
    req.headers["content-type"]?.split(";")[0].trim() !== "application/json"
  ) {
    return { status: 415, error: "application/json required" };
  }
  return null;
}

export async function readJson(req, limit = 65536) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      req.resume();
      throw Object.assign(new Error("body too large"), { status: 413 });
    }
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw Object.assign(new Error("invalid JSON"), { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw Object.assign(new Error("JSON object required"), { status: 400 });
  }
  return body;
}
