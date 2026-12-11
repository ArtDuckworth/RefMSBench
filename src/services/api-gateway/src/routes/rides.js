import { env } from "../proxy.js";

export const RIDE_ROUTES = [
  {
    match: (m, p) => m === "POST" && p === "/rides",
    target: () => env("RIDE_SERVICE_URL"),
    path: "/rides",
    auth: true,
    role: "passenger",
    inject: (jwt, body) => ({ ...body, passengerId: jwt.sub }),
  },
  {
    match: (m, p) => m === "GET" && /^\/rides\/[^/]+$/.test(p),
    metricRoute: "/rides/{id}",
    target: () => env("RIDE_SERVICE_URL"),
    path: (p) => p,
    auth: true,
    roles: ["passenger", "driver", "admin"],
  },
  {
    match: (m, p) => m === "PATCH" && /^\/rides\/[^/]+\/start$/.test(p),
    metricRoute: "/rides/{id}/start",
    target: () => env("RIDE_SERVICE_URL"),
    path: (p) => p,
    auth: true,
    role: "driver",
  },
  {
    match: (m, p) => m === "PATCH" && /^\/rides\/[^/]+\/cancel$/.test(p),
    metricRoute: "/rides/{id}/cancel",
    target: () => env("RIDE_SERVICE_URL"),
    path: (p) => p,
    auth: true,
    role: "passenger",
    inject: (jwt, body) => ({ ...body, passengerId: jwt.sub }),
  },
  {
    match: (m, p) => m === "PATCH" && /^\/rides\/[^/]+\/complete$/.test(p),
    metricRoute: "/rides/{id}/complete",
    target: () => env("RIDE_SERVICE_URL"),
    path: (p) => p,
    auth: true,
    role: "driver",
  },
  {
    match: (m, p) => m === "POST" && /^\/rides\/[^/]+\/rating$/.test(p),
    metricRoute: "/rides/{id}/rating",
    target: () => env("RIDE_SERVICE_URL"),
    path: (p) => p,
    auth: true,
    role: "passenger",
    inject: (jwt, body) => ({ ...body, passengerId: jwt.sub }),
  },
];
