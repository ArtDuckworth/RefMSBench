import { env } from "../proxy.js";

const projectPassenger = (body) => ({
  passengerId: body.passengerId,
  displayName: body.displayName,
  phoneNumber: body.phoneNumber,
  preferences: body.preferences,
  defaultPaymentMethodId: body.defaultPaymentMethodId,
  status: body.status,
});

export const PASSENGER_ROUTES = [
  {
    match: (method, path) => (method === "GET" || method === "PUT") && path === "/passengers/me",
    target: () => env("PASSENGER_SERVICE_URL"),
    path: (_p, jwt) => `/passengers/${jwt.sub}`,
    auth: true,
    role: "passenger",
    project: projectPassenger,
  },
];
