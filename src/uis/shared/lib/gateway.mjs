export const DEFAULT_GATEWAY_URL = "http://localhost:8080";
const TOKEN_KEY = "refmsbench.token";
const USER_KEY = "refmsbench.user";

export function joinUrl(base, path) {
  const root = String(base || DEFAULT_GATEWAY_URL).replace(/\/+$/, "");
  const rel = path.startsWith("/") ? path : `/${path}`;
  return `${root}${rel}`;
}

export function readSession(storage, requiredRole) {
  try {
    const token = storage?.getItem(TOKEN_KEY) || "";
    const raw = storage?.getItem(USER_KEY) || "";
    const user = raw ? JSON.parse(raw) : null;
    if (!validSession(token, user, requiredRole)) return { token: "", user: null };
    return { token, user };
  } catch {
    return { token: "", user: null };
  }
}

export function validSession(token, user, requiredRole) {
  return typeof token === "string" && token.length > 0
    && user !== null && typeof user === "object" && !Array.isArray(user)
    && typeof user.role === "string" && (!requiredRole || user.role === requiredRole);
}

export function writeSession(token, user, storage) {
  storage?.setItem(TOKEN_KEY, token || "");
  storage?.setItem(USER_KEY, user ? JSON.stringify(user) : "");
}

export function clearSession(storage) {
  storage?.removeItem(TOKEN_KEY);
  storage?.removeItem(USER_KEY);
}

export async function authenticateAccount(request, role, credentials, register = false) {
  const login = () => request("/auth/login", { method: "POST", body: credentials });
  const enroll = () => request("/auth/register", { method: "POST", body: { ...credentials, role } });
  if (role === "admin") return login();
  if (register) {
    const result = await enroll();
    return result.ok ? login() : result;
  }
  const result = await login();
  if (result.status !== 401 || result.kind === "cancelled") return result;
  const registration = await enroll();
  return registration.ok || registration.status === 409 ? login() : registration;
}

export async function gatewayRequest(
  base,
  path,
  {
    method = "GET",
    token,
    body,
    fetchImpl = fetch,
    signal,
    timeoutMs = 12000,
  } = {},
) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const headers = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  try {
    const res = await fetchImpl(joinUrl(base, path), {
      method,
      headers,
      signal: combined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    combined.throwIfAborted();
    let json;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (
      res.ok &&
      res.status !== 204 &&
      (!json || typeof json !== "object" || Array.isArray(json))
    )
      return failure(
        "protocol",
        "The gateway returned an invalid response.",
        res.status,
      );
    return { ok: res.ok, status: res.status, body: json, raw: text };
  } catch (e) {
    if (signal?.aborted) return failure("cancelled", "Request cancelled.");
    if (timeout.aborted)
      return failure(
        "timeout",
        "Request timed out. Refresh the state before retrying a change.",
      );
    return failure(
      "network",
      "Gateway unreachable. Check the connection and refresh before retrying a change.",
    );
  }
}

function failure(kind, message, status = 0) {
  return { ok: false, status, kind, body: { error: { message } }, raw: "" };
}

export function createRequestScope() {
  let controller = new AbortController();
  return {
    async request(base, path, options = {}) {
      const current = controller;
      const result = await gatewayRequest(base, path, {
        ...options,
        signal: current.signal,
      });
      return current === controller && !current.signal.aborted
        ? result
        : failure("cancelled", "Request cancelled.");
    },
    reset() {
      controller.abort();
      controller = new AbortController();
    },
    dispose() {
      controller.abort();
    },
  };
}

export function createPoller(work, delay) {
  let timer,
    active = false,
    pending = null,
    generation = 0;
  function refresh() {
    if (!pending)
      pending = Promise.resolve()
        .then(work)
        .finally(() => {
          pending = null;
        });
    return pending;
  }
  async function tick(epoch) {
    try {
      await refresh();
    } finally {
      if (active && epoch === generation)
        timer = setTimeout(() => tick(epoch), delay);
    }
  }
  function stop() {
    active = false;
    generation++;
    clearTimeout(timer);
  }
  return {
    refresh,
    stop,
    start() {
      if (active) return;
      active = true;
      void tick(++generation);
    },
  };
}
