import http from "k6/http";

import { BASE } from "./ride.js";

import {
  PASSWORD,
  plainHeaders,
  authHeaders,
  authed,
} from "./live-sessions.js";

import { driverPosition, personName } from "./live-model.js";

export function registerAndLogin(email, role) {
  const reg = http.post(
    `${BASE}/auth/register`,
    JSON.stringify({ email, password: PASSWORD, role }),
    { headers: plainHeaders() },
  );
  if (reg.status !== 201 && reg.status !== 409) {
    return null;
  }
  const res = http.post(
    `${BASE}/auth/login`,
    JSON.stringify({ email, password: PASSWORD }),
    { headers: plainHeaders() },
  );
  if (res.status !== 200) {
    return null;
  }
  let body;
  try {
    body = JSON.parse(res.body);
  } catch (_) {
    return null;
  }
  if (!body.accessToken || !body.user) {
    return null;
  }
  return { email, token: body.accessToken, userId: body.user.userId };
}

export function onboardRider(label, index) {
  const account = registerAndLogin(
    `rider-live-${label}@example.com`,
    "passenger",
  );
  if (!account) {
    return null;
  }
  const rider = {
    email: account.email,
    token: account.token,
    passengerId: account.userId,
    name: personName(index),
    phone: phoneFor(index),
  };
  const profile = authed(
    "PUT",
    `${BASE}/passengers/me`,
    {
      displayName: rider.name,
      phoneNumber: rider.phone,
      defaultPaymentMethodId: "pm_1001",
    },
    rider,
  );
  return profile.status === 200 ? rider : null;
}

export function phoneFor(index) {
  return `+3805${String(10000000 + (Math.abs(index) % 89999999))}`;
}

export function post(email, path, body, headers) {
  return {
    method: "POST",
    url: `${BASE}${path}`,
    body: JSON.stringify(body),
    params: { headers },
  };
}

export const BATCH_CHUNK = 100;

export function batched(requests) {
  const responses = [];
  for (let i = 0; i < requests.length; i += BATCH_CHUNK) {
    for (const res of http.batch(requests.slice(i, i + BATCH_CHUNK))) {
      responses.push(res);
    }
  }
  return responses;
}

export function collectSessions(cohort, responses, into) {
  const unresolved = [];
  cohort.forEach((e, i) => {
    let body = null;
    if (responses[i].status === 200) {
      try {
        body = JSON.parse(responses[i].body);
      } catch (_) {
        body = null;
      }
    }
    if (body && body.accessToken && body.user) {
      into.push({
        email: e.email,
        index: e.index,
        token: body.accessToken,
        userId: body.user.userId,
      });
    } else {
      unresolved.push(e);
    }
  });
  return unresolved;
}

export function loginBatch(cohort) {
  const login = (e) =>
    post(
      e,
      "/auth/login",
      { email: e.email, password: PASSWORD },
      plainHeaders(),
    );
  const sessions = [];
  const missing = collectSessions(cohort, batched(cohort.map(login)), sessions);
  if (missing.length === 0) {
    return sessions;
  }
  batched(
    missing.map((e) =>
      post(
        e,
        "/auth/register",
        { email: e.email, password: PASSWORD, role: e.role },
        plainHeaders(),
      ),
    ),
  );
  collectSessions(missing, batched(missing.map(login)), sessions);
  return sessions;
}

export function onboardRiders(count) {
  const wanted = [];
  for (let i = 0; i < count; i++) {
    wanted.push({
      email: `rider-live-${i}@example.com`,
      role: "passenger",
      index: i,
    });
  }
  const accounts = loginBatch(wanted).map((a) => ({
    email: a.email,
    token: a.token,
    passengerId: a.userId,
    name: personName(a.index),
    phone: phoneFor(a.index),
  }));
  const profiles = batched(
    accounts.map((r) => ({
      method: "PUT",
      url: `${BASE}/passengers/me`,
      body: JSON.stringify({
        displayName: r.name,
        phoneNumber: r.phone,
        defaultPaymentMethodId: "pm_1001",
      }),
      params: { headers: authHeaders(r.token) },
    })),
  );
  return accounts.filter((_, i) => profiles[i].status === 200);
}

export function onboardDrivers(count) {
  const wanted = [];
  for (let i = 0; i < count; i++) {
    wanted.push({
      email: `driver-live-${i}@example.com`,
      role: "driver",
      index: i,
    });
  }
  const accounts = loginBatch(wanted).map((a) => ({
    email: a.email,
    token: a.token,
    driverId: a.userId,
    index: a.index,
  }));
  // Going on shift is what creates the driver-service row, and the first
  // position is what puts the driver in reach of the nearby search.
  const shifts = batched(
    accounts.map((d) => ({
      method: "PATCH",
      url: `${BASE}/drivers/me/availability`,
      body: JSON.stringify({ availability: "available" }),
      params: { headers: authHeaders(d.token) },
    })),
  );
  const online = accounts.filter((_, i) => shifts[i].status === 200);
  batched(
    online.map((d) => ({
      method: "POST",
      url: `${BASE}/drivers/location`,
      body: JSON.stringify({
        ...driverPosition(d.index, d.index),
        observedAt: new Date().toISOString(),
      }),
      params: { headers: authHeaders(d.token) },
    })),
  );
  return online;
}

export function parkDrivers(drivers) {
  if (drivers.length === 0) {
    return 0;
  }
  const responses = batched(
    drivers.map((d) => ({
      method: "PATCH",
      url: `${BASE}/drivers/me/availability`,
      body: JSON.stringify({ availability: "unavailable" }),
      params: { headers: authHeaders(d.token) },
    })),
  );
  return responses.filter((r) => r.status === 200).length;
}

export function pingDriver(driver, sequence) {
  return authed(
    "POST",
    `${BASE}/drivers/location`,
    {
      ...driverPosition(driver.index || 0, sequence),
      observedAt: new Date().toISOString(),
    },
    driver,
  );
}
