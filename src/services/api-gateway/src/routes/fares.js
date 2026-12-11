import { env } from "../proxy.js";

export const FARE_ROUTES = [
  {
    match: (m, p) => m === "POST" && p === "/fares/estimate",
    target: () => env("FARE_SERVICE_URL"),
    path: "/fare-estimates",
    auth: true,
    role: "passenger",
    inject: (jwt, body) => ({ ...body, passengerId: jwt.sub }),
    project: (body) => {
      const { passengerId, ...rest } = body;
      return rest;
    },
  },
  {
    match: (m, p) => m === "POST" && p === "/payment-methods",
    target: () => env("PAYMENT_SERVICE_URL"),
    path: "/payment-methods",
    auth: true,
    role: "passenger",
    inject: (jwt, body) => ({ ...body, passengerId: jwt.sub }),
  },
  {
    match: (m, p) => m === "POST" && p === "/payments/authorize",
    target: () => env("PAYMENT_SERVICE_URL"),
    path: "/payments/authorize",
    auth: true,
    role: "passenger",
    inject: (jwt, body) => ({ ...body, passengerId: jwt.sub }),
  },
];
