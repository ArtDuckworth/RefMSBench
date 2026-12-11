import { env } from "../proxy.js";

export const AUTH_ROUTES = [
  {
    match: (m, p) => m === "POST" && p === "/auth/register",
    target: () => env("IDENTITY_SERVICE_URL"),
    path: "/identities/register",
    auth: false,
  },
  {
    match: (m, p) => m === "POST" && p === "/auth/login",
    target: () => env("IDENTITY_SERVICE_URL"),
    path: "/identities/login",
    auth: false,
  },
];
