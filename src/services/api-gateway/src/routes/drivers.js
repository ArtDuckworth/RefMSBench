import { env } from "../proxy.js";

const projectDriver = (body) => ({
  driverId: body.driverId,
  displayName: body.displayName,
  availability: body.availability,
});

export const DRIVER_ROUTES = [
  {
    match: (m, p) => m === "POST" && p === "/drivers/location",
    target: () => env("LOCATION_SERVICE_URL"),
    path: "/locations/drivers/current",
    auth: true,
    role: "driver",
    inject: (jwt, body) => ({ ...body, driverId: jwt.sub }),
    project: (body) => ({ accepted: body.accepted }),
  },
  {
    match: (m, p) => m === "GET" && p === "/drivers/me",
    target: () => env("DRIVER_SERVICE_URL"),
    path: (_p, jwt) => `/drivers/${jwt.sub}`,
    auth: true,
    role: "driver",
    project: projectDriver,
  },
  {
    match: (m, p) => m === "PATCH" && p === "/drivers/me/availability",
    target: () => env("DRIVER_SERVICE_URL"),
    path: (_p, jwt) => `/drivers/${jwt.sub}/availability`,
    auth: true,
    role: "driver",
  },
  {
    match: (m, p) => m === "GET" && p === "/drivers/me/ride",
    target: () => env("RIDE_SERVICE_URL"),
    path: (_p, jwt) => `/rides?driverId=${encodeURIComponent(jwt.sub)}`,
    auth: true,
    role: "driver",
  },
  {
    match: (m, p) => m === "GET" && p === "/drivers/me/offers",
    target: () => env("NOTIFICATION_SERVICE_URL"),
    path: (_p, jwt) => `/offers?driverId=${encodeURIComponent(jwt.sub)}`,
    auth: true,
    role: "driver",
  },
  {
    match: (m, p) => m === "POST" && /^\/drivers\/me\/offers\/[^/]+\/response$/.test(p),
    metricRoute: "/drivers/me/offers/{id}/response",
    target: () => env("NOTIFICATION_SERVICE_URL"),
    path: (p, jwt) => `${p.replace("/drivers/me/offers/", "/offers/")}?driverId=${encodeURIComponent(jwt.sub)}`,
    auth: true,
    role: "driver",
  },
];
