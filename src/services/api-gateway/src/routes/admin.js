import { env } from "../proxy.js";
import { handleAdminHealth } from "../health.js";

export const ADMIN_ROUTES = [
  {
    match: (m, p) => m === "GET" && p === "/admin/rides",
    target: () => env("RIDE_SERVICE_URL"),
    path: "/rides",
    auth: true,
    role: "admin",
    project: (body) => ({ rides: Array.isArray(body) ? body : body.rides || [] }),
  },
  {
    match: (m, p) => m === "GET" && p === "/admin/drivers",
    target: () => env("DRIVER_SERVICE_URL"),
    path: "/drivers",
    auth: true,
    role: "admin",
  },
  {
    match: (m, p) => m === "GET" && p === "/admin/passengers",
    target: () => env("PASSENGER_SERVICE_URL"),
    path: "/passengers",
    auth: true,
    role: "admin",
    project: (body) => ({
      passengers: (body.passengers || []).map((p) => ({
        passengerId: p.passengerId,
        displayName: p.displayName,
        status: p.status,
      })),
    }),
  },
  {
    match: (m, p) => m === "GET" && p === "/admin/notifications",
    target: () => env("NOTIFICATION_SERVICE_URL"),
    path: "/notifications",
    auth: true,
    role: "admin",
  },
  {
    match: (m, p) => m === "GET" && p === "/admin/health",
    auth: true,
    role: "admin",
    handler: handleAdminHealth,
  },
];
