import { singleFlight } from "../src/api.js";

const ADMIN_EMAIL = "admin@refmsbench.local";
const ADMIN_PASSWORD = "refmsbench-admin";
let adminCache = { token: "", exp: 0 };
export function benchHost() {
  return process.env.BENCH_HOST || "127.0.0.1";
}

export async function fetchJson(url, init = {}, timeoutMs = 2500) {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    return { ok: res.ok, status: res.status, body: await res.json().catch(() => null) };
  } catch {
    return { ok: false, status: 0, body: null };
  }
}

const adminToken = singleFlight(async () => {
  const now = Date.now() / 1000;
  if (adminCache.token && adminCache.exp > now + 60) {
    return adminCache.token;
  }
  const res = await fetchJson(`http://${benchHost()}:8080/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  const token = res.body && res.body.accessToken;
  const exp = res.body && res.body.expiresInSeconds;
  if (!res.ok || !token) {
    throw new Error(
      res.status === 0 ? "gateway unreachable" : "admin login failed",
    );
  }
  adminCache = { token, exp: now + (Number(exp) || 3600) };
  return token;
});

export async function adminGet(path) {
  const token = await adminToken();
  let response = await request(token);
  if (response.status === 401) {
    if (adminCache.token === token) adminCache = { token: "", exp: 0 };
    response = await request(await adminToken());
  }
  return response;
  function request(accessToken) {
    return fetchJson(`http://${benchHost()}:8080${path}`, {
      headers: {
        accept: "application/json",
        authorization: `Bearer ${accessToken}`,
      },
    });
  }
}
