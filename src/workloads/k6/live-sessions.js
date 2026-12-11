import http from "k6/http";

import encoding from "k6/encoding";

import { Counter } from "k6/metrics";

import { BASE, RUN_ID } from "./ride.js";

import { unit } from "./live-model.js";

export const PASSWORD = "correct-horse-battery";

export function plainHeaders() {
  return { "Content-Type": "application/json", "X-RefMSBench-Run-Id": RUN_ID };
}

export function authHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    "X-RefMSBench-Run-Id": RUN_ID,
  };
}

export const sessions = {};

export const sessionRefreshes = new Counter("live_session_refreshes");

export function login(email) {
  const res = http.post(
    `${BASE}/auth/login`,
    JSON.stringify({ email, password: PASSWORD }),
    { headers: plainHeaders() },
  );
  if (res.status !== 200) {
    return null;
  }
  let token;
  try {
    token = JSON.parse(res.body).accessToken;
  } catch (_) {
    return null;
  }
  if (!token) {
    return null;
  }
  sessions[email] = { token, expiry: expiryMs(token) };
  return token;
}

export function tokenFor(actor) {
  const cached = sessions[actor.email];
  return cached ? cached.token : actor.token;
}

export function expiryMs(token) {
  try {
    return (
      JSON.parse(encoding.b64decode(token.split(".")[1], "rawurl", "s")).exp *
      1000
    );
  } catch (_) {
    return Infinity;
  }
}

export const REFRESH_LEAD_MS = 120000;

export const REFRESH_SPREAD_MS = 600000;

export function dueForRefresh(actor, token) {
  const cached = sessions[actor.email];
  const expiry =
    cached && cached.token === token ? cached.expiry : expiryMs(token);
  if (expiry === Infinity) {
    return false;
  }
  return (
    Date.now() >=
    expiry - REFRESH_LEAD_MS - unit("refresh", actor.email) * REFRESH_SPREAD_MS
  );
}

export function refreshed(actor) {
  const token = login(actor.email);
  if (token) {
    // Journal entries carry a snapshot of the actor and each stage re-serialises
    // it, so writing the token back here is what keeps the remaining
    // transitions of a long-running ride from each paying for their own
    // refresh against a snapshot that is still stale.
    actor.token = token;
    sessionRefreshes.add(1);
  }
  return token;
}

export function authed(method, url, body, actor, corr) {
  const send = (token) => {
    const headers = authHeaders(token);
    if (corr) {
      headers["X-Correlation-Id"] = corr;
    }
    return http.request(
      method,
      url,
      body === null || body === undefined ? null : JSON.stringify(body),
      { headers },
    );
  };
  const current = tokenFor(actor);
  const res = send(
    (dueForRefresh(actor, current) && refreshed(actor)) || current,
  );
  if (res.status !== 401) {
    return res;
  }
  const fresh = refreshed(actor);
  return fresh ? send(fresh) : res;
}
