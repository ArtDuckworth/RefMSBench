import { AUTH_ROUTES } from "./routes/auth.js";
import { FARE_ROUTES } from "./routes/fares.js";
import { RIDE_ROUTES } from "./routes/rides.js";
import { DRIVER_ROUTES } from "./routes/drivers.js";
import { PASSENGER_ROUTES } from "./routes/passengers.js";
import { ADMIN_ROUTES } from "./routes/admin.js";

export const ROUTES = [
  ...AUTH_ROUTES,
  ...FARE_ROUTES,
  ...RIDE_ROUTES,
  ...DRIVER_ROUTES,
  ...PASSENGER_ROUTES,
  ...ADMIN_ROUTES,
];
